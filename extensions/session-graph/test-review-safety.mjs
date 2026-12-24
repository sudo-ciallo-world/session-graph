import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { emptyGraph } from "./graph-core.js";
import { applyReorganization } from "./priority-core.js";
import { semanticAdapter, analyzeEndpointForTest } from "./semantic-adapter.js";
import {
  boundReorganizationInput, REORGANIZATION_LIMITS, reorganizationVersion,
  assertFreshReorganization, reorganizationAutoVersions, changedAutoNodeIds, recordReorganizationFailure, reorganizationRetryDelay,
  recordCompletedAssistantReplies, scheduleReplyThreshold, refreshReorganizationBudget,
} from "./reorganization-safety.js";

function node(id) {
  return { id, type: "Task", source: {}, auto: {
    title: `TEST ONLY ${id}`, summary: "", parentId: null, status: "normal",
    messageRefs: [],
  }, user: { lockedFields: {}, messageRefs: [] } };
}

test("reorganization rejects references outside the supplied snapshot atomically", () => {
  const graph = emptyGraph();
  graph.nodes.open = node("open"); graph.nodes.closed = node("closed");
  const before = structuredClone(graph);
  assert.throws(() => applyReorganization(graph, {
    update_nodes: [{ id: "closed", title: "must not change" }],
  }, { nodeIds: ["open"], edgeIds: [] }), /范围|scope/);
  assert.deepEqual(graph, before);
});

for (const previousModel of ["gpt-6-astra", "gpt-6-sol-high", "gpt-6.1-sol-high", "gpt-6.1-sol"]) {
test(`old migration flags do not suppress Sol 6.2 migration from ${previousModel}`, async () => {
  const stored = {
    "ctg:astra-medium-applied:v1": true,
    "ctg:sol-high-applied:v1": true,
    "ctg:sol-6.1-high-applied:v1": true,
    "ctg:sol-6.1-high-applied:v2": true,
    "ctg:semantic-provider:v1": {
      provider: "api",
      api: { baseUrl: "http://127.0.0.1:49153/v1", model: "TEST ONLY fast" },
      reorganization: { provider: "api", api: {
        baseUrl: "http://127.0.0.1:8080/v1", model: previousModel,
        reasoningMode: "medium", apiKeys: ["TEST ONLY key"],
      } },
    },
  };
  const previousChrome = globalThis.chrome;
  globalThis.chrome = { storage: { local: {
    get: async keys => Object.fromEntries(keys.map(k => [k, stored[k]])),
    set: async value => Object.assign(stored, value),
  } } };
  try {
    const settings = await semanticAdapter.getSettings();
    assert.equal(settings.reorganization.api.model, "gpt-6.2-sol");
    assert.equal(settings.reorganization.api.reasoningMode, "high");
    assert.equal(settings.reorganization.api.baseUrl, "http://127.0.0.1:8080/v1");
    assert.deepEqual(settings.reorganization.api.apiKeys, ["TEST ONLY key"]);
    settings.reorganization.api.model = "TEST ONLY later manual choice";
    await semanticAdapter.saveSettings(settings);
    assert.equal((await semanticAdapter.getSettings()).reorganization.api.model,
      "TEST ONLY later manual choice");
  } finally { globalThis.chrome = previousChrome; }
});
}

test("Gemini routing migration reuses the gateway credential and preserves later choices", async () => {
  const stored = {
    "ctg:sol-6.1-high-applied:v1": true,
    "ctg:sol-6.1-high-applied:v2": true,
    "ctg:semantic-provider:v1": {
      provider: "api",
      api: { baseUrl: "http://127.0.0.1:49153/v1", model: "gemini-3.8-flash-high",
        apiKeys: ["TEST ONLY CPA credential"], maxConcurrency: 2 },
      reorganization: { provider: "api", api: { baseUrl: "http://127.0.0.1:8080/v1",
        model: "gpt-6.1-sol-high", apiKeys: ["TEST ONLY gateway credential"] } },
    },
  };
  const previousChrome = globalThis.chrome;
  globalThis.chrome = { storage: { local: {
    get: async keys => Object.fromEntries(keys.map(k => [k, stored[k]])),
    set: async value => Object.assign(stored, value),
  } } };
  try {
    const settings = await semanticAdapter.getSettings();
    assert.equal(settings.api.baseUrl, "http://127.0.0.1:8080/v1");
    assert.equal(settings.api.model, "gemini-3.8-flash-high");
    assert.equal(settings.api.reasoningMode, "high");
    assert.deepEqual(settings.api.apiKeys, ["TEST ONLY gateway credential"]);
    assert.equal(settings.api.maxConcurrency, 2);
    assert.equal(settings.reorganization.api.model, "gpt-6.2-sol");
    settings.api.baseUrl = "http://127.0.0.1:49153/v1";
    settings.api.apiKeys = ["TEST ONLY later choice"];
    await semanticAdapter.saveSettings(settings);
    assert.deepEqual((await semanticAdapter.getSettings()).api.apiKeys, ["TEST ONLY later choice"]);
    assert.equal((await semanticAdapter.getSettings()).api.baseUrl, "http://127.0.0.1:49153/v1");
  } finally { globalThis.chrome = previousChrome; }
});

