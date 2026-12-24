import assert from "node:assert/strict";
import test from "node:test";
import { readLocal, writeLocal, GRAPH_STORAGE_KEY as KEY, GRAPH_ARCHIVE_KEY, ACTIVE_GRAPH_KEY } from "./graph-storage.js";
import { emptyGraph } from "./graph-core.js";

// Closed/accepted parts live in their own key: ordinary writes must not
// rewrite them, and every read must return the exact same graph as before.
test("open-task writes leave the closed-part archive untouched and reads stay exact", async () => {
  const previous = globalThis.chrome, sets = [], listeners = [];
  const stored = {};
  globalThis.chrome = { storage: { local: {
    async set(values) {
      sets.push(Object.keys(values));
      const changes = Object.fromEntries(Object.entries(values).map(([key, value]) =>
        [key, { oldValue: stored[key], newValue: structuredClone(value) }]));
      Object.assign(stored, structuredClone(values));
      for (const listener of listeners) listener(changes, "local");
    },
    async get(keys) {
      return structuredClone(Object.fromEntries((keys == null ? Object.keys(stored) : [].concat(keys))
        .filter(key => key in stored).map(key => [key, stored[key]])));
    },
    async remove(keys) { for (const key of [].concat(keys)) delete stored[key]; },
  }, onChanged: { addListener(listener) { listeners.push(listener); }, removeListener() {} } } };
  const graph = emptyGraph();
  const filler = "已完成 TEST_ONLY ".repeat(30);
  graph.nodes.open = { id: "open", auto: { title: "open task", type: "Task", status: "open" }, user: {} };
  for (let i = 0; i < 2500; i++) {
    graph.nodes["closed" + i] = { id: "closed" + i, auto: { title: filler + i, type: "Task", status: "open" },
      user: { accepted: true } };
    if (i % 400 === 0) graph.nodes["live" + i] = { id: "live" + i,
      auto: { title: "live " + i, type: "NextAction", parentId: "open", status: "open" }, user: {} };
    if (i) graph.edges["e" + i] = { from: "closed" + (i - 1), to: "closed" + i, type: "supports" };
  }
  graph.edges.live = { from: "open", to: "live0", type: "supports" };
  const exact = async () => {
    const back = (await readLocal(KEY))[KEY];
    delete back.agentSessionsStorageVersion;
    // Runtime shards already re-add some top-level keys at the end; node and
    // edge order is what the archive must reproduce exactly.
    assert.equal(JSON.stringify(back.nodes), JSON.stringify(graph.nodes));
    assert.equal(JSON.stringify(back.edges), JSON.stringify(graph.edges));
    assert.deepEqual(back, graph);
  };
  try {
    await writeLocal({ [KEY]: graph });
    assert.ok(stored[GRAPH_ARCHIVE_KEY], "closed parts are archived");
    await exact();

    sets.length = 0;
    graph.nodes.added = { id: "added", auto: { title: "new step", type: "NextAction", parentId: "open", status: "open" }, user: {} };
    await writeLocal({ [KEY]: graph });
    assert.ok(sets.flat().includes(KEY) && sets.flat().includes(ACTIVE_GRAPH_KEY));
    assert.ok(!sets.flat().includes(GRAPH_ARCHIVE_KEY), "a new open node does not rewrite the archive");
    await exact();

    sets.length = 0;
    graph.nodes.closed7 = { ...graph.nodes.closed7, user: { ...graph.nodes.closed7.user, note: "edited" } };
    await writeLocal({ [KEY]: graph });
    assert.ok(sets.flat().includes(GRAPH_ARCHIVE_KEY), "editing a closed node rewrites the archive");
    await exact();

    graph.nodes.open = { ...graph.nodes.open, user: { accepted: true } };
    delete graph.nodes.closed3;
    await writeLocal({ [KEY]: graph });
    await exact();
  } finally {
    globalThis.chrome = previous;
  }
});
