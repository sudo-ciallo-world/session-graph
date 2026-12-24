import test from "node:test";
import assert from "node:assert/strict";
import { emptyGraph } from "./graph-core.js";
import { activeGraph } from "./active-graph.js";
import { createGraphMemory } from "./graph-memory.js";
import { writeLocal, decodeGraphSnapshot, ACTIVE_GRAPH_KEY, GRAPH_STORAGE_KEY } from "./graph-storage.js";
import { createViewSnapshotReader } from "./view-snapshot.js";

function fixture() {
  const graph = emptyGraph();
  const add = (id, parentId = null, user = {}) => {
    graph.nodes[id] = { id, type: "Task", auto: { title: id, parentId, status: "normal" }, user };
    return graph.nodes[id];
  };
  add("active", null, { order: 7 });
  for (let i = 0; i < 90; i++) {
    add("done" + i, null, { accepted: true });
    add("detail" + i, "done" + i).type = "Conclusion";
  }
  add("resolved", null, { status: "resolved" });
  add("waiting", "resolved", { waiting: true, parentId: "resolved", order: 2 });
  add("waiting-step", "waiting");
  add("waiting-done", "waiting", { accepted: true });
  add("not-waiting", "resolved");
  return graph;
}

test("completed branches are cold; waiting descendants preserve actual parents, order and evidence", () => {
  const graph = fixture(), snapshot = structuredClone(graph);
  const active = activeGraph(graph);
  assert.deepEqual(Object.keys(active.nodes).sort(), ["active", "resolved", "waiting", "waiting-step"]);
  assert.equal(active.nodes.waiting.user.parentId, "resolved");
  assert.equal(active.nodes.waiting.user.order, 2);
  assert.equal(active.viewStats.totalNodeCount, Object.keys(graph.nodes).length);
  assert.equal(active.viewStats.activeNodeCount, 4);
  assert.deepEqual(graph, snapshot);
});

test("archive and active projection commit together, and partial views cannot overwrite the archive", async () => {
  const previous = globalThis.chrome, commits = [], stored = {};
  globalThis.chrome = { storage: { local: {
    get: async keys => structuredClone(Object.fromEntries(keys.filter(key => key in stored).map(key => [key, stored[key]]))),
    set: async values => { commits.push(structuredClone(values)); Object.assign(stored, structuredClone(values)); }
  } } };
  try {
    const graph = fixture();
    await writeLocal({ [GRAPH_STORAGE_KEY]: graph });
    assert.equal(commits.length, 1);
    const active = await decodeGraphSnapshot(commits[0][ACTIVE_GRAPH_KEY]);
    const archive = await decodeGraphSnapshot(commits[0][GRAPH_STORAGE_KEY]);
    assert.equal(Object.keys(active.nodes).length, 4);
    assert.ok(archive.nodes.done1);
    assert.throws(() => writeLocal({ [GRAPH_STORAGE_KEY]: active }), /partial/);
    graph.nodes.done1.user.accepted = false;
    await writeLocal({ [GRAPH_STORAGE_KEY]: graph });
    assert.ok((await decodeGraphSnapshot(commits[1][ACTIVE_GRAPH_KEY])).nodes.detail1);
  } finally { globalThis.chrome = previous; }
});

test("active readers neither request nor cache archive change events", async () => {
  const calls = [];
  const reader = createViewSnapshotReader(async keys => {
    calls.push(keys);
    return { [ACTIVE_GRAPH_KEY]: activeGraph(fixture()) };
  }, [ACTIVE_GRAPH_KEY]);
  reader.acceptChanges({ [GRAPH_STORAGE_KEY]: { newValue: fixture() } }, "local");
  const values = await reader.read();
  assert.deepEqual(calls, [[ACTIVE_GRAPH_KEY]]);
  assert.equal(values[GRAPH_STORAGE_KEY], undefined);
  assert.equal(Object.keys(values[ACTIVE_GRAPH_KEY].nodes).length, 4);
});

test("the read-only sidebar poll clones only active nodes and cannot mutate the authoritative graph", async () => {
  const memory = createGraphMemory(async () => fixture());
  const live = await memory.active();
  assert.equal(Object.keys(live.nodes).length, 4);
  live.nodes.active.user.order = 100;
  const complete = await memory.read();
  assert.ok(complete.nodes.done89);
  assert.equal(complete.nodes.active.user.order, 7);
});
