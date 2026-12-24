import assert from "node:assert/strict";
import test from "node:test";
import { createFocusFlowConfigStore, mergeFocusFlowConfig, slimFocusFlowConfig,
  FOCUSFLOW_KEY as KEY, FOCUSFLOW_RUNTIME_KEY as HOT, RUNTIME_LIMIT, CONFIG_CACHE_LIMIT } from "./focusflow-config.js";
import { readLocal } from "./graph-storage.js";
import { emptyGraph } from "./graph-core.js";
import { prepareRewardSave, REWARD_COMPLETIONS_KEY } from "./reward-save.js";
import { consoleSnapshot } from "./task-console-core.js";
import { mergeSyncPayloads } from "./focusflow-bridge.js";
import { sidebarSnapshot } from "./sidebar-queue-bridge.js";

const fixture = () => ({ token: "TEST_ONLY", instanceId: "TEST_ONLY", pending: [], statuses: {},
  state: { tasks: [{ id: "TEST_ONLY", node_id: "TEST_ONLY", nodes: [{ text: "TEST ONLY" }] }],
    execution: { elapsed_seconds: 1 } }, lastSync: 1 });
function harness(initial = fixture(), echo = true) {
  const values = { [KEY]: structuredClone(initial) }, listeners = new Set(), writes = [];
  let reads = 0;
  const storage = {
    local: {
      get: async keys => {
        reads++;
        return structuredClone(Object.fromEntries((keys == null ? Object.keys(values) :
          typeof keys === "string" ? [keys] : keys).map(key => [key, values[key]])));
      },
      set: async changes => {
        writes.push(structuredClone(changes));
        const event = Object.fromEntries(Object.entries(changes).map(([key, value]) =>
          [key, { oldValue: structuredClone(values[key]), newValue: structuredClone(value) }]));
        Object.assign(values, structuredClone(changes));
        if (echo) listeners.forEach(fn => fn(event, "local"));
      },
    },
    onChanged: { addListener: fn => listeners.add(fn), removeListener: fn => listeners.delete(fn) },
  };
  return { storage, values, writes, store: createFocusFlowConfigStore(storage), reads: () => reads };
}

test("legacy full/slim configs load; migration preserves hidden merged context", async () => {
  for (const slim of [false, true]) {
    const cfg = fixture();
    cfg.state.tasks.push({ id: "hidden", hidden: true, nodes: [1], planning_evidence: [2] },
      { id: "merged", hidden: true, merged_into: "TEST_ONLY", nodes: [3] });
    const h = harness(slim ? slimFocusFlowConfig(cfg) : cfg);
    const read = await h.store.read();
    assert.equal(read.lastSync, 1);
    await h.store.save(read);
    assert.equal(h.values[KEY].state.tasks[1].context_omitted, true);
    assert.equal(h.values[KEY].state.tasks[1].nodes, undefined);
    assert.deepEqual(h.values[KEY].state.tasks[2].nodes, [3]);
    assert.equal((await h.store.read()).state.execution.elapsed_seconds, 1);
    assert.equal(h.values[KEY].lastSync, undefined);
    assert.equal(h.values[KEY].state.execution, undefined);
  }
});

test("one full read for repeated peek/read/save; changed tasks still write", async () => {
  const h = harness(), cfg = await h.store.read();
  await h.store.save(cfg);
  h.writes.length = 0;
  for (let i = 2; i < 10; i++) {
    const next = await h.store.read();
    next.lastSync = i; next.state.execution.elapsed_seconds = i;
    await h.store.save(next); await h.store.peek();
  }
  assert.equal(h.reads(), 1);
  assert.equal(h.writes.filter(row => row[KEY]).length, 0);
  const next = await h.store.read(); next.state.tasks[0].title = "TEST ONLY changed";
  await h.store.save(next);
  assert.equal(h.values[KEY].state.tasks[0].title, "TEST ONLY changed");
});

