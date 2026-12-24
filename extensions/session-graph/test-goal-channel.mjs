// 长期目标通道：手动优先；平时评审只补新任务；15 轮整理重判 AI 标签。
import test from "node:test";
import assert from "node:assert/strict";
import { emptyGraph, patchUserNode } from "./graph-core.js";
import { applyPriorityReview } from "./priority-core.js";
import { editorSnapshot } from "./editor-contract.js";
import { effectiveGoalChannel } from "./goal-channels.js";

function graphWith(ids) {
  const graph = emptyGraph();
  for (const id of ids) graph.nodes[id] = { id, type: "Task", auto: { title: id, status: "active" }, user: {} };
  return graph;
}
const review = channels => ({ tasks: Object.entries(channels).map(([id, goal_channel], i) => ({
  id, rank: i + 1, priority_layer: "P1", goal_channel, importance_tier: "high", urgency_tier: "low",
  decision: "keep", waiting: false, reason: "r", suggested_route: "human", delegated_request: false,
  clarification_questions: [], execution_plan: "",
})), questions: [], preference_diff: { summary: "", reason: "", replacement_text: "" } });

test("frequent review fills new tasks only; 15-round run rejudges AI labels", () => {
  let graph = graphWith(["a", "b"]);
  graph = applyPriorityReview(graph, review({ a: "thesis", b: "side" }), { taskIds: ["a", "b"] });
  assert.equal(graph.priority.items.a.goalChannel, "thesis");
  graph = applyPriorityReview(graph, review({ a: "job", b: "growth" }), { taskIds: ["a", "b"] });
  assert.equal(graph.priority.items.a.goalChannel, "thesis", "平时评审不改已有标签");
  assert.equal(graph.priority.items.b.goalChannel, "side");
  graph = applyPriorityReview(graph, review({ a: "job", b: "growth" }),
    { taskIds: ["a", "b"], goalChannelMode: "full" });
  assert.equal(graph.priority.items.a.goalChannel, "job", "15 轮整理重判");
  assert.equal(graph.priority.items.b.goalChannel, "growth");
});

test("manual channel beats every review and can be handed back", () => {
  let graph = graphWith(["a"]);
  graph = patchUserNode(graph, "a", { goalChannel: "werkstudent" });
  assert.equal(editorSnapshot(graph, graph.nodes.a).goalChannel, "job");
  graph = applyPriorityReview(graph, review({ a: "side" }), { taskIds: ["a"], goalChannelMode: "full" });
  assert.equal(graph.priority.items.a.goalChannel, "job");
  assert.equal(graph.priority.items.a.goalChannelManual, true);
  assert.equal(effectiveGoalChannel(graph, graph.nodes.a), "job");
  graph = patchUserNode(graph, "a", { goalChannel: "" });
  assert.equal(graph.nodes.a.user.goalChannel, undefined);
  graph = applyPriorityReview(graph, review({ a: "side" }), { taskIds: ["a"], goalChannelMode: "full" });
  assert.equal(graph.priority.items.a.goalChannel, "side");
  graph = patchUserNode(graph, "a", { goalChannel: "bogus" });
  assert.equal(graph.nodes.a.user.goalChannel, undefined, "非法值不写入");
});
