import test from "node:test";
import assert from "node:assert/strict";
import { emptyGraph } from "./graph-core.js";
import { activeReorganizationInput } from "./reorganization-batches.js";
import { taskSignatures, changedTaskIds, fullReorganizationDue, seedReorganizationScope,
  recordTaskSignatures, focusedPatch, LOOSE_SCOPE } from "./reorganization-scope.js";

function fixture() {
  const graph = emptyGraph();
  const node = (id, type, parentId, refs = []) => {
    graph.nodes[id] = { id, type, source: {}, auto: { title: id, parentId, status: "active", order: 0 },
      user: { lockedFields: {}, messageRefs: refs } };
  };
  node("prj", "Project", null);
  node("a", "Task", "prj");
  node("b", "Task", "prj");
  node("qa", "Question", "a", [{ conversationId: "c1", messageId: "m1" }]);
  node("qb", "Question", "b", [{ conversationId: "c2", messageId: "m1" }]);
  node("loose", "Question", "prj");
  return graph;
}

test("only the Task that got a new message is marked changed", () => {
  const graph = fixture();
  const before = taskSignatures(graph, ["a", "b"], ["loose"]);
  graph.nodes.new1 = { id: "new1", type: "Question", source: {}, auto: { title: "TEST ONLY", parentId: "qa", status: "active" },
    user: { messageRefs: [{ conversationId: "c1", messageId: "m2" }] } };
  const after = taskSignatures(graph, ["a", "b"], ["loose"]);
  assert.deepEqual(changedTaskIds(before, after), ["a"]);
});

test("a new loose card outside every Task is its own change", () => {
  const graph = fixture();
  const before = taskSignatures(graph, ["a", "b"], ["loose"]);
  graph.nodes.loose2 = { id: "loose2", type: "Question", source: {}, auto: { title: "TEST ONLY", parentId: "prj", status: "active" }, user: {} };
  const after = taskSignatures(graph, ["a", "b"], ["loose", "loose2"]);
  assert.deepEqual(changedTaskIds(before, after), [LOOSE_SCOPE]);
});

test("a full run is due once every 100 replies, and the first seed does not trigger one", () => {
  const state = { replyCount: 230 };
  assert.equal(seedReorganizationScope(state, { a: "1" }), true);
  assert.equal(state.lastFullThreshold, 200);
  assert.equal(fullReorganizationDue(state), 0);
  state.replyCount = 299;
  assert.equal(fullReorganizationDue(state), 0);
  state.replyCount = 300;
  assert.equal(fullReorganizationDue(state), 300);
  assert.equal(seedReorganizationScope(state, { a: "2" }), false, "existing baseline is kept");
  assert.deepEqual(state.taskSignatures, { a: "1" });
});

test("a Task that changed elsewhere mid-run stays pending; closed Tasks drop out", () => {
  const state = { taskSignatures: { a: "old-a", b: "old-b", closed: "x" } };
  recordTaskSignatures(state, { a: "new-a", b: "new-b", [LOOSE_SCOPE]: "l" }, ["a", LOOSE_SCOPE], ["a", "b"]);
  assert.deepEqual(state.taskSignatures, { a: "new-a", b: "old-b", [LOOSE_SCOPE]: "l" });
});

test("cards outside the focused Tasks cannot be edited, merged or split", () => {
  const patch = focusedPatch({
    update_nodes: [{ id: "qa", parent_id: "b" }, { id: "qb", title: "TEST ONLY" }],
    merges: [{ source_id: "qa", target_id: "qb" }], splits: [{ source_id: "qb" }],
  }, new Set(["qb", "b"]));
  assert.deepEqual(patch.update_nodes, [{ id: "qa", parent_id: "b" }], "moving into another Task is allowed");
  assert.deepEqual(patch.merges, []);
  assert.deepEqual(patch.splits, []);
});

test("a focused input lists other open Tasks only as move targets", () => {
  const raw = { graph: { nodes: [
    { id: "prj", type: "Project", parent_id: "", status: "active", context_only: true },
    { id: "a", type: "Task", parent_id: "prj", status: "active" },
    { id: "qa", type: "Question", parent_id: "a", status: "active" },
    { id: "b", type: "Task", parent_id: "prj", status: "active", context_only: true, focus_target: true },
    { id: "qb", type: "Question", parent_id: "b", status: "active", context_only: true },
  ], edges: [] }, tasks: [{ id: "a" }], source_evidence: [] };
  const input = activeReorganizationInput(raw);
  const byId = Object.fromEntries(input.graph.nodes.map(n => [n.id, n]));
  assert.equal(byId.b?.context_only, true);
  assert.equal(byId.qb, undefined, "other Tasks' cards are not sent");
  assert.equal(byId.qa.context_only, undefined);
  assert.deepEqual(input.tasks.map(t => t.id), ["a"]);
});
