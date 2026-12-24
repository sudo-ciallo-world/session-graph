import assert from "node:assert/strict";
import { graphSnapshot } from "./cloud-sync.js";
import { waitingTaskNodes } from "./graph-core.js";
import { sidebarReplyRows, openReplyConversationIds } from "./reply-checks.js";
import { pendingAgentsFixture } from "./pending-agents-fixture.mjs";

export function verifyMobileProjection() {
  const now = Date.now();
  const graph = pendingAgentsFixture(now);
  const task = graph.nodes.TEST_ONLY_medium;
  task.user.waiting = true;
  task.user.waitingAt = now;
  task.user.executionPhase = "running";
  const seen = "TEST_ONLY_seen";
  graph.tabToConversation["-101"] = seen;
  graph.replyChecks[seen] = { conversationId: seen, messageId: "TEST_ONLY_seen_reply",
    conversationTitle: "TEST ONLY already seen", dismissed: true, visitedAt: now - 1,
    completedAt: now - 1000 };
  const before = JSON.stringify(graph);
  const snapshot = graphSnapshot(graph, { items: [{ id: "TEST_ONLY_inbox", text: "TEST ONLY capture" }] }, "TEST_ONLY");
  const expectedWaiting = waitingTaskNodes(graph).map(node => node.id);
  const expectedInfo = sidebarReplyRows(graph, openReplyConversationIds(graph), now)
    .filter(row => row.section === "informational");
  assert.deepEqual(snapshot.waitingItems.map(item => item.id), expectedWaiting);
  assert.deepEqual(snapshot.nodes.map(item => item.id), expectedWaiting,
    "unrelated tasks never enter the mobile snapshot");
  assert.equal(snapshot.projection, "sidebar-only");
  assert.equal(snapshot.waitingItems[0].executionPhase, "running");
  assert.equal(snapshot.waitingItems[0].actions, undefined, "server applies the completion guard");
  assert.deepEqual(snapshot.informationalItems.map(item => item.id),
    expectedInfo.map(row => row.conversationId));
  assert.deepEqual(snapshot.informationalItems.map(item => item.title),
    expectedInfo.map(row => row.title));
  assert.deepEqual(new Set(snapshot.informationalItems.map(item => item.agentState).filter(Boolean)),
    new Set(["working", "idle"]));
  assert.ok(snapshot.informationalItems.some(item => item.badge === "已查看"));
  assert.ok(snapshot.capabilities.includes("sidebar_projection"));
  assert.equal(snapshot.inboxItems[0].id, "TEST_ONLY_inbox");
  const processed = graphSnapshot(graph, { items: [
    { id: "done", text: "TEST ONLY done", processedSignature: "TEST ONLY done" },
    { id: "edited", text: "TEST ONLY edited", processedSignature: "TEST ONLY old" },
    { id: "legacy", text: "TEST ONLY legacy" }
  ] }, "TEST_ONLY");
  assert.deepEqual(processed.inboxItems.map(item => item.processed), [true, false, false]);
  assert.equal(JSON.stringify(graph), before, "projection never changes real graph state");
  return { waiting: snapshot.waitingItems.length, informational: snapshot.informationalItems.length,
    inbox: snapshot.inboxItems.length };
}

console.log(JSON.stringify({ test: "mobile-sidebar-projection", ...verifyMobileProjection() }));
