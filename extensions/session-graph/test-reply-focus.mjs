import test from "node:test";
import assert from "node:assert/strict";
import { emptyGraph } from "./graph-core.js";
import { dismissVisitedWebReply, recordReplyChecks } from "./reply-checks.js";

test("focused GPT visits clear only existing replies, never tasks or native Agent receipts", () => {
  const graph = emptyGraph();
  graph.nodes.task = { id: "task", type: "Task", user: { waiting: true, accepted: false } };
  const row = id => ({ conversationId: id, messageId: "answer", completedAt: 10, dismissed: false, taskId: "task" });
  graph.replyChecks = { a: row("a"), b: row("b"), "herdr:agent": row("herdr:agent") };
  const tab = { id: 1, windowId: 2, active: true, url: "https://chatgpt.com/c/a" };
  const window = { id: 2, focused: true };
  assert.equal(dismissVisitedWebReply(graph, tab, { ...window, focused: false }, 20), false);
  assert.equal(dismissVisitedWebReply(graph, { ...tab, active: false }, window, 20), false);
  assert.equal(dismissVisitedWebReply(graph, { ...tab, discarded: true }, window, 20), false);
  assert.equal(dismissVisitedWebReply(graph, tab, { ...window, id: 3 }, 20), false);
  assert.equal(dismissVisitedWebReply(graph, tab, window, 20), true);
  assert.equal(graph.replyChecks.b.dismissed, false);
  assert.equal(graph.replyChecks["herdr:agent"].dismissed, false);
  assert.deepEqual(graph.nodes.task.user, { waiting: true, accepted: false });
  assert.equal(dismissVisitedWebReply(graph, tab, window, 20), false);
  recordReplyChecks(graph, { source: { conversationId: "a" }, messages: {} },
    [{ id: "next", role: "assistant", text: "new reply" }], false, 30);
  assert.equal(dismissVisitedWebReply(graph, tab, window, 20), false, "late focus event cannot consume a newer reply");
  assert.equal(graph.replyChecks.a.dismissed, false);
  assert.equal(dismissVisitedWebReply(graph, tab, window, 40), true);
  assert.equal(dismissVisitedWebReply(graph, { ...tab, url: "https://chatgpt.com/c/herdr%3Aagent" }, window, 40), false);
});
