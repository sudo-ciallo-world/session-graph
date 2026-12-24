import test from "node:test";
import assert from "node:assert/strict";
import {
  focusedDisplayNodeId,
  focusedTaskPayload,
  graphTaskPayloads,
  installGraphBridge as installLiveGraphBridge,
} from "./focusflow-bridge.js";
import { selectedTaskId, firstPending, nextAction } from "./focusflow-execution.js";
import { emptyGraph } from "./graph-core.js";
import { resolveInboxTask } from "./inbox-task.js";
import { upgradeStorageFixture } from "./test-storage-fixture.mjs";
import { mergeFocusFlowConfig, FOCUSFLOW_RUNTIME_KEY } from "./focusflow-config.js";
// Park watcher requests like the real service; an immediate mock response spins
// the worker's long-poll loop instead of exercising the command under test.
function installGraphBridge(options) {
  upgradeStorageFixture(globalThis.chrome.storage);
  const fetch = globalThis.fetch;
  globalThis.fetch = (url, ...args) =>
    ["/desktop-tasks", "/web/focus/claim"].some(path => String(url).endsWith(path))
      ? new Promise(() => {}) : fetch(url, ...args);
  return installLiveGraphBridge(options);
}

async function untilReward(check) {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.fail("Reward did not settle");
}

function fixture() {
  const graph = emptyGraph();
  graph.nodes = {
    task: { id: "task", type: "Task", parentId: null, auto: { title: "办理手续", status: "resolved" }, user: {} },
    conclusion: { id: "conclusion", type: "Conclusion", auto: { title: "官方依据", parentId: "task" }, user: {} },
  };
  graph.tabToConversation = { 1: "conversation-open" };
  graph.bindings = { "conversation-open": { taskId: "task" } };
  graph.now.activeTaskId = "task";
  return graph;
}

test("sidebar next action follows the active step and skips completed steps", () => {
  const task = { id: "t", plan: { materials: [{ actions: [
    { id: "done", completed: true }, { id: "first", action: "First" },
    { id: "active", action: "Active" },
  ] }] } };
  assert.equal(nextAction(task, { task_id: "t", step_id: "active" }).action, "Active");
  assert.equal(nextAction(task, { task_id: "other", step_id: "active" }).action, "First");
  assert.equal(nextAction(task, { task_id: "t", step_id: "done" }).action, "First");
  assert.equal(nextAction({ plan: { materials: [] } }), undefined);
});

test("AUTO resolution is not explicit task completion", () => {
  const tasks = graphTaskPayloads(fixture());
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].completed, false);
  assert.equal(tasks[0].nodes.some(n => n.type === "Conclusion"), true);
  assert.equal("captured_at" in tasks[0], false);
  assert.equal(tasks[0].open_projection_version, 2);
  assert.equal(tasks[0].projection_kind, "open_conversation_root");
  assert.equal(tasks[0].goal_channel, "");
});

