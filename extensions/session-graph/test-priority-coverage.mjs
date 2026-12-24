import assert from "node:assert/strict";
import test from "node:test";
import { emptyGraph } from "./graph-core.js";
import { applyPriorityReview, recomputePriorityOrder } from "./priority-core.js";
import { updatePriorityCoverage, priorityRetryDue } from "./priority-coverage.js";

function fixture() {
  const graph = emptyGraph();
  for (const id of ["one", "two"]) graph.nodes[id] = {
    id, type: "Task", auto: { title: "TEST ONLY " + id }, user: { keep: true }
  };
  return graph;
}
const review = ids => ({ tasks: ids.map(id => ({ id, importance_tier: "high", decision: "keep", rank: 1 })) });
test("missing task priority is queued, not silently idle; failures have bounded retries", () => {
  const graph = fixture();
  assert.deepEqual(updatePriorityCoverage(graph), ["one", "two"]);
  assert.equal(graph.priority.status, "queued");
  assert.equal(priorityRetryDue(graph), true);
  graph.priority.status = "error"; graph.priority.retryCount = 3;
  assert.equal(priorityRetryDue(graph), false);
  assert.equal(graph.priority.status, "error");
});
test("review requires a real tier and retains assessments outside the current review", () => {
  let graph = fixture();
  assert.throws(() => applyPriorityReview(graph, { tasks: [{ id: "one" }] }, { taskIds: ["one"] }), /重要性等级/);
  graph = applyPriorityReview(graph, review(["one", "two"]), { taskIds: ["one", "two"] });
  graph = applyPriorityReview(graph, review(["one"]), { taskIds: ["one"] });
  assert.equal(graph.priority.items.two.importanceTier, "high");
  assert.deepEqual(recomputePriorityOrder(graph).priority.orderedTaskIds, ["one"]);
  assert.deepEqual(updatePriorityCoverage(graph), []);
});
test("a task arriving while a review runs remains queued after the earlier result", () => {
  let graph = fixture();
  graph = applyPriorityReview(graph, review(["one"]), { taskIds: ["one"] });
  assert.deepEqual(updatePriorityCoverage(graph), ["two"]);
  assert.equal(graph.priority.status, "queued");
});
test("closed-source waiting tasks still require assessment", () => {
  const graph = fixture();
  graph.nodes.one.user = { waiting: true };
  graph.nodes.two.user = {};
  assert.deepEqual(updatePriorityCoverage(graph), ["one"]);
});
