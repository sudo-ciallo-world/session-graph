import { effectiveMessageRefs } from "./graph-core.js";

// Navigation identity only. Never derive an Agent target from a title or parent.
// The Agent kind rides along so a renderer can name the source; the backend
// only ever reads `target` for the jump itself.
export function sessionFocusTarget(session) {
  if (!session) return { enabled: false, reason: "未找到对应 Agent 会话" };
  const agent = String(session.agent || "").replace(/^parked-/, "").toLowerCase();
  const focus = sessionFocusCore(session);
  return agent ? { ...focus, agent } : focus;
}

function sessionFocusCore(session) {
  if (session.open === false || session.sessionClosed)
    return { enabled: false, reason: "Agent 会话已关闭" };
  if (session.dormant) return { enabled: false, reason: "Agent 已休眠，请先在 Herdr 手动唤醒" };
  const target = Object.fromEntries(["paneId", "sessionId", "terminalId"]
    .filter(key => typeof session[key] === "string" && session[key]).map(key => [key, session[key]]));
  if (!target.sessionId && !(target.paneId && target.terminalId))
    return { enabled: false, reason: "缺少会话身份，无法安全定位 Agent" };
  return { enabled: true, reason: "", target };
}

// Binding ids per task in one pass. Pages that render many cards build it once
// per render and pass the task's entry instead of rescanning every binding.
export function taskBindingIndex(graph) {
  const index = new Map();
  for (const [id, binding] of Object.entries(graph?.bindings || {})) {
    if (!binding.taskId) continue;
    if (!index.has(binding.taskId)) index.set(binding.taskId, []);
    index.get(binding.taskId).push(id);
  }
  return index;
}

export function nodeFocusTarget(graph, nodeId, bindingIds) {
  if (!nodeId) return null;
  const node = graph?.nodes?.[nodeId];
  const ids = new Set(bindingIds ?? Object.entries(graph?.bindings || {})
    .filter(([, binding]) => binding.taskId === nodeId).map(([id]) => id));
  for (const ref of node ? effectiveMessageRefs(node) : [])
    if (graph?.agentSessions?.[ref.conversationId]) ids.add(ref.conversationId);
  const sessions = [...ids].map(id => graph?.agentSessions?.[id]).filter(Boolean);
  const live = sessions.filter(s => s.open !== false && !s.dormant);
  if (live.length > 1) return { enabled: false, reason: "任务对应多个 Agent 会话，请从执行队列选择具体会话" };
  if (live.length === 1) return sessionFocusTarget(live[0]);
  if (sessions.length) return sessionFocusTarget(sessions[0]);
  return node?.createdBy === "herdr" || ids.size && [...ids].some(id => id.startsWith("herdr:"))
    ? sessionFocusTarget(null) : null;
}

export function agentFocusByNode(graph) {
  const bindings = taskBindingIndex(graph);
  return Object.fromEntries(Object.keys(graph?.nodes || {})
    .map(id => [id, nodeFocusTarget(graph, id, bindings.get(id) || [])]).filter(([, target]) => target));
}