test("goal channel from the priority review rides along to FocusFlow", () => {
  const graph = fixture();
  graph.priority = { orderedTaskIds: ["task"], excludedTaskIds: [],
    items: { task: { id: "task", goalChannel: "thesis" } } };
  assert.equal(graphTaskPayloads(graph)[0].goal_channel, "thesis");
  graph.priority.items.task.goalChannel = "none";
  assert.equal(graphTaskPayloads(graph)[0].goal_channel, "none");
});
test("Inbox automatically enters the timeline without any open conversation", () => {
  const graph = fixture();
  const result = resolveInboxTask(graph, { id: "inbox-auto", text: "TEST ONLY 自动排期" });
  const payload = graphTaskPayloads(result.graph).find(item => item.node_id === result.nodeId);
  assert.equal(payload.timeline_selected, true);
  assert.equal(result.graph.nodes[result.nodeId].user.focusflowTimeline, undefined);
  result.graph.nodes[result.nodeId].user.waiting = true;
  assert.equal(graphTaskPayloads(result.graph).some(item => item.node_id === result.nodeId), false);
});
test("a manually focused task without sources also automatically enters the timeline", () => {
  const graph = emptyGraph();
  graph.nodes.manual = { id: "manual", type: "Task", auto: { title: "TEST ONLY 手动聚焦", parentId: null }, user: {} };
  graph.view.userFocusNodeId = "manual";
  const payload = graphTaskPayloads(graph).find(item => item.node_id === "manual");
  assert.equal(payload.timeline_selected, true);
  assert.equal(focusedTaskPayload(graph).node_id, "manual");
});
test("explicit Inbox timeline selection survives closed tabs and preserves structure", () => {
  const graph = fixture();
  const result = resolveInboxTask(graph, { id: "inbox-test", text: "TEST ONLY Inbox 排期" });
  const task = result.graph.nodes[result.nodeId];
  task.user.focusflowTimeline = true;
  const parent = task.user.parentId;
  const order = task.user.order;
  const second = resolveInboxTask(result.graph, { id: "inbox-test", text: "TEST ONLY Inbox 排期" });
  assert.equal(second.nodeId, result.nodeId);
  const payloads = graphTaskPayloads(result.graph);
  const payload = payloads.find(item => item.node_id === result.nodeId);
  assert.equal(payload.timeline_selected, true);
  assert.equal(payload.projection_kind, "timeline_selected");
  assert.equal(payload.waiting, false);
  assert.equal(task.user.parentId, parent);
  assert.equal(task.user.order, order);
  task.user.waiting = true;
  assert.equal(graphTaskPayloads(result.graph).find(item => item.node_id === result.nodeId).waiting, true);
  task.user.focusflowTimeline = false;
  assert.equal(graphTaskPayloads(result.graph).some(item => item.node_id === result.nodeId), false);
});
test("open tabs collapse to deduplicated non-waiting root Projects in Graph priority order", () => {
  const graph = emptyGraph();
  graph.nodes = {
    projectA: { id: "projectA", type: "Project", auto: { title: "当前根项目 A", order: 1 }, user: {} },
    projectB: { id: "projectB", type: "Project", auto: { title: "当前根项目 B", order: 0 }, user: {} },
    projectWaiting: { id: "projectWaiting", type: "Project", auto: { title: "等待根项目", order: 2 }, user: {} },
    openA: { id: "openA", type: "Task", auto: { title: "当前分支 A", parentId: "projectA", order: 0 }, user: {} },
    openA2: { id: "openA2", type: "Task", auto: { title: "同根另一分支", parentId: "projectA", order: 1 }, user: {} },
    openB: { id: "openB", type: "Task", auto: { title: "当前分支 B", parentId: "projectB", order: 0 }, user: {} },
    waiting: { id: "waiting", type: "Task", auto: { title: "等待中的分支", parentId: "projectWaiting", order: 0 }, user: { waiting: true } },
    closed: { id: "closed", type: "Task", auto: { title: "已关闭分支", order: 2 }, user: {} },
  };
  graph.tabToConversation = {
    11: "conversation-a",
    12: "conversation-b",
    13: "conversation-a2",
    14: "conversation-waiting",
  };
  graph.bindings = {
    "conversation-a": { taskId: "openA" },
    "conversation-b": { taskId: "openB" },
    "conversation-a2": { taskId: "openA2" },
    "conversation-waiting": { taskId: "waiting" },
    "conversation-closed": { taskId: "closed" },
  };
  graph.priority.orderedTaskIds = ["closed", "openB", "openA", "openA2", "waiting"];
  graph.priority.items = {
    openA: {
      estimatedMinutesP50: 60,
      estimatedMinutesP80: 90,
      estimateModel: "TEST ONLY",
      estimateBasis: "TEST ONLY A",
      estimateConfidence: "medium",
      estimatedAt: "2026-09-21T00:00:00.000Z",
      estimateContextVersion: "estimate-v1-a",
    },
    openB: {
      estimatedMinutesP50: 30,
      estimatedMinutesP80: 60,
      estimateModel: "TEST ONLY",
      estimateBasis: "TEST ONLY B",
      estimateConfidence: "high",
      estimatedAt: "2026-09-21T00:00:00.000Z",
      estimateContextVersion: "estimate-v1-b",
    },
    openA2: {
      estimatedMinutesP50: 15,
      estimatedMinutesP80: 30,
      estimateModel: "TEST ONLY",
      estimateBasis: "TEST ONLY A2",
      estimateConfidence: "medium",
      estimatedAt: "2026-09-21T00:00:00.000Z",
      estimateContextVersion: "estimate-v1-a2",
    },
    waiting: {
      estimatedMinutesP50: 30,
      estimatedMinutesP80: 60,
    },
  };

  const tasks = graphTaskPayloads(graph);
  assert.deepEqual(tasks.map(task => task.node_id), ["projectB", "projectA"]);
  assert.deepEqual(tasks.map(task => task.priority_rank), [0, 1]);
  assert.deepEqual(tasks.map(task => task.open_projection_version), [2, 2]);
  assert.deepEqual(tasks.map(task => task.projection_kind), [
    "open_conversation_root",
    "open_conversation_root",
  ]);
  assert.deepEqual(tasks.map(task => task.estimated_minutes_p50), [30, 75]);
  assert.deepEqual(tasks.map(task => task.estimated_minutes_p80), [60, 120]);
  assert.deepEqual(tasks.map(task => task.estimate_scope), ["aggregate", "aggregate"]);
  assert.equal(tasks.some(task => task.title.includes("等待")), false);
  assert.equal(tasks.some(task => task.title.includes("已关闭")), false);
});
test("selected conclusion resolves to its task and completed steps are skipped", () => {
  assert.equal(selectedTaskId({ graph: fixture(), selectedNodeId: "conclusion" }), "task");
  assert.equal(firstPending({ plan: { materials: [{ actions: [
    { id: "a", completed: true }, { id: "b", completed: false },
  ] }] } }).id, "b");
});
test("manual focus selects a task even without an open conversation", () => {
  const graph = fixture();
  graph.now.activeTaskId = null;
  graph.view = { userFocusNodeId: "task" };
  assert.equal(selectedTaskId({ graph, selectedNodeId: null }), "task");
  const focused = focusedTaskPayload(graph, "2026-09-22T09:00:00.000Z");
  assert.equal(focused.node_id, "task");
  assert.equal(focused.focus_node_id, "task");
  assert.equal(focused.projection_kind, "focused_work");
  assert.equal(focused.focused_at, "2026-09-22T09:00:00.000Z");
});
test("focused conclusion resolves to its owning task without requiring an open tab", () => {
  const graph = fixture();
  graph.tabToConversation = {};
  graph.bindings = {};
  graph.now.activeTaskId = null;
  graph.view = { userFocusNodeId: "conclusion" };
  const focused = focusedTaskPayload(graph);
  assert.equal(focused.node_id, "task");
  assert.equal(focused.focus_node_id, "conclusion");
  assert.equal(focused.title, "办理手续");
});
test("an invalid waiting manual focus yields to the reviewed priority task", () => {
  const graph = fixture();
  graph.nodes.waiting = {
    id: "waiting",
    type: "Task",
    auto: { title: "等待回复" },
    user: { waiting: true },
  };
  graph.nodes.next = {
    id: "next",
    type: "Task",
    auto: { title: "真正要做的任务" },
    user: {},
  };
  graph.view.userFocusNodeId = "waiting";
  graph.priority.orderedTaskIds = ["waiting", "next"];
  graph.tabToConversation = {};
  graph.bindings = {};
  assert.equal(focusedDisplayNodeId(graph), "next");
  assert.equal(focusedTaskPayload(graph).node_id, "next");
});