test("external write updates the next read and rejects stale saves without draining outbox", async () => {
  const h = harness(), stale = await h.store.read();
  await h.storage.local.set({ [KEY]: { ...fixture(), pending: [{ body: { op_id: "new" } }] },
    TEST_ONLY_outbox: { later: true } });
  assert.equal((await h.store.read()).pending[0].body.op_id, "new");
  stale.error = "TEST ONLY offline";
  await assert.rejects(h.store.save(stale, { TEST_ONLY_outbox: {} }), /changed/);
  assert.deepEqual(h.values.TEST_ONLY_outbox, { later: true });
  assert.equal(h.values[KEY].pending[0].body.op_id, "new");
});

test("pairing changes cannot be overwritten by an old in-flight request", async () => {
  const h = harness(), stale = await h.store.read();
  await h.storage.local.set({ [KEY]: { ...fixture(), token: "TEST_ONLY_new" } });
  await assert.rejects(h.store.save(stale), /changed/);
  assert.equal(h.values[KEY].token, "TEST_ONLY_new");
});

test("new runtime wins collisions across repeated saves of the same old object", async () => {
  const h = harness(), first = await h.store.read();
  await h.store.save(first);
  const stale = await h.store.read();
  await h.storage.local.set({ [HOT]: { ...h.values[HOT],
    fields: { ...h.values[HOT].fields, lastSync: 100 } } });
  stale.lastSync = 2; stale.error = "TEST ONLY failure";
  await h.store.save(stale);
  stale.error = "TEST ONLY another failure";
  await h.store.save(stale);
  assert.equal((await h.store.read()).lastSync, 100);
  assert.equal((await h.store.read()).error, "TEST ONLY another failure");
});

test("durable completion transfer is one atomic write, still slimmed", async () => {
  const cfg = fixture();
  cfg.state.tasks[0].hidden = true;
  const h = harness(cfg), next = await h.store.read();
  next.pending.push({ body: { op_id: "TEST_ONLY" } });
  await h.store.save(next, { TEST_ONLY_outbox: {} });
  assert.equal(h.writes.length, 1);
  assert.deepEqual(h.writes[0].TEST_ONLY_outbox, {});
  assert.equal(h.writes[0][KEY].state.tasks[0].nodes, undefined);
});

test("cache does not alias caller mutations, including delayed or absent event echoes", async () => {
  const h = harness(fixture(), false), cfg = await h.store.read();
  await h.store.save(cfg);
  cfg.statuses.TEST_ONLY = "resolved";
  cfg.state.tasks[0].title = "TEST ONLY unsaved";
  cfg.state.execution.elapsed_seconds = 999;
  const current = await h.store.read();
  assert.equal(current.statuses.TEST_ONLY, undefined);
  assert.equal(current.state.tasks[0].title, undefined);
  assert.equal(current.state.execution.elapsed_seconds, 1);
  await h.store.save(cfg);
  assert.equal(h.values[KEY].statuses.TEST_ONLY, "resolved");
});

test("large runtime values fall back without data loss; hot key stays bounded", async () => {
  const h = harness(), cfg = await h.store.read();
  cfg.state.execution.detail = "X".repeat(RUNTIME_LIMIT);
  await h.store.save(cfg);
  assert.ok(Buffer.byteLength(JSON.stringify(h.values[HOT])) <= RUNTIME_LIMIT);
  assert.equal((await h.store.read()).state.execution.detail.length, RUNTIME_LIMIT);
});

test("oversize error text stays bounded without rewriting task content", async () => {
  const h = harness(), cfg = await h.store.read();
  await h.store.save(cfg);
  h.writes.length = 0;
  cfg.error = "TEST ONLY ".repeat(RUNTIME_LIMIT);
  await h.store.save(cfg);
  assert.equal(h.writes.filter(row => row[KEY]).length, 0);
  assert.ok(h.values[HOT].fields.error.length < 4100);
});

