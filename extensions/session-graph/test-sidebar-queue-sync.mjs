import assert from "node:assert/strict";
import { emptyGraph, createUserNode } from "./graph-core.js";
import { sidebarReplyRows, openReplyConversationIds, dismissReplyCheck } from "./reply-checks.js";
import { sidebarSnapshot, installSidebarQueueBridge } from "./sidebar-queue-bridge.js";

const made = createUserNode(emptyGraph(), { type: "Task", title: "TEST ONLY reply" });
const graph = made.graph;
graph.bindings.web = { taskId: made.nodeId };
graph.tabToConversation = { 1: "web" };
graph.replyChecks = { web: { conversationId: "web", messageId: "a", completedAt: 1, preview: "TEST ONLY", dismissed: false } };
const actual = sidebarSnapshot(graph).rows;
const expected = sidebarReplyRows(graph, openReplyConversationIds(graph));
assert.equal(actual.length, 1);
for (const [index, row] of expected.entries())
  for (const key of Object.keys(row)) assert.deepEqual(actual[index][key], row[key]);
assert.equal(actual[0].badge, "待评估");
assert.equal(actual[0].reviewable, true);
graph.agentSessions = { "herdr:test": { id: "herdr:test", state: "blocked", open: true, observedAt: Date.now(), lastUserId: "u" } };
graph.bindings["herdr:test"] = { taskId: made.nodeId };
const agent = sidebarSnapshot(graph).rows.find(r => r.agentState);
assert.equal(agent.badge, "等你回答");
assert.equal(agent.reviewable, false);
delete graph.agentSessions["herdr:test"];

let graphChanged;
globalThis.chrome = {
  storage: { local: { get: async () => ({}) }, onChanged: { addListener(fn) { graphChanged = fn; } } },
  alarms: { onAlarm: { addListener() {} }, create() {} },
};
let pending = [], uploads = [], fail = false, disabled = true, offline = false;
const acknowledged = [];
const bridge = installSidebarQueueBridge({
  load: async () => ({ token: "TEST ONLY", focusflowSyncDisabled: disabled, state: { sidebar_queue_supported: true } }),
  getGraph: async () => graph,
  request: async (_cfg, path, body) => {
    if (offline) throw Error("TEST ONLY service unreachable");
    if (path === "/web/focus/claim") return { requests: [] };
    if (path === "/sidebar-queue") return { requests: pending };
    uploads.push(body);
    pending = [];
    return {};
  },
  acknowledgeReply: async row => {
    acknowledged.push(row);
    if (fail) throw Error("TEST ONLY ACK failed");
    dismissReplyCheck(graph, row.conversationId);
  },
});
await bridge.sync();
assert.equal(uploads.length, 0, "unpaired/disabled bridge does not write");
disabled = false;
await bridge.sync();
assert.deepEqual({ ...uploads.at(-1).snapshot, webNavigation: undefined },
  { ...sidebarSnapshot(graph), webNavigation: undefined });
pending = [{ ...actual[0], request_id: "test-ack" }];
fail = true;
await bridge.sync();
assert.equal(uploads.at(-1).snapshot.rows.length, 1);
assert.equal(uploads.at(-1).resolutions[0].error, "TEST ONLY ACK failed");
pending = [{ ...actual[0], request_id: "test-retry" }];
fail = false;
await bridge.sync();
assert.equal(uploads.at(-1).snapshot.rows.length, 0);
assert.equal(uploads.at(-1).resolutions[0].error, "");
assert.equal(acknowledged[0].messageId, "a");
graph.replyChecks.web = { ...graph.replyChecks.web, messageId: "next", completedAt: 2, dismissed: false };
await bridge.sync();
pending = [{ ...sidebarSnapshot(graph).rows[0], request_id: "periodic-ack" }];
const started = Date.now();
while (!graph.replyChecks.web.dismissed && Date.now() - started < 5000)
  await new Promise(resolve => setTimeout(resolve, 25));
assert.equal(graph.replyChecks.web.dismissed, true, "overlay ACK reaches shared handler within one 4s bridge tick");
graph.replyChecks.web = { ...graph.replyChecks.web, messageId: "last", completedAt: 3, dismissed: false };
await bridge.sync();
dismissReplyCheck(graph, "web");
graphChanged({ "ctg:graph:v2": { newValue: graph } }, "local");
await new Promise(resolve => setTimeout(resolve, 25));
assert.equal(uploads.at(-1).snapshot.rows.length, 0, "sidebar ACK pushes an empty snapshot without waiting for timer");
{
  const before = uploads.length;
  const live = { "herdr:hb": { id: "herdr:hb", state: "done", observedAt: 1 } };
  graphChanged({ "ctg:agent-sessions:v1": { oldValue: live,
    newValue: { "herdr:hb": { ...live["herdr:hb"], observedAt: 30001 } } } }, "local");
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.equal(uploads.length, before, "heartbeat-only agent session rewrites wait for the regular round");
  graphChanged({ "ctg:agent-sessions:v1": { oldValue: live,
    newValue: { "herdr:hb": { ...live["herdr:hb"], state: "idle" } } } }, "local");
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.equal(uploads.length, before + 1, "Herdr state change pushes the sidebar queue immediately");
}
graph.tabToConversation[2] = "claude:TEST_ONLY";
graph.replyChecks["claude:TEST_ONLY"] = { conversationId: "claude:TEST_ONLY",
  messageId: "claude-answer", completedAt: 4, dismissed: false, preview: "TEST ONLY Claude result" };
offline = true;
await assert.rejects(bridge.sync(), /unreachable/);
assert.equal(sidebarReplyRows(graph, openReplyConversationIds(graph)).length, 1,
  "local sidebar stays available while FocusFlow is unreachable");
offline = false;
await bridge.sync();
assert.equal(uploads.at(-1).snapshot.rows[0].sourceKind, "claude_web");
assert.equal(uploads.at(-1).snapshot.rows.length, 1, "reconnect uploads the current Claude reply and count");
console.log("PASS sidebar exact projection, badges, disabled bridge, ACK identity/failure, periodic overlay ACK, immediate sidebar ACK");