test("connect checks existing permission without requesting it in the worker", async () => {
  const oldChrome = globalThis.chrome, oldFetch = globalThis.fetch;
  const saved = {};
  let listener, granted = false, created = 0, removed = 0, requests = 0;
  globalThis.chrome = {
    runtime: { id: "a".repeat(32), getURL: p => "chrome-extension://" + "a".repeat(32) + "/" + p,
      onMessage: { addListener: cb => { listener = cb; } } },
    storage: { local: { get: async key => ({ [key]: saved[key] }),
      set: async values => Object.assign(saved, structuredClone(values)) },
      onChanged: { addListener() {} } },
    permissions: {
      contains: async options => {
        assert.deepEqual(options, { origins: ["http://127.0.0.1/*"] });
        return granted;
      },
      request: async () => { requests++; throw new Error("This function must be called during a user gesture"); },
    },
    tabs: {
      create: async () => { created++; return { id: 42 }; },
      get: async () => ({ status: "complete" }),
      remove: async id => { assert.equal(id, 42); removed++; },
      onUpdated: { addListener() {}, removeListener() {} },
    },
    scripting: { executeScript: async () => [{ result: { token: "test-only" } }] },
    alarms: { create() {}, onAlarm: { addListener() {} } },
  };
  globalThis.fetch = async () => ({ ok: true,
    json: async () => ({ tasks: [], execution: {} }) });
  try {
    installGraphBridge({ getGraph: async () => fixture(), patchNode: async () => {} });
    const connect = () => new Promise(resolve => listener({ type: "SG_FF_CONNECT" },
      { id: chrome.runtime.id, url: chrome.runtime.getURL("graph.html") }, resolve));
    const denied = await connect();
    assert.equal(denied.ok, false);
    assert.match(denied.error, /尚未授权/);
    assert.equal(created, 0);
    assert.equal(saved["ctg:focusflow:v1"], undefined);
    granted = true;
    const connected = await connect();
    assert.equal(connected.ok, true);
    assert.equal(connected.connected, true);
    assert.equal(connected.error, "");
    assert.equal(saved["ctg:focusflow:v1"].token, "test-only");
    assert.ok(saved["ctg:focusflow:before-smallsteps"].graph);
    assert.equal(created, 1);
    assert.equal(removed, 1);
    assert.equal(requests, 0);
    const cfg = structuredClone(saved["ctg:focusflow:v1"]);
    const instanceId = cfg.instanceId;
    cfg.pending = [{ nodeId: "task", taskId: "sg:test",
      body: { action: "complete", version: 1, op_id: "preserved" } }];
    await chrome.storage.local.set({ "ctg:focusflow:v1": cfg });
    const healthyFetch = globalThis.fetch;
    globalThis.fetch = async () => ({ ok: false, status: 401, json: async () => ({}) });
    const expired = await new Promise(resolve => listener({ type: "SG_FF_SYNC" },
      { id: chrome.runtime.id, url: chrome.runtime.getURL("graph.html") }, resolve));
    assert.equal(expired.connected, false);
    assert.match(expired.error, /连接已失效/);
    assert.equal(saved["ctg:focusflow:v1"].pending.length, 1);
    assert.equal(saved["ctg:focusflow:v1"].instanceId, instanceId);
    globalThis.fetch = healthyFetch;
    const recovered = await connect();
    assert.equal(recovered.connected, true);
    assert.equal(saved["ctg:focusflow:v1"].instanceId, instanceId);
  } finally {
    globalThis.chrome = oldChrome; globalThis.fetch = oldFetch;
  }
});

