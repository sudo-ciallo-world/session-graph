import test from "node:test";
import assert from "node:assert/strict";
import { emptyGraph, patchUserNode } from "./graph-core.js";
import { graphTaskPayloads } from "./focusflow-bridge.js";
import { herdrJobProjection } from "./taskquay-core.js";
import { completionRewardNodes } from "./reward-store.js";

function fixture() {
  const graph = emptyGraph();
  graph.nodes.task = { id: "task", type: "Task", auto: { title: "TEST ONLY", messageRefs: [
    { conversationId: "ctg-inbox", messageId: "test" }] }, user: {} };
  return graph;
}
test("explicit routing persists all five choices and rejects unknown routes", () => {
  for (const route of ["defer", "human", "assist", "agent", "web"]) {
    const graph = patchUserNode(fixture(), "task", { executionRoute: route });
    assert.equal(graph.nodes.task.user.executionRoute, route);
  }
  assert.throws(() => patchUserNode(fixture(), "task", { executionRoute: "invalid" }));
});
test("background execution does not occupy human time; results do require human time", () => {
  const graph = fixture();
  graph.nodes.task.user.executionRoute = "agent";
  graph.nodes.task.user.executionPhase = "queued";
  assert.equal(graphTaskPayloads(graph).some(t => t.node_id === "task" && t.timeline_selected && !t.waiting), false);
  graph.nodes.task.user.executionPhase = "completed";
  graph.nodes.task.user.waiting = true;
  const review = graphTaskPayloads(graph).find(t => t.node_id === "task");
  assert.equal(review.timeline_selected, true);
  assert.equal(review.waiting, false);
});
test("closing an agent never grants completion or a reward without acceptance", () => {
  const graph = fixture(), job = { nodeId: "task", phase: "closed", sessionClosed: true, lifecycleRevision: 1 };
  const patch = herdrJobProjection(job, null, graph.nodes.task);
  assert.notEqual(patch?.status, "resolved");
  graph.nodes.task.user.status = "resolved";
  assert.deepEqual(completionRewardNodes(graph, [{ ...job, phase: "completed" }]), []);
  graph.nodes.task.user.accepted = true;
  assert.equal(completionRewardNodes(graph).length, 1);
});

test("queued and running agents stay in work; only attention phases enter waiting", () => {
  const graph = fixture();
  graph.nodes.task.user = { executionRoute: "agent" };
  for (const phase of ["queued", "running", "preparing", "sending", "cancelled"]) {
    assert.equal(herdrJobProjection({ phase }, null, graph.nodes.task).waiting, false);
  }
  for (const phase of ["waiting_input", "completed", "unknown", "blocked"]) {
    assert.equal(herdrJobProjection({ phase }, null, graph.nodes.task).waiting, true);
  }
  graph.nodes.task.user.executionPhase = "queued";
  graph.nodes.task.user.status = "normal";
  assert.equal(herdrJobProjection({ phase: "queued" }, null, graph.nodes.task), null);
});

test("projects containing background work schedule only human time, with review separately", () => {
  const graph = fixture();
  graph.nodes.project = { id: "project", type: "Project", auto: { title: "TEST ONLY project" }, user: {} };
  graph.nodes.task.auto.parentId = "project";
  graph.nodes.task.user = { executionRoute: "agent", executionPhase: "queued", waiting: true,
    estimatedMinutesP50: 180, estimatedMinutesP80: 240 };
  graph.tabToConversation = { 1: "TEST_ONLY_chat" };
  graph.bindings = { TEST_ONLY_chat: { projectId: "project" } };
  assert.equal(graphTaskPayloads(graph).some(p => p.node_id === "project" && p.timeline_selected && !p.waiting), false);
  graph.nodes.human = { id: "human", type: "Task",
    auto: { title: "TEST ONLY human", parentId: "project" },
    user: { executionRoute: "human", estimatedMinutesP50: 20, estimatedMinutesP80: 30 } };
  let project = graphTaskPayloads(graph).find(p => p.node_id === "project");
  assert.equal(project.timeline_selected, true);
  assert.equal(project.estimated_minutes_p50, 20);
  graph.nodes.task.user.executionPhase = "completed";
  const payloads = graphTaskPayloads(graph);
  project = payloads.find(p => p.node_id === "project");
  assert.equal(project.estimated_minutes_p50, 20);
  assert.equal(payloads.find(p => p.node_id === "task").estimated_minutes_p50, 15);
});