test("Sol reorganization does not block Gemini at the same API base URL", async () => {
  const previousFetch = globalThis.fetch;
  let finishSlow, fastStarted = false;
  const response = () => ({ ok: true, json: async () => ({
    choices: [{ message: { content: "{}" } }],
  }) });
  globalThis.fetch = async (_url, init) => {
    if (JSON.parse(init.body).model === "TEST ONLY Sol")
      return new Promise(resolve => { finishSlow = () => resolve(response()); });
    fastStarted = true; return response();
  };
  const settings = model => ({ provider: "api", api: {
    baseUrl: "http://127.0.0.1:18082/v1", model, maxConcurrency: 1, requestTimeoutMs: 1000,
  } });
  const slow = analyzeEndpointForTest(settings("TEST ONLY Sol"));
  try {
    while (!finishSlow) await new Promise(resolve => setTimeout(resolve, 1));
    await analyzeEndpointForTest(settings("TEST ONLY Gemini"));
    assert.equal(fastStarted, true);
  } finally { finishSlow?.(); await slow; globalThis.fetch = previousFetch; }
});

test("a slow endpoint does not occupy another endpoint's concurrency slot", async () => {
  const previousFetch = globalThis.fetch;
  let finishSlow, fastStarted = false;
  const response = () => ({ ok: true, json: async () => ({
    choices: [{ message: { content: "{}" } }],
  }) });
  globalThis.fetch = async url => {
    if (url.includes(":18080")) return new Promise(resolve => { finishSlow = () => resolve(response()); });
    fastStarted = true; return response();
  };
  const settings = port => ({ provider: "api", api: {
    baseUrl: `http://127.0.0.1:${port}/v1`, model: "TEST ONLY",
    maxConcurrency: 1, requestTimeoutMs: 200,
  } });
  const slow = analyzeEndpointForTest(settings(18080));
  try {
    while (!finishSlow) await new Promise(resolve => setTimeout(resolve, 1));
    const fast = analyzeEndpointForTest(settings(18081));
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(fastStarted, true);
    finishSlow(); await Promise.all([slow, fast]);
  } finally { finishSlow?.(); await slow; globalThis.fetch = previousFetch; }
});

test("snapshot compression keeps every topology ID within the byte budget", () => {
  const input = {
    graph: { nodes: Array.from({ length: 400 }, (_, i) => ({
      id: `n${i}`, title: "测试".repeat(300), summary: "很长的描述".repeat(10000),
      parent_id: i ? "n0" : "", message_refs: [],
    })), edges: [{ id: "edge", from: "n0", to: "n1", type: "parent_of" }] },
    tasks: [{ id: "n0", summary: "描述".repeat(100000) }],
    previous_priority: { items: { closed: { reason: "不在范围" } } },
  };
  const result = boundReorganizationInput(input);
  assert.ok(new TextEncoder().encode(JSON.stringify(result)).byteLength <= REORGANIZATION_LIMITS.maxBytes);
  assert.deepEqual(result.graph.nodes.map(n => n.id), input.graph.nodes.map(n => n.id));
  assert.deepEqual(result.graph.edges, input.graph.edges);
  assert.equal(result.previous_priority.items.closed, undefined);
  assert.throws(() => boundReorganizationInput(input, { ...REORGANIZATION_LIMITS, maxBytes: 10 }),
    error => error.code === "REORGANIZATION_INPUT_TOO_LARGE" && error.retryable === false);
});

