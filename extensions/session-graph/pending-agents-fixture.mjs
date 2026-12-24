import { emptyGraph, createUserNode } from "./graph-core.js";

export function pendingAgentsFixture(now = Date.now()) {
  let graph = emptyGraph();
  for (const [id, tier] of [["TEST_ONLY_high", "high"], ["TEST_ONLY_medium", "medium"]]) {
    const made = createUserNode(graph, { type: "Task", title: `TEST ONLY ${tier}` });
    graph = made.graph;
    const node = graph.nodes[made.nodeId];
    delete graph.nodes[made.nodeId];
    node.id = id; node.user.priority = tier;
    graph.nodes[id] = node;
  }
  graph.priority = { orderedTaskIds: ["TEST_ONLY_high", "TEST_ONLY_medium"],
    items: { TEST_ONLY_high: { importanceTier: "high" }, TEST_ONLY_medium: { importanceTier: "medium" } } };
  graph.tabToConversation = { "-100": "TEST_ONLY_web" };
  graph.bindings.TEST_ONLY_web = { taskId: "TEST_ONLY_medium" };
  graph.replyChecks = { TEST_ONLY_web: { conversationId: "TEST_ONLY_web", messageId: "TEST_ONLY_reply",
    conversationTitle: "TEST ONLY GPT", conversationUrl: "https://chatgpt.com/c/TEST_ONLY_web",
    completedAt: now - 1000, dismissed: false } };
  graph.agentSessions = {};
  for (const [i, state] of ["blocked", "done", "working", "idle"].entries()) {
    const id = `herdr:TEST_ONLY_${state}`;
    graph.agentSessions[id] = { id, agent: i % 2 ? "claude" : "codex", state,
      title: `TEST ONLY ${state} 未绑定任务`, paneId: `TEST_ONLY:p${i}`, terminalId: `TEST_ONLY_term${i}`,
      sessionId: `TEST_ONLY_session${i}`, open: true, observedAt: now, sidebarStateAt: now - i * 100,
      hasTask: false, lastAnswerId: "TEST_ONLY_answer" };
  }
  graph.bindings["herdr:TEST_ONLY_blocked"] = { taskId: "TEST_ONLY_high" };
  // Presence survives an accepted task, no transcript task and even a body-read error.
  graph.nodes.TEST_ONLY_high.user.accepted = true;
  graph.agentSessions["herdr:TEST_ONLY_working"].sourceError = "TEST ONLY transcript unavailable";
  for (const [suffix, extra] of Object.entries({
    parked: { agent: "parked-codex" }, parkedToken: { tokens: { session_parked: "true" } },
    dormant: { dormant: true }, closed: { open: false },
    sessionClosed: { sessionClosed: true }, stale: { observedAt: now - 90001 }, maki: { agent: "maki" },
    unknown: { state: "unknown" },
  })) {
    const id = `herdr:TEST_ONLY_${suffix}`;
    graph.agentSessions[id] = { ...graph.agentSessions["herdr:TEST_ONLY_idle"], id, ...extra };
  }
  return graph;
}
