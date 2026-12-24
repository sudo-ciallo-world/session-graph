import test from "node:test";
import assert from "node:assert/strict";
import { emptyGraph, isNodeHidden } from "./graph-core.js";
import { syncExecutionPlans } from "./execution-plan-sync.js";

const mirror = (id, type, extra = {}) => ({ id, type, auto: { title: id, parentId: "task" },
  user: {}, source: { createdBy: "execution-plan", taskNodeId: "task" }, ...extra });

test("execution plans never create Graph branches or steps", () => {
  const graph = emptyGraph();
  graph.nodes.task = { id: "task", type: "Task", auto: { title: "TEST ONLY" }, user: {} };
  const task = { id: "sg:TEST_ONLY", node_id: "task", plan: { materials: [
    { name: "已完成与手工保留", actions: [{ id: "one", action: "TEST ONLY", completed: true }] },
    { name: "AI 阶段", actions: [{ id: "two", action: "TEST ONLY AI", minutes: 10 }] },
  ], branches: [{ id: "b", name: "TEST ONLY branch", parent_step_id: "one" }] } };
  assert.equal(syncExecutionPlans(graph, [task]), false);
  assert.deepEqual(Object.keys(graph.nodes), ["task"]);
});

test("old mirrors are retired idempotently; only renamed cards stay as user work", () => {
  const graph = emptyGraph();
  graph.nodes.task = { id: "task", type: "Task", auto: { title: "TEST ONLY" }, user: {} };
  graph.nodes.stage = mirror("stage", "Branch");
  graph.nodes.step = mirror("step", "NextAction", { user: { accepted: true } });
  graph.nodes.kept = mirror("kept", "NextAction", { user: { title: "我的笔记" } });
  // Graph merge / Del promotion re-parents children; that is not user work.
  graph.nodes.moved = mirror("moved", "NextAction", { user: { parentId: "task", lockedFields: { parentId: true } } });
  graph.nodes.other = { id: "other", type: "NextAction", auto: { parentId: "task" }, user: {} };
  assert.equal(syncExecutionPlans(graph, []), true);
  assert.equal(isNodeHidden(graph.nodes.stage), true);
  assert.equal(isNodeHidden(graph.nodes.step), true);
  assert.equal(isNodeHidden(graph.nodes.kept), false);
  assert.equal(isNodeHidden(graph.nodes.moved), true);
  assert.equal(isNodeHidden(graph.nodes.other), false);
  assert.equal(graph.nodes.task.user.status, undefined);
  assert.equal(syncExecutionPlans(graph, []), false);
});
