// Runtime-only graph writes (semantic status, reorganization state) must store
// exactly what the full write stores, without stringifying every node.
import assert from "node:assert/strict";
import test from "node:test";
import { emptyGraph } from "./graph-core.js";

const KEY = "ctg:graph:v2";
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

function makeStore() {
  const data = {}, listeners = [];
  const local = {
    async get(keys) {
      const list = keys == null ? Object.keys(data) : [].concat(keys);
      return structuredClone(Object.fromEntries(list.filter(k => k in data).map(k => [k, data[k]])));
    },
    async set(values) {
      const changes = {};
      for (const [k, v] of Object.entries(structuredClone(values))) {
        changes[k] = { oldValue: data[k], newValue: v };
        data[k] = v;
      }
      for (const fn of listeners) fn(changes, "local");
    },
    async remove(keys) {
      const changes = {};
      for (const k of [].concat(keys)) if (k in data) { changes[k] = { oldValue: data[k] }; delete data[k]; }
      for (const fn of listeners) fn(changes, "local");
    },
  };
  return { data, chrome: { runtime: { id: "test" }, storage: { local,
    onChanged: { addListener: fn => listeners.push(fn), removeListener() {} } } } };
}

function makeGraph(n = 3000) {
  const graph = emptyGraph();
  for (let i = 0; i < n; i++) graph.nodes["n" + i] = {
    id: "n" + i, type: "Task", updatedAt: 1000 + i,
    auto: { title: "任务 " + i, messageRefs: [{ conversationId: "c" + (i % 7), messageId: "m" + i }] },
    user: { parentId: i ? "n0" : null, order: i },
  };
  for (let i = 1; i < n / 2; i++) graph.edges["e" + i] = { from: "n" + i, to: "n" + (i + 1), type: "supports" };
  graph.agentSessions = { open1: { id: "open1", open: true }, closed1: { id: "closed1", open: false } };
  graph.priority = { ...(graph.priority || {}), questions: [{ id: "q1" }], pendingTaskIds: ["n1"] };
  return graph;
}

// Two isolated module instances: A always does the full write, B uses the
// runtime path. Each sees only its own chrome.storage.
async function pair() {
  const a = makeStore(), b = makeStore();
  const A = await import("./graph-storage.js?full=" + Math.random());
  const B = await import("./graph-storage.js?rt=" + Math.random());
  assert.equal(typeof B.writeGraphRuntime, "function", "graph-storage.js must export writeGraphRuntime");
  const run = async (store, fn) => { globalThis.chrome = store.chrome; return fn(); };
  return {
    a, b,
    full: values => run(a, () => A.writeLocal(structuredClone(values))),
    fullB: values => run(b, () => B.writeLocal(structuredClone(values))),
    rt: values => run(b, () => B.writeGraphRuntime(structuredClone(values))),
    same(label) {
      const keys = [...new Set([...Object.keys(a.data), ...Object.keys(b.data)])].sort();
      // Structural writes mint a random base id; compare everything else.
      const text = v => JSON.stringify(v)?.replace(UUID, "<uuid>");
      const diff = keys.filter(k => text(a.data[k]) !== text(b.data[k]));
      assert.deepEqual(diff, [], `${label}: stored keys differ`);
    },
  };
}
const sorted = data => Object.fromEntries(Object.keys(data).sort().map(k => [k, data[k]]));

