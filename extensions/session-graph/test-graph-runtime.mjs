import test from "node:test";
import assert from "node:assert/strict";
import { splitGraphRuntime, mergeGraphRuntime, applyGraphRuntimeChanges, GRAPH_RUNTIME_KEY as INDEX } from "./graph-runtime.js";
import { emptyGraph } from "./graph-core.js";
import { createGraphMemory } from "./graph-memory.js";
import { createViewSnapshotReader } from "./view-snapshot.js";
import { encodeStoredGraph, encodeGraphSnapshot, decodeGraphSnapshot, readLocal, writeLocal,
  GRAPH_STORAGE_KEY as KEY, ACTIVE_GRAPH_KEY as ACTIVE } from "./graph-storage.js";
function fixture() {
  const graph = emptyGraph();
  graph.nodes.a = { id: "a", type: "Task", auto: { updatedAt: 1, title: "TEST ONLY" }, user: { order: 7 } };
  graph.replyChecks = { a: { completedAt: 1 }, b: { reviewedAt: 2 } };
  graph.priority.pendingTaskIds = Array.from({ length: 300 }, (_, i) => "TEST_ONLY_" + i);
  graph.reorganization.countedAssistantMessageIds = { a: true, b: true };
  return graph;
}
function pack(graph) {
  const split = splitGraphRuntime(graph);
  return { cold: { ...split.cold, _graphRuntimeBase: "TEST_ONLY" },
    values: { [INDEX]: { ...split.index, base: "TEST_ONLY" }, ...split.parts } };
}
function changes(before, after) {
  return Object.fromEntries([...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter(key => JSON.stringify(before[key]) !== JSON.stringify(after[key]))
    .map(key => [key, { oldValue: structuredClone(before[key]), newValue: structuredClone(after[key]) }]));
}
test("runtime roundtrip preserves every field, nulls, arrays and manual structure", () => {
  const graph = fixture(), stored = pack(graph);
  assert.deepEqual(mergeGraphRuntime(stored.cold, stored.values), graph);
  assert.equal(stored.cold.nodes.a.auto.updatedAt, undefined);
  assert.equal(stored.cold.nodes.a.user.order, 7);
});
test("incremental listener patches additions, deletions, array shrink and timestamp removal", () => {
  const before = fixture(), after = structuredClone(before);
  delete after.replyChecks.a;
  after.replyChecks.c = { dismissed: true };
  after.priority.pendingTaskIds = ["new"];
  delete after.nodes.a.auto.updatedAt;
  delete after.reorganization.countedAssistantMessageIds;
  delete after.semantic.metrics;
  const update = changes(pack(before).values, pack(after).values);
  assert.deepEqual(applyGraphRuntimeChanges(before, update), after);
  assert.equal(before.nodes.a.auto.updatedAt, 1);
});
test("empty maps/arrays and absent reorganization remain distinguishable", () => {
  for (const initial of [fixture().reorganization, null, {}])
  for (const value of [undefined, null, {}, { countedAssistantMessageIds: {} }]) {
    const before = fixture(), after = structuredClone(before);
    before.reorganization = initial;
    if (value === undefined) delete after.reorganization;
    else after.reorganization = value;
    after.replyChecks = {};
    after.priority.pendingTaskIds = [];
    const packed = pack(after);
    assert.deepEqual(mergeGraphRuntime(packed.cold, packed.values), after);
    assert.deepEqual(applyGraphRuntimeChanges(before, changes(pack(before).values, packed.values)), after);
  }
});
test("reusing a view drops timestamps absent from the latest runtime snapshot", () => {
  const before = fixture(), after = structuredClone(before);
  delete after.nodes.a.auto.updatedAt;
  const packed = pack(after);
  assert.deepEqual(mergeGraphRuntime({ ...before, _graphRuntimeBase: "TEST_ONLY" }, packed.values), after);
});
test("runtime descriptor type changes do not depend on storage event key order", () => {
  const variants = [null, {}, { a: 1 }, Array.from({ length: 270 }, (_, i) => i)];
  for (const oldValue of variants) for (const newValue of variants) {
    const before = fixture(), after = fixture();
    before.reorganization.countedAssistantMessageIds = oldValue;
    after.reorganization.countedAssistantMessageIds = newValue;
    const update = changes(pack(before).values, pack(after).values);
    assert.deepEqual(applyGraphRuntimeChanges(before, update), after);
    assert.deepEqual(applyGraphRuntimeChanges(before, Object.fromEntries(Object.entries(update).reverse())), after);
  }
});
test("graph memory and snapshot listeners accept small changes without loading the base", async () => {
  let reads = 0;
  const before = fixture(), after = structuredClone(before);
  after.semantic.metrics.totalCalls++;
  after.replyChecks.a.completedAt++;
  const update = changes(pack(before).values, pack(after).values);
  const memory = createGraphMemory(async () => { reads++; return before; });
  await memory.read(); await memory.active();
  memory.acceptChanges(update, "local");
  assert.deepEqual(await memory.read(), after);
  assert.equal(reads, 1);
  const snapshot = createViewSnapshotReader(async () => ({ [KEY]: pack(before).cold, ...pack(before).values }));
  await snapshot.read();
  snapshot.acceptChanges(update, "local");
  const values = await snapshot.read();
  assert.deepEqual(mergeGraphRuntime(values[KEY], values), after);
});
test("mismatched or missing shards fail closed instead of silently dropping graph data", () => {
  const packed = pack(fixture());
  assert.throws(() => mergeGraphRuntime(packed.cold, {}), /mismatch/);
  delete packed.values[packed.values[INDEX].descriptors[0].parts[0]];
  assert.throws(() => mergeGraphRuntime(packed.cold, packed.values), /Missing/);
});

async function harness(run) {
  const old = globalThis.chrome, values = {}, writes = [], listeners = new Set();
  const local = {
    getKeys: async () => Object.keys(values),
    get: async keys => structuredClone(Object.fromEntries((Array.isArray(keys) ? keys : [keys])
      .filter(key => key in values).map(key => [key, values[key]]))),
    set: async next => {
      const update = changes(values, { ...values, ...next });
      Object.assign(values, structuredClone(next)); writes.push(next);
      listeners.forEach(fn => fn(update, "local"));
    },
    remove: async keys => {
      const next = { ...values };
      for (const key of keys) delete next[key];
      const update = changes(values, next);
      for (const key of keys) delete values[key];
      listeners.forEach(fn => fn(update, "local"));
    },
  };
  globalThis.chrome = { storage: { local, onChanged: {
    addListener: fn => listeners.add(fn), removeListener: fn => listeners.delete(fn),
  } } };
  try { await run({ values, writes, local }); } finally { globalThis.chrome = old; }
}
test("plain, json-v1 and gzip-v1 profiles migrate on the first atomic write", async () => {
  for (const format of ["plain", "json", "gzip"]) await harness(async ({ values, writes }) => {
    const graph = fixture();
    for (let i = 0; i < 501; i++) graph.nodes["TEST_ONLY_" + i] =
      { id: "TEST_ONLY_" + i, type: "Task", source: { text: "TEST ONLY ".repeat(250) }, auto: {}, user: {} };
    const raw = format === "plain" ? graph : format === "json" ? encodeStoredGraph(graph) : await encodeGraphSnapshot(graph);
    values[KEY] = structuredClone(raw); values[ACTIVE] = structuredClone(raw);
    assert.deepEqual((await readLocal([KEY]))[KEY], graph);
    await writeLocal({ [KEY]: graph, TEST_ONLY_receipt: 1 });
    assert.equal(writes.length, 1);
    assert.equal(values[ACTIVE].storageFormat, "session-graph-gzip-v1");
    assert.deepEqual((await readLocal([KEY]))[KEY], graph);
    assert.equal(mergeGraphRuntime(await decodeGraphSnapshot(values[ACTIVE]), values).nodes.a.user.order, 7);
  });
});
test("initial view reuse retains nodes omitted only by the previous display filter", async () => {
  await harness(async () => {
    globalThis.chrome.tabs = { query: async () => [] };
    const graph = fixture();
    graph.nodes.b = { ...structuredClone(graph.nodes.a), id: "b" };
    await writeLocal({ [KEY]: graph });
    const { readInitialView } = await import("./initial-view.js?TEST_ONLY_reuse");
    const first = await readInitialView(null, value => ({ ...value, nodes: { a: value.nodes.a } }));
    assert.equal(first.graph.nodes.b, undefined);
    graph.semantic.metrics.totalCalls++;
    await writeLocal({ [KEY]: graph });
    const second = await readInitialView(first);
    assert.ok(second.graph.nodes.b, "a display filter must not shrink the reusable stored graph");
    assert.equal(second.graph.semantic.metrics.totalCalls, graph.semantic.metrics.totalCalls);
  });
});
test("queued captures are immutable and commits retain request order", async () => {
  await harness(async ({ values }) => {
    const graph = fixture();
    const first = writeLocal({ [KEY]: graph, TEST_ONLY_order: 1 });
    graph.nodes.a.user.order = 99;
    const second = writeLocal({ [KEY]: graph, TEST_ONLY_order: 2 });
    graph.nodes.a.user.order = 100;
    await Promise.all([first, second]);
    assert.equal(values.TEST_ONLY_order, 2);
    assert.equal((await readLocal([KEY]))[KEY].nodes.a.user.order, 99);
  });
});
test("external runtime writes invalidate dedup, even when a caller restores an older value", async () => {
  await harness(async ({ values, local }) => {
    const graph = fixture();
    await writeLocal({ [KEY]: graph });
    const key = Object.keys(values).find(key => values[key]?.path?.[0] === "replyChecks" &&
      Object.hasOwn(values[key].data, "a"));
    await local.set({ [key]: { ...values[key], data: { ...values[key].data, a: { completedAt: 99 } } } });
    await writeLocal({ [KEY]: graph });
    assert.equal((await readLocal([KEY]))[KEY].replyChecks.a.completedAt, 1);
  });
});
test("an external write before commit resolution cannot restore a stale dedup cache", async () => {
  await harness(async ({ values, local }) => {
    const graph = fixture();
    await writeLocal({ [KEY]: graph });
    const key = Object.keys(values).find(key => values[key]?.path?.[0] === "replyChecks" &&
      Object.hasOwn(values[key].data, "a"));
    const set = local.set;
    local.set = async next => {
      await set(next);
      await set({ [key]: { ...values[key], data: { ...values[key].data, a: { completedAt: 99 } } } });
    };
    graph.replyChecks.a.completedAt = 2;
    await writeLocal({ [KEY]: graph });
    local.set = set;
    await writeLocal({ [KEY]: graph });
    assert.equal((await readLocal([KEY]))[KEY].replyChecks.a.completedAt, 2);
  });
});
test("an external write during restart initialization is re-read before deduplication", async () => {
  await harness(async ({ values, local }) => {
    const graph = fixture();
    await writeLocal({ [KEY]: graph });
    const key = Object.keys(values).find(key => values[key]?.path?.[0] === "replyChecks" &&
      Object.hasOwn(values[key].data, "a"));
    const get = local.get;
    let injected = false;
    local.get = async keys => {
      const snapshot = await get(keys);
      if (!injected && keys.includes(KEY)) {
        injected = true;
        await local.set({ [key]: { ...values[key], data: { ...values[key].data, a: { completedAt: 99 } } } });
      }
      return snapshot;
    };
    const restarted = await import("./graph-storage.js?TEST_ONLY_initialization_race");
    await restarted.writeLocal({ [KEY]: graph });
    assert.ok(injected);
    assert.equal((await readLocal([KEY]))[KEY].replyChecks.a.completedAt, 1);
  });
});
