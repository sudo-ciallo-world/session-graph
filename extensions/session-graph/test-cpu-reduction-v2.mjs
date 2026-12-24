import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { agentFocusByNode } from "./agent-focus.js";
import { emptyGraph } from "./graph-core.js";
import { installSidebarQueueBridge } from "./sidebar-queue-bridge.js";
import { createGraphMemory } from "./graph-memory.js";
import { createVisibleRefresh } from "./visible-refresh.js";
import { shareGraphTree } from "./graph-render-cache.js";

const source = await readFile(new URL("./background.js", import.meta.url), "utf8");
test("one edited node retains every unchanged node and edge identity", () => {
  const before = emptyGraph();
  before.nodes = { a: { id: "a", user: { title: "old", order: 7 } },
    b: { id: "b", user: { parentId: "a", order: 3, lockedFields: { parentId: true } } } };
  before.edges = { edge: { from: "a", to: "b" } };
  const incoming = structuredClone(before);
  incoming.nodes.a.user.title = "new";
  const result = shareGraphTree(before, incoming);
  assert.notEqual(result.graph.nodes.a, before.nodes.a);
  assert.equal(result.graph.nodes.b, before.nodes.b);
  assert.equal(result.graph.edges, before.edges);
  assert.equal(before.nodes.a.user.title, "old");
  const deleted = structuredClone(result.graph); delete deleted.nodes.b;
  assert.equal(shareGraphTree(result.graph, deleted).graph.nodes.b, undefined);
});
test("active projection is reused until a commit and copies remain isolated", async () => {
  let projections = 0;
  const memory = createGraphMemory(async () => emptyGraph(), {
    projectActive: graph => { projections++; return graph; },
  });
  const first = await memory.active();
  first.nodes.TEST_ONLY = {};
  assert.equal((await memory.active()).nodes.TEST_ONLY, undefined);
  assert.equal(projections, 1);
  memory.commitSessions({ TEST_ONLY: { state: "done" } });
  assert.equal((await memory.active()).agentSessions.TEST_ONLY.state, "done");
  assert.equal(projections, 2);
  memory.acceptChanges({ "ctg:graph:v2": { newValue: {} } }, "local");
  await memory.active();
  assert.equal(projections, 3);
});

test("hidden refresh bursts resume once and stop after dispose", () => {
  let listener, calls = 0;
  const doc = { hidden: true, addEventListener(_name, fn) { listener = fn; },
    removeEventListener() { listener = null; } };
  const gate = createVisibleRefresh(() => { calls++; }, doc);
  for (let i = 0; i < 50; i++) gate.request();
  assert.equal(calls, 0);
  doc.hidden = false; listener();
  assert.equal(calls, 1);
  listener(); assert.equal(calls, 1);
  gate.request(); assert.equal(calls, 2);
  gate.dispose(); assert.equal(listener, null);
});

test("priority bursts mark pending once and cannot push the fixed batch deadline", async () => {
  let queued = 0, stored = 0, timers = [], runs = 0;
  const graph = emptyGraph();
  const context = vm.createContext({
    priorityTimer: null, priorityRunning: false, reorganizationTimer: null, reorganizationRunning: false,
    enqueueWrite: async fn => { queued++; return fn(); }, reloadGraph: async () => graph,
    writeLocal: async () => { stored++; }, GRAPH_KEY: "TEST_ONLY", graphInitPromise: null,
    setTimeout: (fn, delay) => { timers.push({ fn, delay }); return timers.length; },
    clearTimeout: () => { throw Error("batch deadline must not be reset"); }, console,
    runPriorityReview: async () => { runs++; }, runReorganization: async () => {},
  });
  vm.runInContext(source.slice(source.indexOf("let priorityRerunRequested ="),
    source.indexOf("async function runPriorityReview(")), context);
  for (let i = 0; i < 50; i++) context.schedulePriorityReview(80);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(queued, 1);
  assert.equal(stored, 1);
  assert.equal(timers.length, 1);
  assert.equal(timers[0].delay, 1500);
  timers[0].fn(); assert.equal(runs, 1);
});
test("unchanged semantic evidence does not enter the graph write queue", async () => {
  let reads = 0, queued = 0;
  const context = vm.createContext({
    semanticRunning: new Set(), loadEvidence: async () => ({ semantic: { contentVersion: 1 } }),
    pendingMessages: () => [], initializeAgentContent: () => false,
    enqueueWrite: async fn => { queued++; return fn(); },
    reloadGraph: async () => { reads++; return emptyGraph(); },
    isAgentConversation: () => false, setSemanticFailure: error => { throw error; },
  });
  vm.runInContext(source.slice(source.indexOf("async function parseSemanticConversation("),
    source.indexOf("function runInboxSemantic(")), context);
  await context.parseSemanticConversation("TEST_ONLY");
  assert.equal(reads, 0);
  assert.equal(queued, 0);
});

test("agent focus indexes bindings once, not once per node", () => {
  const graph = emptyGraph();
  let scans = 0;
  graph.bindings = new Proxy({ c: { taskId: "n0" } }, {
    ownKeys(target) { scans++; return Reflect.ownKeys(target); },
  });
  graph.agentSessions = { c: { open: true, sessionId: "TEST_ONLY" } };
  for (let i = 0; i < 100; i++) graph.nodes["n" + i] = { id: "n" + i };
  assert.equal(agentFocusByNode(graph).n0.target.sessionId, "TEST_ONLY");
  assert.equal(scans, 1);
});

test("heartbeat reuses snapshot; ACK, graph changes and expiry rebuild it", async () => {
  const previous = globalThis.chrome, clock = Date.now;
  let now = 100000, changed, reads = 0, uploads = 0, pending = [];
  Date.now = () => now;
  const graph = emptyGraph();
  graph.agentSessions = { c: { id: "c", state: "working", observedAt: now, open: true } };
  globalThis.chrome = {
    storage: { local: { get: async () => ({}) }, onChanged: { addListener(fn) { changed = fn; } } },
    alarms: { onAlarm: { addListener() {} }, create() {} },
  };
  try {
    const bridge = installSidebarQueueBridge({
      load: async () => ({ token: "TEST_ONLY", state: { sidebar_queue_supported: true } }),
      getGraph: async () => { reads++; return structuredClone(graph); },
      acknowledgeReply: async () => {},
      request: async (_cfg, path) => {
        if (path === "/web/focus/claim") return new Promise(() => {});
        if (path === "/sidebar-queue") return { connected: true, requests: pending };
        uploads++; pending = []; return {};
      },
    });
    await bridge.sync();
    const base = reads, initialUploads = uploads;
    now += 21000; await bridge.sync();
    assert.equal(uploads, initialUploads + 1);
    assert.equal(reads, base, "unchanged heartbeat must not clone/rebuild the graph");
    pending = [{ request_id: "TEST_ONLY_ACK" }];
    await bridge.sync();
    assert.equal(reads, base + 1);
    changed({ "ctg:graph:v2": { newValue: {} } }, "local");
    await bridge.sync();
    assert.equal(reads, base + 2);
    now = 190001;
    await bridge.sync();
    assert.equal(reads, base + 3, "expired agent must disappear without a storage event");
  } finally { globalThis.chrome = previous; Date.now = clock; }
});