test("failed storage writes do not advance the cache or discard pending completions", async () => {
  const h = harness(), cfg = await h.store.read();
  const set = h.storage.local.set;
  h.storage.local.set = async () => { throw Error("TEST ONLY write failed"); };
  cfg.pending.push({ body: { op_id: "TEST_ONLY" } });
  await assert.rejects(h.store.save(cfg, { TEST_ONLY_outbox: {} }), /write failed/);
  assert.deepEqual((await h.store.read()).pending, []);
  h.storage.local.set = set;
  await h.store.save(cfg, { TEST_ONLY_outbox: {} });
  assert.equal(h.values[KEY].pending.length, 1);
});

test("external event before set resolves cannot be overwritten by cache bookkeeping", async () => {
  const h = harness(), cfg = await h.store.read(), set = h.storage.local.set;
  h.storage.local.set = async values => {
    await set(values);
    await set({ [KEY]: { ...h.values[KEY], pending: [{ body: { op_id: "TEST_ONLY_later" } }] } });
  };
  await h.store.save(cfg);
  assert.equal((await h.store.read()).pending[0].body.op_id, "TEST_ONLY_later");
  await assert.rejects(h.store.save(cfg), /changed/);
});

test("oversize config is usable but not retained by the worker cache", async () => {
  const cfg = fixture();
  cfg.state.tasks[0].nodes[0].text = "X".repeat(CONFIG_CACHE_LIMIT);
  const h = harness(cfg);
  await h.store.peek(); await h.store.peek();
  assert.equal(h.reads(), 2);
});

test("external write during initial read cannot seed a stale cache", async () => {
  const h = harness(), original = h.storage.local.get;
  let release, entered;
  const waiting = new Promise(resolve => { entered = resolve; });
  h.storage.local.get = async keys => {
    const values = await original(keys);
    if (h.reads() === 1) { entered(); await new Promise(resolve => { release = resolve; }); }
    return values;
  };
  const reading = h.store.read();
  await waiting;
  await h.storage.local.set({ [KEY]: { ...fixture(), error: "TEST ONLY newer" } });
  release();
  assert.equal((await reading).error, "TEST ONLY newer");
});

test("a cached read observes an external event delivered in the await continuation gap", async () => {
  const h = harness();
  await h.store.read();
  const reading = h.store.read();
  await h.storage.local.set({ [KEY]: { ...fixture(), error: "TEST ONLY concurrent update" } });
  assert.equal((await reading).error, "TEST ONLY concurrent update");
});

test("readLocal composes small runtime state, unrelated graph format stays intact", async () => {
  const h = harness(), cfg = await h.store.read();
  await h.store.save(cfg);
  const original = globalThis.chrome;
  globalThis.chrome = { storage: h.storage };
  try {
    const values = await readLocal([KEY]);
    assert.equal(values[KEY].state.execution.elapsed_seconds, 1);
    assert.equal(HOT in values, false);
    assert.equal(mergeFocusFlowConfig(h.values[KEY], { owner: "unrelated", fields: { error: "bad" } }).error, undefined);
  } finally { globalThis.chrome = original; }
});

test("context_omitted is accepted by reward, console, sidebar and merge readers", () => {
  const graph = emptyGraph();
  graph.nodes.TEST_ONLY = { id: "TEST_ONLY", type: "Task", auto: { title: "TEST ONLY" },
    user: { accepted: true, waiting: true } };
  const cfg = fixture();
  cfg.state.tasks[0] = { id: "TEST_ONLY", node_id: "TEST_ONLY", hidden: true,
    context_omitted: true, version: 7 };
  const prepared = prepareRewardSave(graph, { [KEY]: cfg }, "TEST_ONLY");
  assert.equal(prepared.writes[REWARD_COMPLETIONS_KEY].TEST_ONLY.body.version, 7);
  assert.doesNotThrow(() => consoleSnapshot(graph, { focusflow: cfg }));
  assert.doesNotThrow(() => sidebarSnapshot(graph));
  assert.deepEqual(mergeSyncPayloads(graph, [], cfg.state.tasks, null), []);
  const reopened = [{ node_id: "TEST_ONLY", nodes: [{ text: "TEST ONLY new context" }] }];
  assert.deepEqual(mergeSyncPayloads(graph, reopened, cfg.state.tasks, null), reopened);
});