test("stale results reject manual edits, removals and changed preferences, not new pages", () => {
  const graph = emptyGraph(); graph.nodes.open = node("open");
  const scope = { nodeIds: ["open"], edgeIds: [] };
  const snapshot = { ...scope, version: reorganizationVersion(graph, "preference", scope) };
  graph.semantic.status = "analyzing"; graph.reorganization.replyCount++;
  graph.nodes.fresh = node("fresh");
  graph.tabToConversation = { 1: "TEST_ONLY" };
  assert.doesNotThrow(() => assertFreshReorganization(graph, snapshot, "preference"));
  assert.throws(() => assertFreshReorganization(graph, snapshot, "changed"),
    error => error.code === "REORGANIZATION_STALE");
  graph.nodes.open.auto.mergedInto = "fresh";
  assert.throws(() => assertFreshReorganization(graph, snapshot, "preference"));
  delete graph.nodes.open.auto.mergedInto;
  graph.nodes.open.user.parentId = "manual";
  assert.throws(() => assertFreshReorganization(graph, snapshot, "preference"));
});

test("merge cannot implicitly move an out-of-snapshot child", () => {
  const graph = emptyGraph();
  graph.nodes.open = node("open"); graph.nodes.target = node("target");
  graph.nodes.closed = node("closed"); graph.nodes.closed.auto.parentId = "open";
  const before = structuredClone(graph);
  assert.throws(() => applyReorganization(graph, {
    merges: [{ source_id: "open", target_id: "target" }],
  }, { nodeIds: ["open", "target"], edgeIds: [] }), /范围/);
  assert.deepEqual(graph, before);
});

test("split-generated relation IDs cannot overwrite a closed-scope edge", () => {
  const graph = emptyGraph();
  graph.nodes.open = node("open");
  graph.edges.reorg_parent_fresh = {
    id: "reorg_parent_fresh", from: "closed-a", to: "closed-b", type: "parent_of",
  };
  assert.throws(() => applyReorganization(graph, {
    splits: [{ source_id: "open", new_nodes: [
      { id: "fresh", type: "Task", parent_id: "" },
      { id: "fresh2", type: "Task", parent_id: "" },
    ] }],
  }, { nodeIds: ["open"], edgeIds: [] }), /范围/);
  assert.equal(Object.keys(graph.nodes).length, 1);
});

test("pending threshold 15 retries without waiting for reply 30, with a bounded backoff", () => {
  const state = { pendingThreshold: 15, lastCompletedThreshold: 0, lastScheduledThreshold: 15 };
  const first = recordReorganizationFailure(state, 15, Error("offline"), 1000);
  assert.equal(reorganizationRetryDelay(first, 1000), 30000);
  assert.equal(reorganizationRetryDelay(first, 31000), 0);
  const second = recordReorganizationFailure(first, 15, Error("offline"), 31000);
  assert.equal(reorganizationRetryDelay(second, 31000), 60000);
  const third = recordReorganizationFailure(second, 15, Error("offline"), 91000);
  assert.equal(reorganizationRetryDelay(third, 1000000), null);
});

test("15 unique completed replies schedule once across conversations and reloads", () => {
  let graph = emptyGraph();
  const message = id => ({ id, source: { role: "assistant", text: "TEST ONLY complete" }, auto: {} });
  const first = Array.from({ length: 14 }, (_, i) => message(String(i)));
  recordCompletedAssistantReplies(graph, "web", first);
  assert.equal(graph.reorganization.pendingThreshold, 0);
  recordCompletedAssistantReplies(graph, "herdr:agent", [{ ...message("a"), auto: { streaming: true } }]);
  assert.equal(graph.reorganization.replyCount, 14);
  graph = JSON.parse(JSON.stringify(graph));
  recordCompletedAssistantReplies(graph, "herdr:agent", [message("a")]);
  assert.equal(graph.reorganization.pendingThreshold, 15);
  recordCompletedAssistantReplies(graph, "web", first);
  assert.equal(graph.reorganization.replyCount, 15);
  graph.reorganization.lastScheduledThreshold = 30;
  graph.reorganization.lastCompletedThreshold = 30;
  graph.reorganization.replyCount = 47;
  assert.equal(scheduleReplyThreshold(graph.reorganization), true);
  assert.equal(graph.reorganization.pendingThreshold, 45, "migrates an existing 30-reply schedule");
});

