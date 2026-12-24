import assert from "node:assert/strict";
import test from "node:test";
import { emptyGraph } from "./graph-core.js";
import { reconcileAgentPresence } from "./herdr-source.js";
import { closeConversationTasks } from "./task-lifecycle.js";
import { legacyClosureCandidates, restoreLegacyClosures } from "./agent-closure-recovery.js";
import { taskFinished, pruneCompletedQuestions, completionTargets } from "./completion-core.js";
import { decisionQueue } from "./decision-queue.js";
import { agentQueueRows } from "./agent-queue.js";
import { mayPlan } from "./taskquay-core.js";

function fixture(open = true) {
  const graph = emptyGraph();
  graph.nodes.task = { id: "task", type: "Task", auto: { title: "TEST ONLY waiting" },
    user: { status: "normal", waiting: true, manualWaiting: true } };
  graph.agentSessions = { "herdr:test": { id: "herdr:test", open, state: "blocked", observedAt: 1 } };
  graph.bindings["herdr:test"] = { taskId: "task" };
  return graph;
}
test("old closed and stale open inventories cannot retrospectively accept waiting work", () => {
  for (const open of [true, false]) {
    const graph = fixture(open);
    reconcileAgentPresence(graph, [], 100);
    reconcileAgentPresence(graph, [], 200);
    closeConversationTasks(graph, "herdr:test", new Set(), 200, "agent_session_closed");
    assert.equal(graph.nodes.task.user.waiting, true);
    assert.equal(graph.nodes.task.user.accepted, undefined);
  }
});
test("only a newly observed live to closed transition accepts non-waiting work", () => {
  const graph = fixture();
  graph.nodes.task.user.waiting = false;
  graph.nodes.task.user.manualWaiting = false;
  reconcileAgentPresence(graph, [{ id: "herdr:test" }], 100);
  reconcileAgentPresence(graph, [], 200, { confirmed: false });
  assert.equal(graph.nodes.task.user.accepted, undefined);
  reconcileAgentPresence(graph, [], 300);
  assert.equal(graph.nodes.task.user.accepted, true);
  assert.deepEqual(graph.nodes.task.user.agentClosePrevious, { status: "normal", waiting: false });
  assert.equal(graph.nodes.task.user.agentCloseEvidence.observedOpenAt, 100);
  assert.equal(legacyClosureCandidates(graph).length, 0);
});
test("observed closure preserves waiting tasks, waiting ancestors and waiting descendants", () => {
  for (const placement of ["task", "parent", "child"]) {
    const graph = fixture();
    graph.nodes.task.user = { status: "normal" };
    graph.nodes.parent = { id: "parent", type: "Project", auto: {}, user: {} };
    graph.nodes.task.auto.parentId = "parent";
    graph.nodes.child = { id: "child", type: "Task", auto: { parentId: "task" }, user: {} };
    graph.nodes[placement].user.waiting = true;
    reconcileAgentPresence(graph, [{ id: "herdr:test" }], 100);
    reconcileAgentPresence(graph, [], 200);
    assert.notEqual(graph.nodes.task.user.accepted, true, placement);
    assert.equal(graph.nodes[placement].user.waiting, true, placement);
  }
});
test("legacy recovery is selective, atomic on stale preview, and preserves original waiting state", () => {
  const graph = fixture(false);
  Object.assign(graph.nodes.task.user, { status: "resolved", waiting: false, accepted: true,
    acceptedAt: 10, completedAt: 10, completionReason: "agent_session_closed",
    agentClosePrevious: { status: "normal", waiting: true } });
  const candidates = legacyClosureCandidates(graph);
  assert.equal(candidates[0].category, "waiting");
  assert.throws(() => restoreLegacyClosures(graph, [{ ...candidates[0], acceptedAt: 11 }], {}));
  assert.equal(graph.nodes.task.user.accepted, true);
  restoreLegacyClosures(graph, candidates, {}, 20);
  reconcileAgentPresence(graph, [], 30);
  assert.equal(graph.nodes.task.user.waiting, true);
  assert.equal(graph.nodes.task.user.manualWaiting, true);
  assert.equal(graph.nodes.task.user.status, "normal");
  assert.equal(graph.nodes.task.user.accepted, false);
  assert.equal(mayPlan(graph, "task"), false, "restore is not dispatch authorization");
  graph.nodes.task.user.executionRouteAt = 40;
  assert.equal(mayPlan(graph, "task"), true, "an explicit later route selection can prepare new work");
});
test("waiting work incorrectly accepted with new closure evidence is also recoverable", () => {
  const graph = fixture(false);
  Object.assign(graph.nodes.task.user, { status: "resolved", waiting: false, accepted: true,
    acceptedAt: 10, completedAt: 10, completionReason: "agent_session_closed",
    agentCloseEvidence: { version: 2, kind: "observed-transition" },
    agentClosePrevious: { status: "normal", waiting: true } });
  const candidates = legacyClosureCandidates(graph);
  assert.equal(candidates[0].category, "waiting");
  restoreLegacyClosures(graph, candidates, {}, 20);
  assert.equal(graph.nodes.task.user.waiting, true);
  assert.equal(graph.nodes.task.user.accepted, false);
  assert.equal(mayPlan(graph, "task"), false);
});
test("finished/deleted parents prune descendant questions and identify all channel queues", () => {
  const graph = fixture();
  graph.nodes.child = { id: "child", type: "Task", auto: { parentId: "task" }, user: {} };
  graph.priority.questions = [{ id: "a", taskId: "task" }, { id: "b", taskId: "child" },
    { id: "c", taskId: "deleted" }, { id: "preference", question: "TEST ONLY sorting preference" }];
  graph.nodes.task.user.accepted = true;
  assert.equal(taskFinished(graph, "child"), true);
  assert.deepEqual(pruneCompletedQuestions(graph), ["a", "b", "c"]);
  assert.deepEqual(completionTargets(graph, { jobs: [{ input: { nodeId: "child" } }],
    herdrSubmissions: [{ nodeId: "task" }] }, { web: { nodeId: "deleted" } }), ["child", "task", "deleted"]);
  assert.equal(decisionQueue(graph).length, 0, "ordering preference questions are retired");
});
test("queue projection keeps manual completion in history without claiming an agent was closed", () => {
  const graph = fixture();
  graph.nodes.task.user.manualCompletedAt = 123;
  graph.nodes.task.user.accepted = true;
  const row = agentQueueRows(graph)[0];
  assert.equal(row.phase, "manual_completed");
  assert.equal(row.session.open, true);
  graph.nodes.child = { id: "child", type: "Task", auto: { parentId: "task" }, user: {} };
  graph.bindings["herdr:test"].taskId = "child";
  assert.equal(agentQueueRows(graph)[0].phase, "manual_completed", "native descendants follow manual parent completion");
});
