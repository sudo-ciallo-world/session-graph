import { emptyGraph, createUserNode } from "./graph-core.js";

export function pendingFixture({ completedAgents = false, now = Date.now() } = {}) {
  let graph = emptyGraph();
  const sources = [
    ["TEST_ONLY_GPT", "", "GPT 网页", "high"],
    ["claude:TEST_ONLY_CLAUDE", "", "Claude 网页", "medium"],
    ["herdr:TEST_ONLY_CLAUDE_CODE", "claude", "Claude Code", "low"],
    ["herdr:TEST_ONLY_CODEX", "codex", "Codex", "high"],
  ];
  graph.agentSessions = {};
  graph.replyChecks = {};
  for (const [index, [id, agent, label, priority]] of sources.entries()) {
    const created = createUserNode(graph, { type: "Task", title: `TEST ONLY · ${label} 来源核对` });
    graph = created.graph;
    const nodeId = created.nodeId;
    graph.nodes[nodeId].user.userPriority = priority;
    graph.priority.orderedTaskIds.push(nodeId);
    graph.priority.items[nodeId] = { importanceTier: priority };
    graph.bindings[id] = { taskId: nodeId };
    graph.conversationIds.push(id);
    graph.replyChecks[id] = { conversationId: id, taskId: nodeId, messageId: "TEST_ONLY_ANSWER",
      completedAt: now, dismissed: false, preview: "TEST ONLY · 核对来源标识、标题和成果预览。" };
    if (agent) graph.agentSessions[id] = { id, agent, open: true, dormant: false,
      observedAt: now, state: completedAgents ? "done" : index === 2 ? "blocked" : "working",
      lastAnswerId: "TEST_ONLY_ANSWER", lastUserId: "TEST_ONLY_USER" };
    else graph.tabToConversation[index + 900000] = id;
  }
  return graph;
}
