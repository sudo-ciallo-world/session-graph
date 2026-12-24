import assert from "node:assert/strict";
import test from "node:test";
import { webConversationId, webSource } from "./web-source.js";
import { liveConversationTabs, dormantConversationIds } from "./tab-presence.js";
import { emptyGraph } from "./graph-core.js";
import { taskPresentation } from "./task-presentation.js";
import { recordReplyChecks, dismissVisitedWebReply } from "./reply-checks.js";

test("Claude identity is namespaced; GPT identities and unsupported URLs stay unchanged", () => {
  assert.equal(webConversationId("https://claude.ai/chat/same?q=1"), "claude:same");
  assert.equal(webConversationId("https://chatgpt.com/c/same"), "same");
  for (const url of ["https://claude.ai/new", "https://claude.ai.evil/chat/a", "http://claude.ai/chat/a"])
    assert.equal(webConversationId(url), null);
  assert.equal(webSource("claude:same").url, "https://claude.ai/chat/same");
});
test("Claude presence and waiting reply use the shared active/read lifecycle", () => {
  const graph = emptyGraph();
  const tab = { id: 42, url: "https://claude.ai/chat/same", active: true, windowId: 3 };
  graph.tabToConversation = liveConversationTabs(graph, [tab]);
  assert.equal(graph.tabToConversation[42], "claude:same");
  assert.deepEqual([...dormantConversationIds([{ ...tab, discarded: true }])], ["claude:same"]);
  graph.nodes.task = { id: "task", type: "Task",
    auto: { messageRefs: [{ conversationId: "claude:same", messageId: "a" }] }, user: { waiting: false } };
  graph.bindings["claude:same"] = { taskId: "task" };
  assert.deepEqual(taskPresentation(graph).get("task").sources, ["Claude 网页"]);
  const evidence = { source: { conversationId: "claude:same", title: "TEST ONLY" }, messages: {} };
  recordReplyChecks(graph, evidence, [{ id: "a", role: "assistant", text: "TEST ONLY", streaming: false }], false);
  assert.equal(graph.replyChecks["claude:same"].dismissed, false);
  assert.equal(dismissVisitedWebReply(graph, tab, { id: 3, focused: true }), true);
  assert.equal(graph.replyChecks["claude:same"].dismissed, true);
  assert.notEqual(graph.nodes.task.user.accepted, true);
});
