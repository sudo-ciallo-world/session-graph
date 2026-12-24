import assert from "node:assert/strict";
import { emptyGraph, createUserNode, effectiveTitle } from "./graph-core.js";
import { importLocalTasks } from "./local-task-import.js";
import { buildFocusFlowContext } from "./focusflow-handoff.js";

let graph = emptyGraph();
const task = { id: "sg:test", node_id: "desktop:TEST-ONLY", title: "TEST ONLY old", desktop_created: true };
graph = importLocalTasks(graph, [task]).graph;
const node = graph.nodes[task.node_id];
node.user.parentId = "TEST ONLY manual parent";
node.user.order = 9;
assert.ok(importLocalTasks(graph, [{ ...task, title: "TEST ONLY new", desktop_title_edited: true }]).changed);
assert.equal(effectiveTitle(node), "TEST ONLY new");
assert.equal(node.user.parentId, "TEST ONLY manual parent");
assert.equal(node.user.order, 9);
assert.equal(importLocalTasks(graph, [{ ...task, title: "TEST ONLY new", desktop_title_edited: true }]).changed, false);

graph = emptyGraph();
function add(type, title, parentId, status = "normal") {
  const result = createUserNode(graph, { type, title, parentId, status });
  graph = result.graph;
  return result.nodeId;
}
const root = add("Task", "TEST ONLY root", null);
const question = add("Question", "TEST ONLY question?", root, "resolved");
const decision = add("Decision", "TEST ONLY decision", question, "resolved");
const next = add("NextAction", "TEST ONLY next", decision);
const context = buildFocusFlowContext(graph, root);
assert.equal(context.nodes.find(n => n.id === next)?.parent_id, decision);
assert.equal(context.nodes.find(n => n.id === decision)?.parent_id, question);
console.log("PASS: title sync preserves structure; resolved evidence retains open NextAction");
