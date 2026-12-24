import test from "node:test";
import assert from "node:assert/strict";
import { emptyGraph, openConversationNodeIds } from "./graph-core.js";
import { hydrateAgentSession, agentTaskTitle, isAgentTaskMessage, reconcileAgentPresence } from "./herdr-source.js";
import { inactiveAgentNodeIds, taskPresentation } from "./task-presentation.js";

const source = { id: "herdr:claude:TEST_ONLY", agent: "claude", title: "claude",
  paneId: "TEST:p1", sessionId: "TEST_ONLY_SESSION", observedAt: 1, state: "idle" };
test("generic agent titles use real requests and ignore local commands", () => {
  const messages = [
    { id: "cmd", role: "user", text: "<command-name>/clear</command-name>" },
    { id: "skill", role: "user", text: "Base directory for this skill: TEST ONLY" },
    { id: "hi", role: "user", text: "hi" },
    { id: "task", role: "user", text: "审查本地 Excel 并选择三个可行项目" },
  ];
  assert.equal(isAgentTaskMessage(messages[0]), false);
  assert.equal(agentTaskTitle(source, messages), messages[3].text);
  const graph = emptyGraph();
  const { nodeId } = hydrateAgentSession(graph, source, messages, { complete: true });
  graph.nodes[nodeId].auto.title = "claude";
  graph.nodes[nodeId].auto.agentContentIntegrated = true;
  graph.nodes[nodeId].user.title = "我的标题";
  hydrateAgentSession(graph, source, messages, { complete: true });
  assert.equal(graph.nodes[nodeId].auto.title, messages[3].text);
  assert.equal(graph.nodes[nodeId].user.title, "我的标题");
  const detail = taskPresentation(graph).get(nodeId).agents[0];
  assert.equal(detail.label, source.title);
  assert.equal(detail.agent, "claude");
  assert.doesNotMatch(detail.title, /TEST:p1|TEST_ONLY_SESSION/);
});
test("source labels follow Herdr's title independently of the task title", () => {
  const graph = emptyGraph();
  const { nodeId } = hydrateAgentSession(graph, { ...source, title: "会话标题示例" },
    [{ id: "u", role: "user", text: "task" }]);
  graph.nodes[nodeId].user.title = "手工任务名";
  assert.equal(taskPresentation(graph).get(nodeId).agents[0].label, "会话标题示例");
  graph.agentSessions[source.id].title = "新的 Herdr 第二行标题";
  assert.equal(taskPresentation(graph).get(nodeId).agents[0].label, "新的 Herdr 第二行标题");
  assert.equal(graph.nodes[nodeId].user.title, "手工任务名");
});
test("legacy command-only agent tasks disappear without deleting their data", () => {
  const graph = emptyGraph();
  const messages = [{ id: "cmd", role: "user", text: "<command-name>/clear</command-name>" }];
  const { nodeId } = hydrateAgentSession(graph, source, [{ id: "old", role: "user", text: "old" }]);
  graph.nodes[nodeId].user.order = 10;
  hydrateAgentSession(graph, source, messages, { complete: true });
  assert.equal(graph.agentSessions[source.id].hasTask, false);
  assert.ok(inactiveAgentNodeIds(graph).has(nodeId));
  assert.equal(graph.nodes[nodeId].user.order, 10);
});
test("sleeping and closed branches disappear, shared Inbox work and other agents remain", () => {
  const graph = emptyGraph();
  const { nodeId } = hydrateAgentSession(graph, source, [{ id: "u", role: "user", text: "real task" }]);
  graph.nodes.child = { id: "child", type: "Step", auto: { parentId: nodeId }, user: {} };
  graph.agentSessions[source.id].dormant = true;
  assert.deepEqual([...inactiveAgentNodeIds(graph)].sort(), ["child", nodeId].sort());
  graph.agentSessions[source.id].dormant = false;
  assert.equal(inactiveAgentNodeIds(graph).size, 0);
  graph.agentSessions[source.id].open = false;
  assert.equal(inactiveAgentNodeIds(graph).size, 2);
  graph.bindings["ctg-inbox"] = { taskId: nodeId };
  assert.equal(inactiveAgentNodeIds(graph).size, 0);
  delete graph.bindings["ctg-inbox"];
  const active = { ...source, id: "herdr:codex:LIVE", open: true };
  graph.agentSessions[active.id] = active;
  graph.bindings[active.id] = { taskId: nodeId };
  assert.equal(inactiveAgentNodeIds(graph).size, 0);
});