test("runtime-only writes store byte-identical results to full writes", async () => {
  const previous = globalThis.chrome;
  try {
    const p = await pair();
    const graph = makeGraph();
    await p.full({ [KEY]: graph }); await p.fullB({ [KEY]: graph });
    p.same("baseline");

    const steps = [
      ["semantic analyzing", g => { g.semantic.status = "analyzing"; g.semantic.lastError = ""; }],
      ["metrics", g => { g.semantic.metrics = { activeCalls: 1, recent: [{ status: "success" }] }; }],
      ["reorg fields", g => { Object.assign(g.reorganization, { status: "analyzing", startedAt: 5, batchCount: 3, currentScope: "full" }); }],
      ["reorg key removed", g => { delete g.reorganization.currentScope; g.semantic.status = "idle"; }],
      ["semantic error", g => { g.semantic.status = "error"; g.semantic.lastError = "boom"; g.semantic.lastRunAt = 9; }],
      ["pending ids", g => { g.priority.pendingTaskIds = ["n2", "n3"]; }],
      ["open session", g => { g.agentSessions.open1.title = "new"; }],
      // cold changes must silently fall back to the full write
      ["cold priority", g => { g.priority.questions = []; }],
      ["closed session", g => { g.agentSessions.closed1.title = "x"; }],
      ["node added", g => { g.nodes.extra = { id: "extra", type: "Task", auto: { title: "new" }, user: {} }; }],
      ["edge removed", g => { delete g.edges.e1; }],
      ["runtime after fallback", g => { g.semantic.status = "analyzing"; }],
    ];
    for (const [label, change] of steps) {
      change(graph);
      const ra = await p.full({ [KEY]: graph });
      const rb = await p.rt({ [KEY]: graph });
      assert.equal(rb.structural, ra.structural, label);
      assert.deepEqual(rb.writtenKeys.sort(), ra.writtenKeys.sort(), label);
      p.same(label);
    }

    // Another context rewrites the graph: the cache is dropped and the next
    // runtime write must not reuse stale node shards.
    const other = structuredClone(graph);
    other.nodes.n5.auto.title = "changed elsewhere";
    await p.full({ [KEY]: other }); await p.fullB({ [KEY]: other });
    const otherB = await import("./graph-storage.js?other=" + Math.random());
    globalThis.chrome = p.b.chrome; await otherB.writeLocal(structuredClone({ [KEY]: other }));
    other.semantic.status = "idle";
    await p.full({ [KEY]: other }); await p.rt({ [KEY]: other });
    p.same("after external write");
  } finally { globalThis.chrome = previous; }
});

test("runtime-only write skips per-node serialization", async () => {
  const previous = globalThis.chrome, stringify = JSON.stringify;
  try {
    const p = await pair();
    const graph = makeGraph(4000);
    await p.fullB({ [KEY]: graph });
    graph.semantic.status = "analyzing";
    let calls = 0;
    JSON.stringify = function (...args) { calls++; return stringify.apply(this, args); };
    await p.rt({ [KEY]: graph });
    JSON.stringify = stringify;
    assert.ok(calls < 200, `runtime write stringified ${calls} values for 4000 nodes`);
  } finally { JSON.stringify = stringify; globalThis.chrome = previous; }
});

// A side panel rewrites the graph (new base); the worker has not heard yet and
// records a status change that adds/removes a reorganization field. The runtime
// index it writes must never point at a stale base.
test("runtime write after another page's unseen rewrite keeps base consistent", async () => {
  const previous = globalThis.chrome;
  const data = {}, listeners = new Map();
  const ctx = name => ({ runtime: { id: "t" }, storage: { local: {
    get: async keys => structuredClone(Object.fromEntries((keys == null ? Object.keys(data) : [].concat(keys)).filter(k => k in data).map(k => [k, data[k]]))),
    set: async v => { const ch = {}; for (const [k, x] of Object.entries(structuredClone(v))) { ch[k] = { newValue: x }; data[k] = x; }
      for (const [n, fns] of listeners) for (const f of fns) setTimeout(() => f(structuredClone(ch), "local"), n === name ? 0 : 200); },
    remove: async ks => { for (const k of [].concat(ks)) delete data[k]; } },
    onChanged: { addListener: f => { if (!listeners.has(name)) listeners.set(name, []); listeners.get(name).push(f); }, removeListener() {} } } });
  try {
    const W = await import("./graph-storage.js?worker=" + Math.random());
    const P = await import("./graph-storage.js?panel=" + Math.random());
    assert.equal(typeof W.writeGraphRuntime, "function", "graph-storage.js must export writeGraphRuntime");
    const cw = ctx("worker"), cp = ctx("panel"), g = makeGraph(200);
    globalThis.chrome = cw; await W.writeLocal({ [KEY]: structuredClone(g) });
    globalThis.chrome = cp; await P.readLocal(KEY);
    for (let i = 0; i < 6; i++) {
      g.nodes.n1.user.title = "edit " + i;
      globalThis.chrome = cp; await P.writeLocal({ [KEY]: structuredClone(g) });
      g.semantic.status = i % 2 ? "idle" : "analyzing";
      if (i % 2) delete g.reorganization.currentScope; else g.reorganization.currentScope = "full";
      globalThis.chrome = cw; await W.writeGraphRuntime({ [KEY]: structuredClone(g) });
      const raw = await W.decodeGraphSnapshot(data[KEY]);
      assert.equal(data["ctg:graph-runtime:v1"].base, raw._graphRuntimeBase, "round " + i);
      globalThis.chrome = cw; assert.equal((await W.readLocal(KEY))[KEY].nodes.n1.user.title, "edit " + i);
    }
  } finally { globalThis.chrome = previous; }
});