test("bridge updates both directions and rejects content-script commands", async () => {
  const graph = fixture();
  const listeners = [];
  const saved = { "ctg:focusflow:v1": {
    instanceId: "g", token: "test-only", statuses: { task: "" }, pending: [],
    state: { tasks: [] },
  } };
  let remote = { id: "sg:test", node_id: "task", title: "办理手续", version: 1, completed: false, plan: {} };
  let syncedContext = "";
  let syncedFocus = null;
  const oldChrome = globalThis.chrome, oldFetch = globalThis.fetch;
  globalThis.chrome = {
    runtime: { id: "a".repeat(32), getURL: p => "chrome-extension://" + "a".repeat(32) + "/" + p,
      onMessage: { addListener: cb => listeners.push(cb) } },
    storage: { local: { get: async key => ({ [key]: saved[key] }), set: async values => Object.assign(saved, structuredClone(values)) },
      onChanged: { addListener() {} } },
    alarms: { create() {}, onAlarm: { addListener() {} } },
  };
  globalThis.fetch = async (url, options) => {
    if (url.endsWith("/state")) {
      assert.equal(options.method, "POST", "state must preserve the extension Origin header");
    }
    const body = options.body ? JSON.parse(options.body) : {};
    if (url.endsWith("/sync") && syncedContext !== JSON.stringify(body)) {
      syncedContext = JSON.stringify(body);
      syncedFocus = body.focus;
      remote = { ...remote, version: remote.version + 1 };
    }
    if (url.endsWith("/action")) {
      if (body.version !== remote.version) return { ok: false, status: 409,
        json: async () => ({ detail: { task: remote, conflict: true } }) };
      remote = { ...remote, completed: body.action === "complete", version: remote.version + 1 };
      return { ok: true, json: async () => ({ task: remote }) };
    }
    return { ok: true, json: async () => ({ tasks: [structuredClone(remote)], execution: {} }) };
  };
  try {
    installGraphBridge({ getGraph: async () => graph,
      patchNode: async ({ nodeId, patch }) => Object.assign(graph.nodes[nodeId].user, patch) });
    const send = message => new Promise(resolve => listeners[0](message,
      { id: "a".repeat(32), url: chrome.runtime.getURL("graph.html") }, resolve));
    await send({ type: "SG_FF_SYNC" });
    assert.equal(syncedFocus.node_id, "task");
    assert.equal(syncedFocus.focus_node_id, "task");
    graph.nodes.task.user.status = "resolved";
    await send({ type: "SG_FF_SYNC" });
    assert.equal(remote.completed, true);
    remote = { ...remote, completed: false, version: remote.version + 1 };
    await send({ type: "SG_FF_SYNC" });
    assert.equal(graph.nodes.task.user.status, "normal");
    const denied = await new Promise(resolve => listeners[0]({ type: "SG_FF_SYNC" },
      { id: "a".repeat(32), url: "https://chatgpt.com/" }, resolve));
    assert.equal(denied.ok, false);
    // A pending operation with a stale version remains explicit, not auto-overwritten.
    const local = structuredClone(saved["ctg:focusflow:v1"]);
    local.pending.push({ nodeId: "task", taskId: remote.id, body: {
      action: "complete", version: 0, op_id: "conflicting",
    } });
    await chrome.storage.local.set({ "ctg:focusflow:v1": local });
    const conflict = await send({ type: "SG_FF_SYNC" });
    assert.equal(conflict.pending[0].conflict, true);
    assert.equal(remote.completed, false);
    // Network loss preserves the outbox; recovery drains it without user data loss.
    await chrome.storage.local.set({ "ctg:focusflow:v1": { ...saved["ctg:focusflow:v1"], pending: [] } });
    const healthyFetch = globalThis.fetch;
    globalThis.fetch = async () => { throw new Error("offline"); };
    const offline = await send({ type: "SG_FF_ACTION", nodeId: "task", payload: { action: "complete" } });
    assert.equal(offline.pending.length, 1);
    assert.equal(remote.completed, false);
    globalThis.fetch = healthyFetch;
    const recovered = await send({ type: "SG_FF_SYNC" });
    assert.equal(recovered.pending.length, 0);
    assert.equal(remote.completed, true);
  } finally {
    globalThis.chrome = oldChrome; globalThis.fetch = oldFetch;
  }
});
test("an empty task slot from the local service never breaks the sync", async () => {
  const graph = fixture();
  const listeners = [];
  const saved = { "ctg:focusflow:v1": {
    instanceId: "g", token: "test-only", statuses: {}, pending: [],
    // The stored snapshot already carries an empty slot from an earlier sync.
    state: { tasks: [null, { id: "sg:stale", node_id: "sg-stale", title: "旧任务", hidden: true }] },
  } };
  // The local service answers with an empty slot for a task whose node is gone.
  const slot = { id: "sg:gone", node_id: "task", title: "办理手续", version: 1, completed: false };
  const oldChrome = globalThis.chrome, oldFetch = globalThis.fetch;
  globalThis.chrome = {
    runtime: { id: "a".repeat(32), getURL: p => "chrome-extension://" + "a".repeat(32) + "/" + p,
      onMessage: { addListener: cb => listeners.push(cb) } },
    storage: { local: { get: async key => ({ [key]: saved[key] }),
      set: async values => Object.assign(saved, structuredClone(values)) },
      onChanged: { addListener() {} } },
    alarms: { create() {}, onAlarm: { addListener() {} } },
  };
  let stateReads = 0;
  globalThis.fetch = async (url, options) => {
    const body = options.body ? JSON.parse(options.body) : {};
    if (url.endsWith("/rewards/bank")) return { ok: true, json: async () => ({ ledger: { available: [] } }) };
    if (url.endsWith("/sync")) return { ok: true, json: async () => ({ tasks: [] }) };
    if (url.endsWith("/action")) return { ok: true, json: async () => ({ task: slot }) };
    if (url.endsWith("/state")) stateReads += 1;
    assert.equal(body.tasks, undefined);
    return { ok: true, json: async () => ({ tasks: [null, structuredClone(slot)], execution: {} }) };
  };
  try {
    installGraphBridge({ getGraph: async () => graph,
      patchNode: async ({ nodeId, patch }) => Object.assign(graph.nodes[nodeId].user, patch) });
    const send = message => new Promise(resolve => listeners[0](message,
      { id: "a".repeat(32), url: chrome.runtime.getURL("graph.html") }, resolve));
    const result = await send({ type: "SG_FF_SYNC" });
    assert.equal(result.error, "", "an empty slot must not surface as a sync error");
    assert.equal(stateReads, 2, "both state reads still happen");
    const cfg = mergeFocusFlowConfig(saved["ctg:focusflow:v1"], saved[FOCUSFLOW_RUNTIME_KEY]);
    assert.equal(cfg.state.tasks.length, 1, "the panel's task list keeps only real tasks");
    assert.equal(cfg.state.tasks[0].id, "sg:gone");
    assert.equal(cfg.state.tasks.some(t => t === null), false, "the stored snapshot is cleaned too");
    assert.equal(cfg.lastSync > 0, true);
  } finally {
    globalThis.chrome = oldChrome; globalThis.fetch = oldFetch;
  }
});

