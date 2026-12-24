import test from "node:test";
import assert from "node:assert/strict";
import { emptyGraph } from "./graph-core.js";
import { decodeGraphSnapshot, writeLocal, readLocal, GRAPH_STORAGE_KEY as KEY, ACTIVE_GRAPH_KEY as ACTIVE } from "./graph-storage.js";
import { activeGraph, activeRefsSignature } from "./active-graph.js";
import { splitGraphRuntime, mergeGraphRuntime, applyGraphRuntimeChanges, GRAPH_RUNTIME_KEY as INDEX } from "./graph-runtime.js";

async function storageHarness(run) {
  const previous = globalThis.chrome, values = {}, writes = [], listeners = new Set();
  const local = {
    get: async keys => structuredClone(Object.fromEntries((keys == null ? Object.keys(values) :
      Array.isArray(keys) ? keys : [keys]).filter(key => key in values).map(key => [key, values[key]]))),
    set: async next => {
      const changes = Object.fromEntries(Object.entries(next)
        .filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(values[key]))
        .map(([key, value]) => [key, { oldValue: values[key], newValue: structuredClone(value) }]));
      Object.assign(values, structuredClone(next));
      writes.push({ keys: Object.keys(next), bytes: Buffer.byteLength(JSON.stringify(next)) });
      for (const fn of listeners) fn(changes, "local");
    },
    remove: async keys => { for (const key of keys) delete values[key]; },
  };
  globalThis.chrome = { storage: { local, onChanged: {
    addListener: fn => listeners.add(fn), removeListener: fn => listeners.delete(fn) } } };
  try { await run({ values, writes }); } finally { globalThis.chrome = previous; }
}
// Each new Agent message appends one ref. That used to change the cold graph, so
// every message recompressed and rewrote the whole graph and its active view.
function fixture() {
  const graph = emptyGraph();
  for (let i = 0; i < 40; i++) graph.nodes["n" + i] = { id: "n" + i, type: "Task",
    auto: { title: "TEST ONLY " + i, updatedAt: i,
      messageRefs: [{ conversationId: "TEST_ONLY_C" + i, messageId: "m" + i }] }, user: {} };
  graph.nodes.done = { id: "done", type: "Task", auto: { title: "TEST ONLY done" }, user: { status: "resolved" } };
  graph.nodes.bare = { id: "bare", type: "Task", auto: { title: "TEST ONLY no refs" }, user: {} };
  return graph;
}
test("message refs live in runtime shards and round-trip exactly", () => {
  const graph = fixture(), split = splitGraphRuntime(graph);
  assert.ok(Object.values(split.cold.nodes).every(node => !Object.hasOwn(node.auto, "messageRefs")));
  const merged = mergeGraphRuntime({ ...split.cold, _graphRuntimeBase: "TEST_ONLY" },
    { [INDEX]: { ...split.index, base: "TEST_ONLY" }, ...split.parts });
  assert.deepEqual(merged, graph);
  assert.equal(Object.hasOwn(merged.nodes.bare.auto, "messageRefs"), false);
});
test("a new message ref writes one small shard, not the graph or its active view", async () => {
  await storageHarness(async ({ values, writes }) => {
    const graph = fixture();
    await writeLocal({ [KEY]: graph });
    await writeLocal({ [KEY]: graph });
    writes.length = 0;
    graph.nodes.n3.auto.messageRefs.push({ conversationId: "TEST_ONLY_C3", messageId: "m3b" });
    await writeLocal({ [KEY]: graph });
    assert.equal(writes.length, 1);
    assert.ok(!writes[0].keys.includes(KEY) && !writes[0].keys.includes(ACTIVE), writes[0].keys.join(","));
    assert.ok(writes[0].bytes < 2000, String(writes[0].bytes));
    assert.deepEqual((await readLocal([KEY]))[KEY], graph);
    // Removing every ref of a node must not leave the old refs behind.
    delete graph.nodes.n3.auto.messageRefs;
    await writeLocal({ [KEY]: graph });
    assert.deepEqual((await readLocal([KEY]))[KEY], graph);
  });
});
test("a ref that changes active-view membership still rebuilds the active view", async () => {
  await storageHarness(async ({ values, writes }) => {
    const graph = fixture();
    await writeLocal({ [KEY]: graph });
    await writeLocal({ [KEY]: graph });
    assert.equal((await decodeGraphSnapshot(values[ACTIVE])).nodes.done, undefined);
    writes.length = 0;
    // An Inbox ref keeps a finished Task reachable in the active view.
    graph.nodes.done.auto.messageRefs = [{ conversationId: "ctg-inbox", messageId: "TEST_ONLY_INBOX" }];
    await writeLocal({ [KEY]: graph });
    assert.ok(!writes[0].keys.includes(KEY));
    assert.ok(writes[0].keys.includes(ACTIVE));
    const active = await decodeGraphSnapshot(values[ACTIVE]);
    assert.ok(active.nodes.done);
    assert.equal(Object.hasOwn(active.nodes.done.auto, "messageRefs"), false);
    const view = (await readLocal([KEY]))[KEY];
    assert.deepEqual(view.nodes.done.auto.messageRefs, graph.nodes.done.auto.messageRefs);
  });
});
test("storage listeners patch new refs into an open view without a graph reload", () => {
  const before = fixture(), after = structuredClone(before);
  after.nodes.n5.auto.messageRefs.push({ conversationId: "TEST_ONLY_C5", messageId: "m5b" });
  delete after.nodes.n6.auto.messageRefs;
  const pack = graph => { const split = splitGraphRuntime(graph);
    return { [INDEX]: { ...split.index, base: "TEST_ONLY" }, ...split.parts }; };
  const oldValues = pack(before), newValues = pack(after);
  const changes = Object.fromEntries([...new Set([...Object.keys(oldValues), ...Object.keys(newValues)])]
    .filter(key => JSON.stringify(oldValues[key]) !== JSON.stringify(newValues[key]))
    .map(key => [key, { oldValue: oldValues[key], newValue: newValues[key] }]));
  assert.ok(Object.keys(changes).length <= 3);
  assert.deepEqual(applyGraphRuntimeChanges(structuredClone(before), changes), after);
});
test("the active view depends on refs only through the signature storage watches", () => {
  const graph = fixture();
  graph.nodes.child = { id: "child", type: "Step", auto: { parentId: "done",
    messageRefs: [{ conversationId: "TEST_ONLY_X", messageId: "x" }] }, user: {} };
  const ids = g => JSON.stringify(Object.keys(activeGraph(g).nodes).sort());
  const refs = g => Object.fromEntries(Object.entries(g.nodes).map(([id, node]) => [id, node.auto.messageRefs]));
  const stripped = structuredClone(graph);
  for (const node of Object.values(stripped.nodes)) delete node.auto.messageRefs;
  assert.equal(activeRefsSignature(refs(stripped)), activeRefsSignature(refs(graph)));
  assert.equal(ids(stripped), ids(graph));
  graph.nodes.done.auto.messageRefs = [{ conversationId: "ctg-inbox", messageId: "TEST_ONLY_INBOX" }];
  assert.notEqual(activeRefsSignature(refs(graph)), activeRefsSignature(refs(stripped)));
  assert.notEqual(ids(graph), ids(stripped));
});
