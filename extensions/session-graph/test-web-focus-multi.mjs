import assert from "node:assert/strict";
import { nodeWebFocus, webFocusByNode } from "./web-focus.js";
import { installSidebarQueueBridge, sidebarSnapshot } from "./sidebar-queue-bridge.js";

// Multi-chat task: jump instead of refusing, with every chat as a choice.
const node = (id, refs, extra = {}) => ({ id, type: "Task", user: {}, source: extra.source || {},
  auto: { messageRefs: refs.map(conversationId => ({ conversationId, messageId: "m" })) } });
const graph = { nodes: { task: node("task", ["TEST_ONLY_gpt", "claude:TEST_ONLY_claude"]), other: node("other", ["TEST_ONLY_gpt"]) },
  bindings: {}, tabToConversation: {} };
const sources = { TEST_ONLY_gpt: { url: "https://chatgpt.com/c/TEST_ONLY_gpt", title: "TEST 选题" },
  "claude:TEST_ONLY_claude": { url: "https://claude.ai/chat/TEST_ONLY_claude" } };
let focus = nodeWebFocus(graph, "task", sources);
assert.equal(focus.enabled, true);
assert.equal(focus.choices.length, 2);
assert.equal(focus.target.conversationId, "claude:TEST_ONLY_claude", "newest referenced chat wins when none is open");
assert.deepEqual(focus.choices.map(c => c.label), ["Claude 对话", "GPT · TEST 选题"]);
graph.tabToConversation = { 7: "TEST_ONLY_gpt" };
assert.equal(nodeWebFocus(graph, "task", sources).target.conversationId, "TEST_ONLY_gpt", "an open tab wins");
graph.tabToConversation = {};
graph.nodes.task.source = { conversationId: "TEST_ONLY_gpt" };
assert.equal(nodeWebFocus(graph, "task", sources).target.conversationId, "TEST_ONLY_gpt", "own source beats recency");
delete sources["claude:TEST_ONLY_claude"].url;
focus = nodeWebFocus(graph, "task", sources);
assert.equal(focus.enabled, true);
assert.equal(focus.choices, undefined, "a chat without an address does not block the usable one");
assert.deepEqual(Object.keys(webFocusByNode(graph, sources, ["other", "missing"])), ["other"]);
assert.deepEqual(Object.keys(sidebarSnapshot(graph, Date.now(), sources, { webNodeIds: ["task"] }).webFocusByNode), ["task"]);
console.log("PASS multi-chat jump picks open > own > newest, keeps choices, ignores address-less chats, trims node index");

// A stuck Graph read or ACK must not freeze the mirror forever.
setInterval(() => {}, 1000); // the bridge unrefs its timers; keep the test alive
globalThis.chrome = { storage: { local: { get: async () => ({}) }, onChanged: { addListener() {} } },
  alarms: { onAlarm: { addListener() {} }, create() {} }, runtime: { getManifest: () => ({ version: "TEST" }) } };
let stuck = true, pushed = [], requests = [];
const bridge = installSidebarQueueBridge({
  load: async () => ({ token: "TEST ONLY", state: { sidebar_queue_supported: true, tasks: [{ node_id: "task" }] } }),
  getGraph: async () => stuck ? new Promise(() => {}) : graph,
  acknowledgeReply: async () => new Promise(() => {}),
  timeouts: { ack: 20, graph: 30, total: 200 },
  request: async (_cfg, path, body) => {
    if (path === "/sidebar-queue") return { requests };
    if (path === "/sidebar-queue/sync") pushed.push(body);
    if (path === "/web/focus/claim") return { requests: [] };
    return {};
  },
});
await bridge.sync().catch(() => {});
await assert.rejects(bridge.sync(), /读取图谱超时/);
assert.match(bridge.syncStatus.lastError, /读取图谱超时/);
stuck = false; pushed = [];
requests = [{ request_id: "TEST_ONLY_ack", id: "sidebar:x", revision: "r" }];
// Rounds already queued while the read was stuck may still time out.
for (let i = 0; i < 6 && !pushed.length; i++) await bridge.sync().catch(() => {});
assert.equal(pushed.length, 1, "the mirror recovers on the next round");
assert.deepEqual(pushed[0].resolutions, [], "a busy ACK stays pending instead of failing");
assert.deepEqual(Object.keys(pushed[0].snapshot.webFocusByNode), ["task"], "only FocusFlow task nodes are sent");
assert.equal(typeof pushed[0].snapshot.webNavigation.sync.durationMs, "number");
assert.equal(bridge.syncStatus.lastError, "");
console.log("PASS stuck graph/ACK times out, mirror recovers, busy ACK retried later, sync status reported");
process.exit(0);