test("a browser profile with FocusFlow sync disabled never reaches the backend", async () => {
  const oldChrome = globalThis.chrome, oldFetch = globalThis.fetch;
  const listeners = [];
  const saved = { "ctg:focusflow:v1": {
    instanceId: "debug-profile",
    token: "test-only",
    focusflowSyncDisabled: true,
    statuses: {},
    pending: [],
    state: { tasks: [] },
  } };
  let fetches = 0;
  globalThis.chrome = {
    runtime: {
      id: "a".repeat(32),
      getURL: path => `chrome-extension://${"a".repeat(32)}/${path}`,
      onMessage: { addListener: callback => listeners.push(callback) },
    },
    storage: {
      local: {
        get: async key => ({ [key]: saved[key] }),
        set: async values => Object.assign(saved, structuredClone(values)),
      },
      onChanged: { addListener() {} },
    },
    alarms: { create() {}, onAlarm: { addListener() {} } },
  };
  globalThis.fetch = async () => {
    fetches += 1;
    throw new Error("disabled profile must not fetch");
  };
  try {
    installGraphBridge({ getGraph: async () => fixture(), patchNode: async () => {} });
    const result = await new Promise(resolve => listeners[0](
      { type: "SG_FF_SYNC" },
      { id: chrome.runtime.id, url: chrome.runtime.getURL("graph.html") },
      resolve
    ));
    assert.equal(result.ok, true);
    assert.equal(result.disabled, true);
    assert.equal(result.connected, true);
    assert.equal(fetches, 0);
    const reward = await new Promise(resolve => listeners[0](
      {
        type: "SG_FF_REWARD",
        nodeId: "task",
        payload: { reward_type: "game_one_match" },
      },
      { id: chrome.runtime.id, url: chrome.runtime.getURL("graph.html") },
      resolve
    ));
    assert.equal(reward.ok, false);
    assert.match(reward.error, /已关闭 FocusFlow 同步/);
    assert.equal(fetches, 0);
  } finally {
    globalThis.chrome = oldChrome;
    globalThis.fetch = oldFetch;
  }
});

