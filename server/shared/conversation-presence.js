// A native Agent session remains open independently of its result-viewer tabs.
export function agentConversationIds(graph, { dormant = false } = {}) {
  return Object.values(graph?.agentSessions || {}).filter(session =>
    session.open !== false && session.hasTask !== false && (dormant || !session.dormant)).map(session => session.id);
}
export function openSourceConversationIds(graph, { dormant = false } = {}) {
  return new Set([...Object.values(graph?.tabToConversation || {}), ...agentConversationIds(graph, { dormant })]);
}
export function agentResultCompleted(session, now = Date.now()) {
  return Boolean(session && session.open !== false && !session.dormant &&
    session.observedAt && now - session.observedAt <= 90000 && !session.sourceError &&
    ["done", "idle"].includes(session.state) && session.lastAnswerId);
}
export function sourceSyncLabel(graph, openTabs) {
  const agents = agentConversationIds(graph).length;
  return [openTabs ? `${openTabs} 个网页对话标签页` : "", agents ? `${agents} 个 Agent 会话` : ""]
    .filter(Boolean).join(" · ");
}
export function agentViewerConversationId(value, extensionBase) {
  try {
    const url = new URL(value), base = new URL(extensionBase);
    const id = url.searchParams.get("conversation");
    return url.protocol === base.protocol && url.host === base.host &&
      url.pathname === "/agent-session.html" && id?.startsWith("herdr:") ? id : null;
  } catch { return null; }
}
