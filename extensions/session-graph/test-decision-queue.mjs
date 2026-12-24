import test from "node:test";
import assert from "node:assert/strict";
import { emptyGraph } from "./graph-core.js";
import { decisionQueue, taskQuestions, aiExcludedTaskIds } from "./decision-queue.js";
import { consoleSnapshot } from "./task-console-core.js";
import { applyPriorityReview, applyPriorityQuestionAnswer } from "./priority-core.js";
import { fullTaskContext } from "./taskquay-core.js";
import { sidebarSnapshot } from "./sidebar-queue-bridge.js";
import { agentQueueRows } from "./agent-queue.js";
import { decisionFixture } from "./decision-queue-fixture.mjs";

function fixture() {
  const graph = emptyGraph();
  graph.nodes.task = { id: "task", type: "Task", auto: { title: "TEST ONLY link client", status: "normal" }, user: {} };
  return graph;
}
test("task clarifications stay durable outside priority decisions and enter the same handoff", async () => {
  const review = { tasks: [{ id: "task", importance_tier: "medium", decision: "exclude", suggested_route: "assist",
    clarification_questions: ["Which client and what result?"] }], questions: [] };
  let graph = applyPriorityReview(fixture(), review, { taskIds: ["task"] });
  assert.equal(graph.priority.items.task.decision, "keep");
  assert.equal(decisionQueue(graph).length, 0);
  assert.equal(taskQuestions(graph, "task").length, 1);
  const id = graph.priority.questions[0].id;
  graph = applyPriorityReview(graph, { tasks: [{ id: "task", importance_tier: "medium" }], questions: [] }, { taskIds: ["task"] });
  assert.equal(taskQuestions(graph, "task")[0].id, id, "an omission cannot clear unanswered questions");
  graph = applyPriorityQuestionAnswer(graph, id, "TEST ONLY show native sessions");
  assert.equal(decisionQueue(graph).length, 0);
  assert.equal(taskQuestions(graph, "task").length, 0);
  const input = await fullTaskContext(graph, "task", async () => ({}), "TEST_ONLY");
  assert.equal(JSON.parse(input.context).graphContext.clarifications[0].answer, "TEST ONLY show native sessions");
  assert.equal(graph.nodes.task.user.executionPhase, undefined, "answer alone never submits");
});
test("a task gets clarification questions once, answered or not", () => {
  const ask = text => ({ tasks: [{ id: "task", importance_tier: "medium", clarification_questions: [text] }], questions: [] });
  let graph = applyPriorityReview(fixture(), ask("TEST ONLY first?"), { taskIds: ["task"] });
  graph = applyPriorityReview(graph, ask("TEST ONLY second?"), { taskIds: ["task"] });
  assert.deepEqual(taskQuestions(graph, "task").map(q => q.question), ["TEST ONLY first?"], "unanswered: no new ones");
  graph = applyPriorityQuestionAnswer(graph, graph.priority.questions[0].id, "TEST ONLY answer");
  graph = applyPriorityReview(graph, ask("TEST ONLY third?"), { taskIds: ["task"] });
  assert.equal(taskQuestions(graph, "task").length, 0, "answered: no new ones");
  assert.deepEqual(graph.priority.askedTaskIds, ["task"]);
});
test("route proposals and ordering questions never enter the rail; queues stay untouched", () => {
  const data = decisionFixture(), { graph, inbox, taskquay, ids } = data;
  const before = structuredClone(data);
  assert.deepEqual(decisionQueue(graph, inbox, taskquay), [], "execution-route confirmation was removed");
  assert.deepEqual(data, before);
  const queue = agentQueueRows(graph, taskquay.herdrSubmissions);
  assert.equal(queue.find(row => row.nodeId === ids.blocked).phase, "waiting_input");
  assert.equal(sidebarSnapshot(graph).rows.find(row => row.nodeId === ids.blocked).agentState, "blocked");
});

test("only the newest unanswered clarification per task is shown", () => {
  let graph = fixture();
  graph.priority.questions = [
    { id: "a", taskId: "task", question: "TEST ONLY older?", createdAt: 1 },
    { id: "b", taskId: "task", question: "TEST ONLY newer?", createdAt: 2 },
    { id: "order", question: "TEST ONLY which goal ranks first?" },
  ];
  assert.deepEqual(taskQuestions(graph, "task").map(q => q.id), ["b"]);
  assert.deepEqual(decisionQueue(graph), [], "ordering questions are retired");
  graph.priority.questions[0].answer = "TEST ONLY";
  assert.equal(taskQuestions(graph, "task").length, 0);
});

test("AI-excluded tasks wait in 需要你判断 with the reason and leave current work until restored", () => {
  const graph = fixture();
  graph.nodes.task.auto.messageRefs = [{ conversationId: "ctg-inbox", messageId: "TEST-1" }];
  graph.priority.items = { task: { decision: "exclude", reason: "TEST ONLY no real output" } };
  const row = decisionQueue(graph).find(item => item.kind === "excluded");
  assert.equal(row?.nodeId, "task");
  assert.equal(row.reason, "TEST ONLY no real output");
  assert.equal(consoleSnapshot(graph).rows.some(item => item.nodeId === "task"), false);
  graph.nodes.task.user.keep = true;
  assert.equal(aiExcludedTaskIds(graph).size, 0, "a restored task is never excluded again");
  assert.equal(decisionQueue(graph).some(item => item.kind === "excluded"), false);
  graph.nodes.task.user.keep = false; graph.nodes.task.user.accepted = true;
  assert.equal(aiExcludedTaskIds(graph).size, 0, "finished tasks need no decision");
});

test("AI-excluded tasks from closed chats never ask for a decision", () => {
  const graph = fixture();
  graph.nodes.task.auto.messageRefs = [{ conversationId: "TEST-closed-chat", messageId: "TEST-1" }];
  graph.priority.items = { task: { decision: "exclude", reason: "TEST ONLY" } };
  assert.equal(decisionQueue(graph).some(item => item.kind === "excluded"), false);
  graph.tabToConversation = { 7: "TEST-closed-chat" };
  assert.equal(decisionQueue(graph).find(item => item.kind === "excluded")?.nodeId, "task", "reopening the chat brings it back");
});