test("reward command completes the task before starting exactly one chosen reward", async () => {
  const graph = fixture();
  graph.nodes.task.user.waiting = true;
  const listeners = [];
  const saved = { "ctg:focusflow:v1": {
    instanceId: "g", token: "test-only", statuses: { task: "" }, pending: [],
    contextDigest: "already-synced",
    state: { tasks: [{
      id: "sg:test", node_id: "task", title: "办理手续",
      version: 4, completed: false, plan: {},
    }] },
  }, "ctg:saved-rewards:v1": [
    { nodeId: "task", title: "办理手续", savedAt: 1 },
    { nodeId: "simple-2", title: "TEST ONLY second", savedAt: 2 },
    { nodeId: "simple-3", title: "TEST ONLY third", savedAt: 3 },
  ] };
  let remote = structuredClone(saved["ctg:focusflow:v1"].state.tasks[0]);
  const calls = [];
  const patches = [];
  let ledgerAvailable; // the server spends the ledger on /reward
  const oldChrome = globalThis.chrome, oldFetch = globalThis.fetch;
  globalThis.chrome = {
    runtime: { id: "a".repeat(32), getURL: p => "chrome-extension://" + "a".repeat(32) + "/" + p,
      onMessage: { addListener: cb => listeners.push(cb) } },
    storage: { local: {
      get: async key => Object.fromEntries((Array.isArray(key) ? key : [key]).map(k => [k, saved[k]])),
      set: async values => Object.assign(saved, structuredClone(values)),
    }, onChanged: { addListener() {} } },
    alarms: { create() {}, onAlarm: { addListener() {} } },
  };
  globalThis.fetch = async (url, options) => {
    const body = options.body ? JSON.parse(options.body) : {};
    if (url.endsWith("/rewards/bank")) return { ok: true, json: async () => ({
      ledger: { available: structuredClone(ledgerAvailable ?? saved["ctg:saved-rewards:v1"]) },
    }) };
    if (url.endsWith("/state")) {
      calls.push("state");
      return { ok: true, json: async () => ({ tasks: [structuredClone(remote)], execution: {} }) };
    }
    if (url.endsWith("/sync")) {
      calls.push("sync");
      return { ok: true, json: async () => ({ tasks: [structuredClone(remote)] }) };
    }
    if (url.endsWith("/action")) {
      calls.push("complete");
      assert.equal(body.action, "complete");
      assert.equal(body.version, 4);
      remote = { ...remote, completed: true, version: 5 };
      return { ok: true, json: async () => ({ task: structuredClone(remote) }) };
    }
    if (url.endsWith("/reward")) {
      calls.push("reward");
      ledgerAvailable = [];
      assert.equal(remote.completed, true, "reward must run only after durable completion");
      assert.equal(body.reward_type, "elliptical_game_30m");
      return { ok: true, json: async () => ({
        ok: true, duplicate: false,
        reward: { reward_type: body.reward_type, status: "started" },
      }) };
    }
    throw new Error(`unexpected URL: ${url}`);
  };
  try {
    installGraphBridge({
      getGraph: async () => graph,
      patchNode: async patch => {
        patches.push(structuredClone(patch));
        Object.assign(graph.nodes[patch.nodeId].user, patch.patch);
      },
    });
    const send = message => new Promise(resolve => listeners[0](
      message,
      { id: chrome.runtime.id, url: chrome.runtime.getURL("sidepanel.html") },
      resolve
    ));
    const result = await send({
      type: "SG_FF_REWARD",
      nodeId: "task",
      payload: { reward_type: "elliptical_game_30m", complexity: "simple" },
    });
    assert.equal(result.ok, true);
    assert.equal(result.queued, true);
    await untilReward(() => saved["ctg:reward-records:v1"]?.task?.consumedAt);
    // The sync woken by the resolved task must not re-send the completion
    // (with the stale version the real server answers 409: a stuck conflict).
    await untilReward(() => calls.lastIndexOf("sync") > calls.indexOf("reward") &&
      calls.lastIndexOf("state") > calls.lastIndexOf("sync"));
    assert.deepEqual(patches, [{
      nodeId: "task",
      patch: { status: "resolved", waiting: false },
    }]);
    assert.equal(calls.filter(call => call === "complete").length, 1);
    assert.equal(calls.filter(call => call === "reward").length, 1);
    assert.ok(calls.indexOf("complete") < calls.indexOf("reward"));
    // The sync woken afterwards by the resolved task is normal; the launch itself must not rebuild.
    assert.equal(calls.slice(0, calls.indexOf("reward")).includes("sync"), false,
      "existing reward must not rebuild or sync the graph");
    assert.equal(saved["ctg:saved-rewards:v1"].length, 0, "three simple tasks consumed by one launch");
    // Launches are queued; duplicate protection lives in the server's /reward,
    // and a second launch never re-completes the already completed task.
    const duplicate = await send({ type: "SG_FF_REWARD", nodeId: "task",
      payload: { reward_type: "elliptical_game_30m", complexity: "simple" } });
    assert.equal(duplicate.queued, true);
    await untilReward(() => calls.filter(call => call === "reward").length === 2);
    assert.equal(calls.filter(call => call === "complete").length, 1);
    const blocked = await send({ type: "SG_FF_REWARD", nodeId: "task",
      payload: { reward_type: "game_one_match" } });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.error, "不支持的奖励");
  } finally {
    globalThis.chrome = oldChrome; globalThis.fetch = oldFetch;
  }
});