test("expanded capacity retries an old size rejection once, not other failures", () => {
  const state = { pendingThreshold: 15, lastCompletedThreshold: 0, retryable: false,
    lastError: "重整快照超过安全上限；本次未发送模型请求。" };
  assert.equal(refreshReorganizationBudget(state), true);
  assert.equal(reorganizationRetryDelay(state), 0);
  state.retryable = false;
  assert.equal(refreshReorganizationBudget(state), false);
  assert.equal(state.retryable, false);
  const other = { retryable: false, lastError: "out of scope" };
  refreshReorganizationBudget(other);
  assert.equal(other.retryable, false);
});

test("a quick organize rewriting a node mid-run keeps the run and marks the newer text", () => {
  const graph = emptyGraph(); graph.nodes.open = node("open");
  const scope = { nodeIds: ["open"], edgeIds: [] };
  const snapshot = { ...scope, version: reorganizationVersion(graph, "", scope),
    autoVersions: reorganizationAutoVersions(graph, scope.nodeIds) };
  Object.assign(graph.nodes.open.auto, { updatedAt: Date.now(), agentState: "working", agentSourceError: "" });
  assert.equal(changedAutoNodeIds(graph, snapshot).size, 0);
  graph.nodes.open.auto.summary = "TEST ONLY new result";
  assert.doesNotThrow(() => assertFreshReorganization(graph, snapshot, ""));
  assert.deepEqual([...changedAutoNodeIds(graph, snapshot)], ["open"]);
});

test("deadline aborts a stalled response body and releases its endpoint slot", async () => {
  const previousFetch = globalThis.fetch;
  let capturedSignal;
  globalThis.fetch = async (_, init) => {
    capturedSignal = init.signal;
    return { ok: true, json: () => new Promise(() => {}) };
  };
  const settings = { provider: "api", api: {
    baseUrl: "http://127.0.0.1:18082/v1", model: "TEST ONLY",
    maxConcurrency: 1, requestTimeoutMs: 50,
  } };
  try {
    await assert.rejects(analyzeEndpointForTest(settings),
      error => error.code === "MODEL_REQUEST_TIMEOUT");
    assert.equal(capturedSignal.aborted, true);
    globalThis.fetch = async () => ({ ok: true, json: async () => ({
      choices: [{ message: { content: "{}" } }],
    }) });
    assert.deepEqual((await analyzeEndpointForTest(settings)).patch, {});
  } finally { globalThis.fetch = previousFetch; }
});

test("UI status renders do not serialize complete node or edge maps", async () => {
  const graphSource = await readFile(new URL("./graph.js", import.meta.url), "utf8");
  const sidebarSource = await readFile(new URL("./sidepanel.js", import.meta.url), "utf8");
  assert.equal(/JSON\.stringify\(\[state\.graph\.nodes/.test(graphSource), false);
  assert.equal(/JSON\.stringify\(treeGraph\)/.test(sidebarSource), false);
});

test("separate queue deadline removes a waiter without starting HTTP", async () => {
  const previousFetch = globalThis.fetch;
  let started = 0, slowSignal, release;
  globalThis.fetch = async (_, init) => {
    started++;
    slowSignal = init.signal;
    return new Promise(resolve => { release = () => resolve({ ok: true, json: async () => ({
      choices: [{ message: { content: "{}" } }],
    }) }); });
  };
  const settings = timeout => ({ provider: "api", api: {
    baseUrl: "http://127.0.0.1:18083/v1", model: "TEST ONLY",
    maxConcurrency: 1, requestTimeoutMs: timeout, queueTimeoutMs: 50,
  } });
  const slow = analyzeEndpointForTest(settings(200));
  // Attach rejection handling immediately while checking the queued request.
  const rejectedSlow = assert.rejects(slow, error => error.code === "MODEL_REQUEST_TIMEOUT");
  try {
    while (!release) await new Promise(resolve => setTimeout(resolve, 1));
    await assert.rejects(analyzeEndpointForTest(settings(50)),
      error => error.code === "MODEL_QUEUE_TIMEOUT" && error.timing.requestMs === 0);
    assert.equal(started, 1, "queued timeout never starts HTTP");
    await rejectedSlow;
    assert.equal(slowSignal.aborted, true);
    release();
    globalThis.fetch = async () => ({ ok: true, json: async () => ({
      choices: [{ message: { content: "{}" } }],
    }) });
    assert.deepEqual((await analyzeEndpointForTest(settings(200))).patch, {});
  } finally { release?.(); await rejectedSlow; globalThis.fetch = previousFetch; }
});
