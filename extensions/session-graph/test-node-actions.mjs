import test from "node:test";
import assert from "node:assert/strict";
import { acceptanceChanges, updateAcceptance, revealPath } from "./acceptance-core.js";
import { canDropNode } from "./node-drag.js";
function fixture() {
  const node = (id, parentId) => ({ id, type: "Task", auto: { parentId }, user: {} });
  return { nodes: { a: node("a", null), b: node("b", "a"), c: node("c", "b"), d: node("d", "a") }, view: {} };
}
test("accept only its subtree, undo does not clear unrelated auto-collapse", () => {
  const graph = fixture();
  const result = updateAcceptance(graph, [{ nodeId: "b", accepted: true }], { autoCollapsed: ["d"] }, 10);
  assert.deepEqual(new Set(result.autoCollapsed), new Set(["b", "c", "d"]));
  assert.equal(result.owners.d, undefined);
  assert.equal(graph.nodes.b.user.acceptedAt, 10);
  const undo = updateAcceptance(graph, result.undo, { autoCollapsed: result.autoCollapsed, owners: result.owners });
  assert.deepEqual(undo.autoCollapsed, ["d"]);
});
test("restore a child cancels the accepted ancestor and expands the path", () => {
  const graph = fixture();
  updateAcceptance(graph, [{ nodeId: "a", accepted: true }, { nodeId: "b", accepted: true }]);
  const changes = acceptanceChanges(graph, ["c"], false, true);
  assert.deepEqual(new Set(changes.map(c => c.nodeId)), new Set(["c", "a", "b"]));
  updateAcceptance(graph, changes);
  const reveal = revealPath(graph, "c", ["a", "b", "d"], ["a", "c", "d"]);
  assert.deepEqual(reveal.collapsed, ["d"]);
  assert.deepEqual(reveal.autoCollapsed, ["d"]);
  assert.equal(graph.view.userFocusNodeId, "c");
});
test("malformed batch changes nothing", () => {
  const graph = fixture();
  assert.throws(() => updateAcceptance(graph, [{ nodeId: "a", accepted: true }, { nodeId: "missing", accepted: false }]));
  assert.equal(graph.nodes.a.user.accepted, undefined);
});
test("drag rejects cycles but supports reparenting and sibling reordering", () => {
  const graph = fixture();
  assert.equal(canDropNode(graph, "a", "c", "inside"), false);
  assert.equal(canDropNode(graph, "b", "c", "after"), false);
  assert.equal(canDropNode(graph, "c", "d", "inside"), true);
  assert.equal(canDropNode(graph, "b", "d", "before"), true);
  assert.equal(canDropNode(graph, "a", "a", "inside"), false);
});