test("offline acknowledgement retains credit to prevent double spend against automatic settlement", async () => {
  const originalChrome = globalThis.chrome, originalFetch = globalThis.fetch;
  const listeners = [];
  const saved = {
    "ctg:focusflow:v1": { focusflowSyncDisabled: true, token: "" },
    "ctg:saved-rewards:v1": [
      { nodeId: "claimed", title: "TEST ONLY claimed", savedAt: 1 },
      { nodeId: "other", title: "TEST ONLY other", savedAt: 2 },
    ],
  };
  let fetches = 0;
  globalThis.chrome = {
    runtime: { id: "a".repeat(32), getURL: path => `chrome-extension://${"a".repeat(32)}/${path}`,
      onMessage: { addListener: listener => listeners.push(listener) } },
    storage: { local: {
      get: async key => ({ [key]: saved[key] }),
      set: async values => Object.assign(saved, structuredClone(values)),
    }, onChanged: { addListener() {} } },
    alarms: { create() {}, onAlarm: { addListener() {} } },
  };
  globalThis.fetch = async () => { fetches++; throw new Error("no external reward call allowed"); };
  try {
    installGraphBridge({
      getGraph: async () => emptyGraph(),
      patchNode: async () => { throw new Error("acknowledgement must not change the task"); },
    });
    const send = message => new Promise(resolve => listeners[0](message, {
      id: chrome.runtime.id, url: chrome.runtime.getURL("sidepanel.html"),
    }, resolve));
    const result = await send({ type: "SG_FF_REWARD_ACK", nodeId: "claimed" });
    assert.equal(result.ok, false);
    assert.match(result.error, /连接执行后台/);
    assert.equal(saved["ctg:saved-rewards:v1"].length, 2);
    assert.equal(fetches, 0, "offline failure must not launch games or discard durable credit");
  } finally {
    globalThis.chrome = originalChrome;
    globalThis.fetch = originalFetch;
  }
});

