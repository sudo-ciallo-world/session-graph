import test from "node:test";
import assert from "node:assert/strict";
import { compressGraphText, decompressGraphText } from "./graph-compression.js";
import { encodeGraphSnapshot, decodeGraphSnapshot, decodeStoredGraph,
  GRAPH_STORAGE_KEY as KEY, ACTIVE_GRAPH_KEY, GRAPH_COMPRESSED_FORMAT, writeLocal, readLocal,
  releaseDecodedGraph } from "./graph-storage.js";
import { createViewSnapshotReader } from "./view-snapshot.js";

function largeGraph() {
  return {
    nodes: Object.fromEntries(Array.from({ length: 501 }, (_, i) => [String(i), {
      id: String(i), auto: { summary: "\u6d4b\u8bd5\ud83d\ude80".repeat(700) },
      user: { parentId: i ? "0" : null, order: 501 - i, waiting: true,
        lockedFields: { parentId: true, order: true } }
    }])),
    edges: { link: { from: "1", to: "2", type: "supports" } },
    view: { userFocusNodeId: "4" }, replyChecks: { c: { nextMessageId: "m" } },
    tabToConversation: { 123: "c" }
  };
}

test("native compression preserves Unicode and rejects damaged bytes", async () => {
  const text = "\u4e2d\u6587\ud83d\ude80\n".repeat(10000);
  const data = await compressGraphText(text);
  assert.equal(await decompressGraphText(data), text);
  await assert.rejects(decompressGraphText(data.slice(0, -8)));
  await assert.rejects(decompressGraphText("not gzip"));
});

test("large graph migration keeps structure and hot projections; old formats remain readable", async () => {
  const graph = largeGraph(), encoded = await encodeGraphSnapshot(graph);
  assert.equal(encoded.storageFormat, GRAPH_COMPRESSED_FORMAT);
  assert.ok(encoded.data.length < JSON.stringify(graph).length / 4);
  assert.deepEqual(encoded.view, graph.view);
  assert.deepEqual(encoded.replyChecks, graph.replyChecks);
  assert.deepEqual(encoded.tabToConversation, graph.tabToConversation);
  assert.deepEqual(await decodeGraphSnapshot(encoded), graph);
  assert.deepEqual(await decodeGraphSnapshot({ storageFormat: "session-graph-json-v1",
    data: JSON.stringify(graph) }), graph);
  assert.equal(await decodeGraphSnapshot(graph), graph);
  assert.throws(() => decodeStoredGraph(encoded), /decodeGraphSnapshot/);
  assert.throws(() => decodeStoredGraph({ storageFormat: "unknown" }));
  const damaged = { ...encoded, data: await compressGraphText("null") };
  await assert.rejects(decodeGraphSnapshot(damaged), /Invalid stored/);
});

test("cached decompression and view snapshots cannot leak optimistic changes", async () => {
  const graph = largeGraph(), encoded = await encodeGraphSnapshot(graph);
  const reader = createViewSnapshotReader(async () => ({ [KEY]: encoded }));
  const [a, b] = await Promise.all([
    reader.read().then(value => decodeGraphSnapshot(value[KEY])),
    reader.read().then(value => decodeGraphSnapshot(value[KEY]))
  ]);
  a.nodes["1"].user.order = -1;
  assert.equal(b.nodes["1"].user.order, 500);
  graph.nodes["1"].user.order = -2;
  reader.acceptChanges({ [KEY]: { newValue: await encodeGraphSnapshot(graph) } }, "local");
  assert.equal((await decodeGraphSnapshot((await reader.read())[KEY])).nodes["1"].user.order, -2);
});

test("compressed graph and rewards commit together; failed writes keep the prior state", async () => {
  const previous = globalThis.chrome, graph = largeGraph();
  let stored = {}, calls = 0, fail = false;
  globalThis.chrome = { storage: { local: {
    async set(value) {
      calls++;
      if (fail) throw Error("disk failure");
      Object.assign(stored, structuredClone(value));
    },
    async get(keys) { return structuredClone(Object.fromEntries(keys.map(key => [key, stored[key]]))); }
  } } };
  try {
    await writeLocal({ [KEY]: graph, rewards: [{ id: "TEST_ONLY" }] });
    assert.equal(calls, 1);
    assert.equal(stored[KEY].storageFormat, GRAPH_COMPRESSED_FORMAT);
    assert.deepEqual(await readLocal([KEY, "rewards"]), { [KEY]: graph, rewards: [{ id: "TEST_ONLY" }] });
    fail = true;
    graph.nodes["1"].user.order = -99;
    await assert.rejects(writeLocal({ [KEY]: graph, rewards: [] }), /disk failure/);
    const restored = await readLocal([KEY, "rewards"]);
    assert.equal(restored[KEY].nodes["1"].user.order, 500);
    assert.equal(restored.rewards.length, 1);
  } finally { globalThis.chrome = previous; }
});

test("slow compression cannot overwrite a later save and inputs are captured at submission", async () => {
  const previous = globalThis.chrome, writes = [], stored = {};
  let rejectFirst = true;
  globalThis.chrome = { storage: { local: {
    async get(keys) { return structuredClone(Object.fromEntries(keys.filter(key => key in stored).map(key => [key, stored[key]]))); },
    async set(value) {
      if (rejectFirst) { rejectFirst = false; throw Error("first commit failed"); }
      writes.push(structuredClone(value));
      Object.assign(stored, structuredClone(value));
    }
  } } };
  try {
    const large = largeGraph(), small = { nodes: { final: { title: "submitted" } } };
    const rewards = [{ id: "submitted" }];
    const first = writeLocal({ [KEY]: large });
    const second = writeLocal({ [KEY]: small, rewards });
    small.nodes.final.title = "uncommitted edit";
    rewards[0].id = "uncommitted edit";
    await assert.rejects(first, /first commit failed/);
    await second;
    assert.equal(writes.length, 1);
    assert.equal(writes[0][KEY].nodes.final.title, "submitted");
    assert.equal((await decodeGraphSnapshot(writes[0][ACTIVE_GRAPH_KEY])).nodes.final.title, "submitted");
    assert.equal(writes[0].rewards[0].id, "submitted");
  } finally { globalThis.chrome = previous; }
});

test("idle decompressed text expires without modifying graph data", async context => {
  const encoded = await encodeGraphSnapshot(largeGraph());
  releaseDecodedGraph();
  const NativeStream = globalThis.DecompressionStream;
  let decodes = 0;
  globalThis.DecompressionStream = class extends NativeStream {
    constructor(...args) { super(...args); decodes++; }
  };
  context.mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const first = await decodeGraphSnapshot(encoded);
    await decodeGraphSnapshot(encoded);
    assert.equal(decodes, 1);
    context.mock.timers.tick(60001);
    assert.deepEqual(await decodeGraphSnapshot(encoded), first);
    assert.equal(decodes, 2);
  } finally {
    releaseDecodedGraph();
    context.mock.timers.reset();
    globalThis.DecompressionStream = NativeStream;
  }
});
