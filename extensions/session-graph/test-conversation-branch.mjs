import assert from "node:assert/strict";
import { conversationBranch, emptyGraph, patchUserNode } from "./graph-core.js";

const graph = emptyGraph();
const node = (id, type, parentId, conversationId) => ({
  id, type, source: {}, user: {},
  auto: { title: id, parentId, order: 0, status: "normal",
    messageRefs: [{ conversationId, messageId: id }] },
});
graph.nodes = {
  project: node("project", "Project", null, "page-a"),
  task: node("task", "Task", "project", "page-a"),
  branch: node("branch", "Branch", "task", "page-a"),
  leaf: node("leaf", "NextAction", "branch", "page-a"),
  other: node("other", "Task", null, "page-b"),
};
graph.bindings["page-a"] = { projectId: "project", taskId: "task", branchId: "branch" };
graph.view.userFocusNodeId = "other";
graph.now.activeTaskId = "other";
graph.priority.orderedTaskIds = ["other"];
const before = JSON.stringify(graph);
assert.deepEqual(conversationBranch(graph, "page-a"), { focus: graph.nodes.branch, task: graph.nodes.task });
assert.equal(JSON.stringify(graph), before, "page selection never changes focus, priority or tree");
patchUserNode(graph, "task", { waiting: true });
assert.equal(conversationBranch(graph, "page-a").focus.id, "branch", "waiting pages remain directly visible");
graph.nodes.branch.user.parentId = "other";
assert.equal(conversationBranch(graph, "page-a").task.id, "other", "wait target follows actual manual ancestry");
delete graph.nodes.branch.user.parentId;
patchUserNode(graph, "task", { accepted: true });
assert.equal(conversationBranch(graph, "page-a").focus, null, "accepted ancestry stays completed");
patchUserNode(graph, "task", { accepted: false });
delete graph.bindings["page-a"];
assert.equal(conversationBranch(graph, "page-a").focus.id, "leaf", "unbound conversations use their own source refs");
assert.equal(conversationBranch(graph, "page-b").task.id, "other");
assert.deepEqual(conversationBranch(graph, "unknown"), { focus: null, task: null });
assert.deepEqual(conversationBranch(graph, null), { focus: null, task: null }, "new chats never borrow global focus");
graph.bindings["project-page"] = { projectId: "project" };
assert.equal(conversationBranch(graph, "project-page").task.id, "project", "project-only pages retain a waiting entry");
console.log("conversation branch selection and wait target checks passed");