test("newly observed closure accepts non-waiting work; a new user turn gets its own task", () => {
  const graph = emptyGraph();
  const first = { id: "u1", role: "user", text: "修复任务" };
  const { nodeId } = hydrateAgentSession(graph, source, [first]);
  graph.nodes[nodeId].user.title = "保留人工标题";
  reconcileAgentPresence(graph, [source], 1);
  reconcileAgentPresence(graph, [], 2);
  assert.equal(graph.nodes[nodeId].user.completionReason, "agent_session_closed");
  const result = hydrateAgentSession(graph, { ...source, observedAt: 3, state: "idle" },
    [first, { id: "u2", role: "user", text: "继续修复" }]);
  assert.notEqual(result.nodeId, nodeId);
  assert.equal(Object.keys(graph.nodes).length, 2);
  assert.equal(graph.nodes[nodeId].user.title, "保留人工标题");
  assert.equal(graph.nodes[nodeId].user.accepted, true);
  assert.ok(openConversationNodeIds(graph).has(result.nodeId));
  assert.equal(inactiveAgentNodeIds(graph).has(result.nodeId), false);
});

test("current scope hides superseded wrappers, not real subtasks or another same-title session", () => {
  const graph = emptyGraph(), messages = [{ id: "u", role: "user", text: "same title" }];
  const { nodeId } = hydrateAgentSession(graph, source, messages);
  graph.nodes.old = structuredClone(graph.nodes[nodeId]);
  graph.nodes.old.id = "old"; graph.nodes.old.user.status = "resolved";
  graph.nodes.oldChild = { id: "oldChild", type: "Question",
    auto: { parentId: "old", messageRefs: [{ conversationId: source.id, messageId: "u" }] }, user: {} };
  graph.nodes.oldConclusion = { id: "oldConclusion", type: "Conclusion",
    auto: { parentId: "oldChild", messageRefs: [{ conversationId: source.id, messageId: "u" }] }, user: {} };
  graph.nodes.child = { id: "child", type: "Task", source: { createdBy: "herdr", conversationId: source.id },
    auto: { parentId: nodeId, messageRefs: [{ conversationId: source.id, messageId: "u" }] }, user: {} };
  const second = hydrateAgentSession(graph, { ...source, id: "herdr:claude:SECOND" }, messages).nodeId;
  const ids = openConversationNodeIds(graph);
  assert.ok(ids.has(nodeId)); assert.ok(ids.has(second)); assert.ok(ids.has("child"));
  assert.ok(!ids.has("old")); assert.ok(!ids.has("oldChild"));
  assert.ok(!ids.has("oldConclusion"));
  assert.ok(graph.nodes.old);
  graph.nodes.old.user.status = "normal";
  graph.bindings["ctg-inbox"] = { taskId: "old" };
  assert.ok(openConversationNodeIds(graph).has("old"));
});
test("a genuinely shared historical child keeps its parent chain instead of floating", () => {
  const graph = emptyGraph();
  const { nodeId } = hydrateAgentSession(graph, source, [{ id: "u", role: "user", text: "task" }]);
  graph.nodes.old = { ...structuredClone(graph.nodes[nodeId]), id: "old" };
  graph.nodes.question = { id: "question", type: "Question", auto: {
    parentId: "old", messageRefs: [{ conversationId: source.id, messageId: "u" }] }, user: {} };
  graph.nodes.shared = { id: "shared", type: "Conclusion", auto: {
    parentId: "question", messageRefs: [{ conversationId: "live-web", messageId: "answer" }] }, user: {} };
  graph.tabToConversation = { 1: "live-web" };
  const ids = openConversationNodeIds(graph);
  for (const id of ["old", "question", "shared", nodeId]) assert.ok(ids.has(id), id);
  assert.equal(graph.nodes.shared.auto.parentId, "question");
});
