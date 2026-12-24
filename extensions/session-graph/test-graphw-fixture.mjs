export function graphFixture(count = 4300, targetBytes = 25 * 1024 * 1024) {
  const graph = { version: 3, nodes: {}, edges: {}, conversationIds: [], bindings: {},
    tabToConversation: {}, replyChecks: {}, agentSessions: {}, view: {}, now: {},
    semantic: { metrics: { lastStartedAt: 1, intervalCount: 1, totalCalls: 1, activeCalls: 0 } },
    priority: { items: {}, pendingTaskIds: [], orderedTaskIds: [], excludedTaskIds: [] },
    reorganization: { countedAssistantMessageIds: {}, replyCount: 0, retryThreshold: 15,
      pendingThreshold: 15, lastScheduledThreshold: 0, currentBatch: null },
    consoleReviewReceipts: {} };
  let seed = 123456;
  const noise = () => {
    let value = "";
    for (let j = 0; j < 96; j++) { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      value += String.fromCharCode(33 + seed % 80); }
    return value;
  };
  for (let i = 0; i < count; i++) {
    const id = "TEST_ONLY_" + i;
    graph.nodes[id] = { id, type: "Task", source: { text: noise(), createdBy: "user" },
      auto: { title: "TEST ONLY task " + i, messageRefs: [], updatedAt: 1 },
      user: { lockedFields: {}, messageRefs: [], parentId: null, order: i } };
    for (let edge = 0; edge < 8; edge++) graph.edges[id + "_" + edge] = {
      id: id + "_" + edge, from: id, to: "TEST_ONLY_" + ((i + edge + 1) % count),
      type: "related", user: { note: "TEST ONLY relation" } };
    graph.replyChecks["TEST_ONLY_CONVERSATION_" + i] = { conversationId: "TEST_ONLY_CONVERSATION_" + i,
      messageId: "TEST_ONLY_REPLY_" + i, taskId: id, completedAt: 1, dismissed: false };
    graph.reorganization.countedAssistantMessageIds["TEST_ONLY_REPLY_" + i] = true;
    graph.tabToConversation[i + 1] = "TEST_ONLY_CONVERSATION_" + i;
    graph.bindings["TEST_ONLY_CONVERSATION_" + i] = { taskId: id };
    graph.conversationIds.push("TEST_ONLY_CONVERSATION_" + i);
  }
  const missing = Math.max(0, targetBytes - JSON.stringify(graph).length);
  const fill = " TEST ONLY synthetic context. ".repeat(Math.ceil(missing / count / 30) + 1)
    .slice(0, Math.floor(missing / count));
  for (const node of Object.values(graph.nodes)) node.source.text += fill;
  return graph;
}
