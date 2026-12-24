import test from "node:test";
import assert from "node:assert/strict";
import { emptyGraph, createUserNode } from "./graph-core.js";
import { phoneActionsFor, assertCompletable, assertDeletable } from "./phone-actions.js";

function withTask(overrides = {}) {
  const graph = emptyGraph();
  const created = createUserNode(graph, { type: "Task", title: "TEST ONLY 手机按钮", status: "active" });
  Object.assign(created.graph.nodes[created.nodeId].user, overrides);
  return { graph: created.graph, id: created.nodeId };
}

test("a plain Task offers complete and delete, never a waiting toggle", () => {
  const { graph, id } = withTask();
  assert.deepEqual(phoneActionsFor(graph.nodes[id]), ["complete_task", "delete_task"]);
});

test("a waiting Task also offers cancelling the waiting flag", () => {
  const { graph, id } = withTask({ waiting: true });
  assert.deepEqual(phoneActionsFor(graph.nodes[id]), ["complete_task", "cancel_waiting", "delete_task"]);
});

test("non-Task nodes and deleted nodes offer no complete button", () => {
  const graph = emptyGraph();
  const project = createUserNode(graph, { type: "Project", title: "TEST ONLY 项目" });
  assert.deepEqual(phoneActionsFor(project.graph.nodes[project.nodeId]), ["delete_task"]);
  const deleted = createUserNode(emptyGraph(), { type: "Task", title: "TEST ONLY 删除" });
  deleted.graph.nodes[deleted.nodeId].user.deleted = true;
  assert.deepEqual(phoneActionsFor(deleted.graph.nodes[deleted.nodeId]), []);
});

test("completion is refused while the task is still in flight", () => {
  for (const phase of ["queued", "running", "waiting_input", "unknown"]) {
    const { graph, id } = withTask({ executionPhase: phase });
    assert.throws(() => assertCompletable(graph, id), /仍在执行或等待输入/, phase);
  }
  // A task that only awaits review is completable: that is the common case.
  const { graph, id } = withTask({ executionPhase: "needs_review" });
  assert.equal(assertCompletable(graph, id).id, id);
});

test("deleting rejects missing and already-deleted nodes", () => {
  const { graph, id } = withTask();
  assert.equal(assertDeletable(graph, id).id, id);
  assert.throws(() => assertDeletable(graph, "TEST-ONLY-missing"), /不存在或已删除/);
  graph.nodes[id].user.deleted = true;
  assert.throws(() => assertDeletable(graph, id), /不存在或已删除/);
});