test("a new waiting task is registered reward-only and never enters the open-task projection", async () => {
  const graph = emptyGraph();
  graph.nodes = {
    waiting: {
      id: "waiting",
      type: "Task",
      parentId: null,
      auto: { title: "等待反馈后再处理" },
      user: { waiting: true },
    },
  };
  const listeners = [];
  const saved = { "ctg:focusflow:v1": {
    instanceId: "g", token: "test-only", statuses: {}, pending: [],
    state: { tasks: [] },
  }, "ctg:saved-rewards:v1": [{ nodeId: "waiting", title: "TEST ONLY waiting", savedAt: 1 }] };
  let remote = null;
  const calls = [];
  let ledgerAvailable; // the server spends the ledger on /reward
  const oldChrome = globalThis.chrome, oldFetch = globalThis.fetch;
  globalThis.chrome = {
    runtime: { id: "a".repeat(32), getURL: p => "chrome-extension://" + "a".repeat(32) + "/" + p,
      onMessage: { addListener: cb => listeners.push(cb) } },
    storage: { local: {
      get: async key => Object.fromEntries((Array.isArray(key) ? key : [key]).map(k => [k, saved[k]])),
      set: async values => Object.assign(saved, structuredClone(values)),
    }, onChanged: { addListener() {} } },
    alarms: { create() {}, onAlarm: { addListener() {} } },
  };
  globalThis.fetch = async (url, options) => {
    const body = options.body ? JSON.parse(options.body) : {};
    if (url.endsWith("/rewards/bank")) return { ok: true, json: async () => ({
      ledger: { available: structuredClone(ledgerAvailable ?? saved["ctg:saved-rewards:v1"]) },
    }) };
    if (url.endsWith("/state")) {
      calls.push("state");
      return {
        ok: true,
        json: async () => ({ tasks: remote ? [structuredClone(remote)] : [], execution: {} }),
      };
    }
    if (url.endsWith("/sync")) {
      calls.push("sync");
      const payload = body.tasks?.find(item => item.node_id === "waiting");
      if (payload) {
        assert.equal(payload.projection_kind, "reward_only");
        assert.equal(payload.open_projection_version, 0);
        assert.equal(payload.waiting, true);
        remote = {
          ...payload,
          id: "sg:waiting",
          version: 1,
          completed: false,
          plan: {},
        };
        return { ok: true, json: async () => ({ tasks: [structuredClone(remote)] }) };
      }
      return { ok: true, json: async () => ({ tasks: [] }) };
    }
    if (url.endsWith("/action")) {
      calls.push("complete");
      assert.equal(body.action, "complete");
      assert.equal(body.version, 1);
      remote = { ...remote, completed: true, version: 2 };
      return { ok: true, json: async () => ({ task: structuredClone(remote) }) };
    }
    if (url.endsWith("/reward")) {
      calls.push("reward");
      ledgerAvailable = [];
      assert.equal(remote.completed, true);
      return { ok: true, json: async () => ({
        ok: true,
        duplicate: false,
        reward: { reward_type: body.reward_type, status: "started" },
      }) };
    }
    throw new Error(`unexpected URL: ${url}`);
  };
  try {
    installGraphBridge({
      getGraph: async () => graph,
      patchNode: async ({ nodeId, patch }) => Object.assign(graph.nodes[nodeId].user, patch),
    });
    const result = await new Promise(resolve => listeners[0](
      {
        type: "SG_FF_REWARD",
        nodeId: "waiting",
        payload: { reward_type: "elliptical_game_30m", complexity: "complex" },
      },
      { id: chrome.runtime.id, url: chrome.runtime.getURL("sidepanel.html") },
      resolve
    ));
    assert.equal(result.ok, true);
    assert.equal(result.queued, true);
    await untilReward(() => saved["ctg:reward-records:v1"]?.waiting?.consumedAt);
    assert.equal(graph.nodes.waiting.user.status, "resolved");
    assert.equal(graph.nodes.waiting.user.waiting, false);
    assert.equal(remote.projection_kind, "reward_only");
    assert.ok(calls.indexOf("sync") < calls.indexOf("complete"));
    assert.ok(calls.indexOf("complete") < calls.indexOf("reward"));
  } finally {
    globalThis.chrome = oldChrome;
    globalThis.fetch = oldFetch;
  }
});
