import assert from "node:assert/strict";
import test from "node:test";
import { emptyGraph } from "./graph-core.js";
import { currentTaskRows } from "./inbox-task.js";
import { waitingPresentation, taskPresentation, inactiveAgentNodeIds } from "./task-presentation.js";

export function fixture() {
  const graph = emptyGraph();
  const add = (id, type, parentId = null, user = {}) => {
    graph.nodes[id] = { id, type, source: {}, user,
      auto: { title: `TEST ONLY ${id}`, parentId, status: "normal", messageRefs: [] } };
  };
  add("project", "Project");
  add("waiting", "Task", "project", { waiting: true });
  add("child", "Task", "waiting");
  add("active", "Task", "project");
  add("waitingProject", "Project");
  add("onlyWaiting", "Task", "waitingProject", { waiting: true });
  return graph;
}

test("current work excludes waiting tasks and all their descendants", () => {
  const graph = fixture();
  const rows = currentTaskRows(graph, new Set(Object.keys(graph.nodes)));
  assert.deepEqual(rows.map(row => row.id), ["active"]);
});

test("waiting-only projects move together; a mixed project keeps its active branch", () => {
  const graph = fixture(), before = JSON.stringify(graph);
  const { roots, scope } = waitingPresentation(graph);
  assert.deepEqual([...roots].sort(), ["waiting", "waitingProject"]);
  assert.ok(scope.has("child"));
  assert.ok(scope.has("onlyWaiting"));
  assert.ok(!scope.has("project"));
  assert.ok(!scope.has("active"));
  assert.equal(JSON.stringify(graph), before, "presentation never reparents user structure");
});

test("source labels use actual refs and bindings, not the Inbox projection's shared ancestors", () => {
  const graph = fixture();
  graph.nodes.active.auto.messageRefs = [{ conversationId: "web-session", messageId: "reply" }];
  graph.nodes.waiting.auto.messageRefs = [{ conversationId: "ctg-inbox", messageId: "capture" }];
  graph.bindings["herdr:TEST_ONLY"] = { taskId: "onlyWaiting" };
  graph.agentSessions = { "herdr:TEST_ONLY": { id: "herdr:TEST_ONLY", open: true, title: "TEST ONLY" } };
  graph.tabToConversation = { 1: "web-session" };
  graph.nodes.child.source.createdBy = "user";
  graph.priority.items.active = { importanceTier: "high", priorityLayer: "P1", urgencyTier: "high" };
  graph.priority.orderedTaskIds = ["active"];
  const rows = taskPresentation(graph);
  assert.deepEqual(rows.get("active").sources, ["GPT 网页"]);
  assert.deepEqual(rows.get("waiting").sources, []);
  assert.equal(rows.get("waiting").provenance, "收件箱");
  assert.equal(rows.get("onlyWaiting").agents.length, 1);
  assert.equal(rows.get("child").provenance, "手动创建");
  assert.equal(rows.get("active").tier, "high");
  assert.equal(rows.get("active").rank, 1);
  graph.nodes.active.user.priority = "low";
  assert.equal(taskPresentation(graph).get("active").tier, "low");
});

test("project cards summarize the strongest eligible descendant without crossing waiting scope", () => {
  const graph = fixture();
  graph.priority.items.active = { importanceTier: "medium", priorityLayer: "P2" };
  graph.priority.items.waiting = { importanceTier: "high", priorityLayer: "P0" };
  graph.priority.items.onlyWaiting = { importanceTier: "low", priorityLayer: "P4" };
  graph.priority.orderedTaskIds = ["waiting", "active", "onlyWaiting"];
  const before = JSON.stringify(graph);
  const rows = taskPresentation(graph);
  assert.equal(rows.get("project").tier, "medium", "waiting high priority must not color the current project");
  assert.equal(rows.get("project").prioritySourceId, "active");
  assert.equal(rows.get("project").rank, 2);
  assert.equal(rows.get("waitingProject").tier, "low");
  assert.equal(JSON.stringify(graph), before);
  graph.nodes.project.user.priority = "high";
  assert.equal(taskPresentation(graph).get("project").tier, "high", "manual project priority wins");
  assert.equal(taskPresentation(graph).get("project").prioritySourceId, "project");
});

test("project aggregation ignores accepted and excluded tasks and respects nested manual parents", () => {
  const graph = fixture();
  graph.nodes.extra = { id: "extra", type: "Task", user: {}, auto: { parentId: "project" } };
  graph.nodes.nested = { id: "nested", type: "Project", user: {}, auto: { parentId: "project" } };
  graph.nodes.active.user.parentId = "nested";
  graph.priority.items.active = { aiImportanceTier: "low" };
  graph.priority.items.extra = { importanceTier: "high" };
  assert.equal(taskPresentation(graph).get("project").tier, "high");
  graph.nodes.extra.user.accepted = true;
  assert.equal(taskPresentation(graph).get("project").tier, "low");
  assert.equal(taskPresentation(graph).get("nested").tier, "low");
  graph.nodes.extra.user.accepted = false;
  graph.priority.excludedTaskIds = ["extra"];
  assert.equal(taskPresentation(graph).get("project").tier, "low");
  graph.nodes.active.user.deleted = true;
  assert.equal(taskPresentation(graph).get("project").tier, "", "unrated project must not get an invented rating");
});

test("closed pages and parked Agents never hide work that is still waiting", () => {
  const graph = fixture();
  // A waiting task set after an execution, from a web page that is now closed.
  graph.nodes.waiting.user.executionPhase = "completed";
  graph.nodes.waiting.auto.messageRefs = [{ conversationId: "closed-web", messageId: "m1" }];
  // A waiting task bound to a parked local Agent.
  graph.agentSessions = { "herdr:parked": { id: "herdr:parked", open: true, dormant: true } };
  graph.bindings = { "herdr:parked": { taskId: "onlyWaiting" } };
  // An ordinary task whose page is closed still disappears.
  graph.nodes.active.auto.messageRefs = [{ conversationId: "closed-web", messageId: "m2" }];
  const inactive = inactiveAgentNodeIds(graph);
  assert.ok(!inactive.has("waiting"));
  assert.ok(!inactive.has("child"));
  assert.ok(!inactive.has("onlyWaiting"));
  assert.ok(inactive.has("active"));
});
