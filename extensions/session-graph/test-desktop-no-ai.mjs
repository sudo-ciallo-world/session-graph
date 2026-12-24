import assert from "node:assert/strict";
import test from "node:test";
import { emptyGraph, applySemanticPatch, effectiveTitle } from "./graph-core.js";
import { updatePriorityCoverage, priorityTaskIds } from "./priority-coverage.js";
import { inboxNodeState } from "./inbox-task.js";

function fixture() {
  const graph = emptyGraph();
  graph.nodes["desktop:TEST_ONLY_1"] = { id: "desktop:TEST_ONLY_1", type: "Task",
    source: { createdBy: "desktop", taskId: "t1" }, auto: { title: "TEST ONLY 手动" }, user: {} };
  graph.nodes.ai = { id: "ai", type: "Task", auto: { title: "TEST ONLY ai" }, user: { keep: true } };
  return graph;
}

test("overlay tasks never go to the AI priority review", () => {
  assert.deepEqual(priorityTaskIds(fixture()), ["ai"]);
});

test("an old AI verdict on an overlay task is dropped and cannot hide it", () => {
  const graph = fixture();
  graph.priority = { items: { "desktop:TEST_ONLY_1": { decision: "exclude" }, ai: { decision: "keep" } },
    excludedTaskIds: ["desktop:TEST_ONLY_1"], orderedTaskIds: ["desktop:TEST_ONLY_1", "ai"] };
  updatePriorityCoverage(graph);
  assert.deepEqual(Object.keys(graph.priority.items), ["ai"]);
  assert.deepEqual(graph.priority.excludedTaskIds, []);
  assert.deepEqual(graph.priority.orderedTaskIds, ["ai"]);
  graph.priority.excludedTaskIds = ["desktop:TEST_ONLY_1"];
  assert.notEqual(inboxNodeState(graph, graph.nodes["desktop:TEST_ONLY_1"]), "excluded");
});

test("AI patches cannot rewrite an overlay task", () => {
  const graph = fixture();
  applySemanticPatch(graph, { update_nodes: [{ id: "desktop:TEST_ONLY_1", title: "AI 改的", status: "resolved" }],
    add_nodes: [{ id: "desktop:TEST_ONLY_1", type: "Task", title: "AI 改的" }] });
  assert.equal(effectiveTitle(graph.nodes["desktop:TEST_ONLY_1"]), "TEST ONLY 手动");
});
