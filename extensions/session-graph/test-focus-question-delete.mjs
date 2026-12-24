import test from "node:test";
import assert from "node:assert/strict";
import { handleDeleteShortcut, rememberDelete } from "./graph-delete-shortcut.js";
import { emptyGraph, deleteUserNode, captureDeleteUndo, restoreDeletedNode,
  effectiveParentId, isNodeHidden } from "./graph-core.js";
import { syncExecutionPlans } from "./execution-plan-sync.js";
import { selectedTaskId } from "./focusflow-execution.js";

test("Delete on focused card button/detail reaches deletion; editable targets never do", () => {
  for (const editable of [false, true]) {
    let deleted = 0;
    const event = { key: "Delete", target: { closest: () => editable },
      preventDefault() {}, stopPropagation() {} };
    assert.equal(handleDeleteShortcut(event, { selected: true, remove: () => deleted++ }), !editable);
    assert.equal(deleted, editable ? 0 : 1);
  }
});

test("composition, dialogs, repeats, no selection and Ctrl shortcuts are safe", () => {
  for (const fields of [{isComposing: true}, {ctrlKey: true}, {altKey: true}]) {
    assert.equal(handleDeleteShortcut({key: "Delete", ...fields}, {selected: true}), false);
  }
  assert.equal(handleDeleteShortcut({key: "Delete"}, {selected: false}), false);
  assert.equal(handleDeleteShortcut({key: "Delete"}, {selected: true, blocked: true}), false);
  let calls = 0;
  handleDeleteShortcut({key: "Delete", repeat: true, preventDefault() {}, stopPropagation() {}},
    {selected: true, remove: () => calls++});
  handleDeleteShortcut({key: "z", ctrlKey: true, preventDefault() {}, stopPropagation() {}},
    {undo: () => calls++});
  assert.equal(calls, 1);
});

test("delete undo retains only the latest 30 records", () => {
  const stack = [];
  for (let i = 0; i < 50; i++) rememberDelete(stack, {id: i});
  rememberDelete(stack, null);
  assert.equal(stack.length, 30);
  assert.equal(stack[0].id, 20);
  assert.equal(stack.at(-1).id, 49);
});

test("plans add no Graph branch cards, so Del never meets a sourceless plan branch", () => {
  const graph = emptyGraph();
  graph.nodes.root = {id: "root", type: "Task", auto: {title: "TEST ONLY"}, user: {}};
  assert.equal(syncExecutionPlans(graph, [{id: "test", node_id: "root", plan: {materials: [
    {name: "No sources", actions: [{id: "a", action: "Original", question: "Question?"}]},
  ]}}]), false);
  assert.deepEqual(Object.keys(graph.nodes), ["root"]);
});

test("Project legacy plans do not generate more execution branches", () => {
  const graph = emptyGraph();
  graph.nodes.p = {id: "p", type: "Project", auto: {}, user: {}};
  assert.equal(syncExecutionPlans(graph, [{node_id: "p", plan: {materials: [
    {name: "legacy", actions: [{id: "a", action: "old"}]},
  ]}}]), false);
  assert.equal(Object.keys(graph.nodes).length, 1);
  assert.equal(selectedTaskId({graph, selectedNodeId: "p"}), "p");
});
