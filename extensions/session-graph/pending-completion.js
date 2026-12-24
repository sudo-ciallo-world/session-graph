import { pendingSourceFields } from "./pending-source.js";

// Source disappearance is not completion: require manual acceptance and closure.
export function acceptedClosedItems(graph, openWebIds = null) {
  const completed = new Map();
  const nodeFor = id => graph.nodes?.[id] || graph.pendingCompletionNodes?.[id];
  // User rule 2026-11-17: an Agent close that auto-accepts its task (with v2 closure evidence) counts too.
  const autoClosed = node => node.user.completionReason === "agent_session_closed" &&
    node.user.agentCloseEvidence?.version === 2 && Number(node.user.acceptedAt) > 0;
  const acceptedAt = node => Number(node.user.manualCompletedAt) > 0 ? Number(node.user.manualCompletedAt) :
    autoClosed(node) ? Number(node.user.acceptedAt) : 0;
  const accepted = node => node?.user?.accepted === true && acceptedAt(node) > 0;
  const add = (key, node, closedAt = 0) => completed.set(key,
    { key, accepted: true, closed: true, acceptedAt: acceptedAt(node),
      closedAt: Number(closedAt) || 0 });
  const sessionKey = (id, session) => {
    const agent = pendingSourceFields({ sourceKind: "agent", agent: session.agent }).agentKind;
    return session.sessionId ? `agent:session:${agent}:${session.sessionId}` :
      session.paneId && session.terminalId ? `agent:pane:${agent}:${session.paneId}:${session.terminalId}` :
        `conv:${id}`;
  };
  const openSessions = new Set(Object.entries(graph.agentSessions || {})
    .filter(([, session]) => session.open !== false && session.sessionClosed !== true)
    .map(([id, session]) => sessionKey(id, session)));
  for (const [id, session] of Object.entries(graph.agentSessions || {})) {
    const node = nodeFor(graph.bindings?.[id]?.taskId);
    const evidence = session.closureEvidence;
    const confirmed = evidence?.version === 2 && evidence.conversationId === id &&
      ["observed-transition", "explicit-close"].includes(evidence.kind);
    if (!accepted(node) || session.dormant ||
        !(session.sessionClosed === true || confirmed && session.open === false && Number(session.closedAt) > 0)) continue;
    const key = sessionKey(id, session);
    if (!openSessions.has(key)) add(key, node, session.closedAt);
  }
  // Includes discarded/sleeping tabs; only a real tab inventory proves closure.
  if (openWebIds) for (const [id, reply] of Object.entries(graph.replyChecks || {})) {
    if (id === "ctg-inbox" || graph.agentSessions?.[id] || openWebIds.has(id)) continue;
    const node = nodeFor(graph.bindings?.[id]?.taskId || reply.taskId);
    if (accepted(node)) add(`conv:${id}`, node);
  }
  for (const node of Object.values(graph.pendingCompletionNodes || graph.nodes || {})) {
    if (node.source?.createdBy === "desktop" && node.id.startsWith("desktop:") &&
        accepted(node) && node.user.status === "resolved") add(`conv:${node.id}`, node);
  }
  return [...completed.values()].sort((a, b) =>
    Math.max(b.acceptedAt, b.closedAt) - Math.max(a.acceptedAt, a.closedAt)).slice(0, 2000);
}
