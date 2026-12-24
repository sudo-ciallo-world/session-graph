import { effectiveMessageRefs, effectiveParentId, effectiveStatus, isNodeHidden, deleteUserNode } from "./graph-core.js";
import { dismissReplyCheck, suspendReplyChecks } from "./reply-checks.js";
import { closeConversationTasks } from "./task-lifecycle.js";
import { openSourceConversationIds } from "./conversation-presence.js";
import { sameJsonContent } from "./json-content.js";
import { excludedMessageRefKeys, messageRefKey } from "./message-ref-policy.js";

export const AGENT_SETTINGS_KEY = "ctg:herdr-sources:v1";
export const isAgentConversation = id => typeof id === "string" && id.startsWith("herdr:");

// Panes another agent dispatched (Herdr token spawned_by) are the parent's helpers: the user
// tracks the parent only, so a child's content never enters the graph or FocusFlow.
export const isChildAgentSession = session => Boolean(session?.parentSessionId);
export function childAgentConversationIds(graph, liveChildIds = []) {
  const ids = new Set(liveChildIds);
  for (const session of Object.values(graph?.agentSessions || {}))
    if (isChildAgentSession(session)) ids.add(session.id);
  return ids;
}
export function hasChildAgentTraces(graph, childIds) {
  for (const id of childIds)
    if (graph.agentSessions?.[id] || graph.bindings?.[id] || graph.conversationIds?.includes(id)) return true;
  return false;
}
// Drops child sessions and their evidence links. Open cards whose every source message came
// from a child are deleted (children promoted, like a manual delete); closed history stays.
export function purgeChildAgentSessions(graph, childIds, now = Date.now()) {
  const removed = [], deleted = [];
  let stripped = 0;
  if (!childIds.size) return { removed, deleted, stripped };
  for (const id of childIds) {
    const had = Boolean(graph.agentSessions?.[id] || graph.bindings?.[id] || graph.conversationIds?.includes(id));
    if (graph.agentSessions) delete graph.agentSessions[id];
    if (graph.bindings) delete graph.bindings[id];
    if (graph.replyChecks) delete graph.replyChecks[id];
    if (had) removed.push(id);
  }
  graph.conversationIds = (graph.conversationIds || []).filter(id => !childIds.has(id));
  const fromChild = ref => childIds.has(ref?.conversationId);
  const doomed = [];
  for (const node of Object.values(graph.nodes || {})) {
    const refs = effectiveMessageRefs(node);
    const createdByChild = node.source?.createdBy === "herdr" && childIds.has(node.source.conversationId);
    if (!refs.some(fromChild) && (!createdByChild || isNodeHidden(node))) continue;
    const childOnly = createdByChild || refs.every(fromChild);
    stripped++;
    for (const owner of [node.auto, node.user])
      if (Array.isArray(owner?.messageRefs)) owner.messageRefs = owner.messageRefs.filter(ref => !fromChild(ref));
    const closed = node.user?.accepted || effectiveStatus(node) === "resolved";
    if (childOnly && !closed && !isNodeHidden(node)) doomed.push(node.id);
    else if (node.auto) node.auto.updatedAt = now;
  }
  for (const id of doomed) {
    if (!graph.nodes[id] || isNodeHidden(graph.nodes[id])) continue;
    deleteUserNode(graph, id);
    graph.nodes[id].user.deletedReason = "herdr_child_agent";
    deleted.push(id);
  }
  return { removed, deleted, stripped };
}

// Automatic source fields never overwrite user names, parents, order, waiting or acceptance.
export function isAgentTaskMessage(message) {
  return message.role === "user" && Boolean(String(message.text || "").trim()) &&
    !/^\s*(?:# AGENTS\.md instructions\b|<environment_context>|<INSTRUCTIONS>|<permissions instructions>|<turn_aborted>|<local-command-(?:caveat|stdout)>|<command-name>|Base directory for this skill:)/i.test(message.text);
}
const genericAgentTitle = title => /^(?:claude(?: code)?|codex|omp|pi|agent|本地 agent)?$/i.test(String(title || "").trim());
export function agentTaskConversationId(graph, node) {
  return isAgentConversation(node?.source?.conversationId) ? node.source.conversationId :
    effectiveMessageRefs(node).find(ref => isAgentConversation(ref.conversationId))?.conversationId ||
    Object.entries(graph.bindings || {}).find(([id, binding]) =>
      isAgentConversation(id) && binding.taskId === node.id)?.[0];
}
export function agentEvidenceChanged(before, after) {
  const content = evidence => JSON.stringify({ ...evidence,
    auto: { ...evidence.auto, updatedAt: undefined },
    messages: Object.fromEntries(Object.entries(evidence.messages || {}).map(([id, record]) => [id, {
      ...record, auto: { ...record.auto, updatedAt: undefined },
    }])),
  });
  return !sameJsonContent(content(before), content(after));
}
export function agentTaskTitle(session, messages) {
  if (!genericAgentTitle(session.title)) return session.title;
  const requests = messages.filter(isAgentTaskMessage);
  const task = requests.find(m => !/^\s*(?:hi|hello|你好|继续|continue)[!！。.\s]*$/i.test(m.text)) || requests[0];
  if (!task) return `${session.agent || "Agent"} · 尚无任务正文`;
  const text = task.text.replace(/https?:\/\/\S+/g, "").replace(/\s+/g, " ").trim();
  return text ? [...text].slice(0, 72).join("") : `${session.agent || "Agent"} · 查看链接内容`;
}
export function hydrateAgentSession(graph, session, messages, { taskId, complete = false, now = Date.now() } = {}) {
  graph.agentSessions ||= {};
  const previous = graph.agentSessions[session.id];
  const latestUser = messages.findLast(message => message.role === "user");
  const latest = messages.findLast(m => m.role === "assistant" && !m.streaming);
  const live = previous?.observedAt && previous.observedAt >= (session.observedAt || 0)
    ? Object.fromEntries(["state", "open", "dormant", "observedAt", "closedAt"].map(key => [key, previous[key]])) : {};
  const hasTask = Boolean(messages.some(isAgentTaskMessage) || (taskId && graph.nodes[taskId]) ||
    (!complete && previous?.hasTask));
  graph.agentSessions[session.id] = { ...previous, ...session, open: true, ...live, hasTask, presentationVersion: 2,
    sidebarStateAt: previous?.state === (live.state || session.state)
      ? previous?.sidebarStateAt || now : now,
    lastUserId: latestUser?.id || previous?.lastUserId,
    lastAnswerId: latest?.id || previous?.lastAnswerId };
  if (!graph.conversationIds.includes(session.id)) graph.conversationIds.push(session.id);
  graph.bindings ||= {};
  const binding = graph.bindings[session.id] ||= {};
  const existing = binding.taskId || taskId;
  const current = graph.nodes[existing], observed = graph.agentSessions[session.id];
  const restored = Boolean(observed.open !== false && !observed.dormant && !observed.sourceError &&
    !current?.user?.accepted && current?.user?.status === "resolved" &&
    current.user.completionReason === "agent_session_closed");
  if (restored) {
    current.user.status = "normal";
    delete current.user.completedAt;
    delete current.user.completionReason;
    current.user.updatedAt = now;
  }
  if (!hasTask) {
    const node = graph.nodes[existing];
    // Quarantine only a proven empty, untouched auto-created leaf. Keep its
    // identity and evidence so the first real task can restore the same node.
    if (complete && node?.source?.createdBy === "herdr" && !node.auto?.agentContentIntegrated &&
        !Object.keys(node.user || {}).length && !Object.values(graph.nodes).some(n => effectiveParentId(n) === node.id) &&
        !Object.values(graph.bindings).some(b => b !== binding && b.taskId === node.id) &&
        !Object.values(graph.edges || {}).some(e => [e.from, e.to].includes(node.id))) {
      node.auto ||= {}; node.auto.agentEmpty = true;
    }
    return { nodeId: node && !node.auto?.agentEmpty ? node.id : null, previous };
  }
  const continuation = existing && (graph.nodes[existing]?.user?.accepted ||
    graph.nodes[existing]?.user?.status === "resolved") && previous?.lastUserId &&
    latestUser && latestUser.id !== previous.lastUserId;
  const taskMessage = continuation
    ? messages.findLast(isAgentTaskMessage)
    : messages.find(isAgentTaskMessage);
  const id = continuation ? `herdr_task_${session.id}_${latestUser.id}` :
    existing && graph.nodes[existing] ? existing : `herdr_task_${session.id}`;
  const refs = messages.map(message => ({ conversationId: session.id, messageId: message.id }));
  if (!graph.nodes[id]) {
    graph.nodes[id] = {
      id, type: "Task", source: { createdBy: "herdr", conversationId: session.id, createdAt: now },
      auto: { title: agentTaskTitle(session, messages), status: "normal", parentId: null,
        order: Object.keys(graph.nodes).length, messageRefs: [] }, user: {},
    };
  }
  const node = graph.nodes[id];
  if (!binding.taskId || continuation) binding.taskId = id;
  const excluded = excludedMessageRefKeys(node);
  const existingRefs = new Map((node.auto?.messageRefs || [])
    .filter(ref => ref?.conversationId && ref?.messageId && !excluded.has(messageRefKey(ref))).map(ref => [
    messageRefKey(ref), ref,
  ]));
  for (const ref of refs) {
    if (excluded.has(messageRefKey(ref))) continue;
    const key = messageRefKey(ref);
    // Source refreshes must preserve the post-model context marker; otherwise
    // the next organizer request would start sending those supplemental refs.
    if (!existingRefs.has(key)) existingRefs.set(key, ref);
  }
  node.auto ||= {};
  delete node.auto.agentEmpty;
  Object.assign(node.auto, { messageRefs: [...existingRefs.values()], updatedAt: now });
  // Merged tasks retain several sources, but their single detail pointer belongs
  // to the same source used by getAgentTaskDetails. Other sessions keep live state
  // in agentSessions; polling order must not choose the task's owner.
  const ownsDetails = agentTaskConversationId(graph, node) === session.id;
  if (ownsDetails) {
    const currentSession = graph.agentSessions[session.id];
    Object.assign(node.auto, { agentState: currentSession.state,
      agentSourceError: currentSession.sourceError || "" });
    const retained = messages.find(message => message.id === node.auto.agentTaskMessageId &&
      isAgentTaskMessage(message));
    if (retained || taskMessage) node.auto.agentTaskMessageId = (retained || taskMessage).id;
  }
  if (ownsDetails && node.source?.createdBy === "herdr" && !node.auto.agentContentIntegrated) {
    node.auto.title = agentTaskTitle(session, messages);
    if (latest) node.auto.summary = latest.text;
  }
  if (ownsDetails && node.source?.createdBy === "herdr" && genericAgentTitle(node.auto.title))
    node.auto.title = agentTaskTitle(session, messages);
  if (session.dormant) suspendReplyChecks(graph, new Set([session.id]));
  return { nodeId: id, previous, restored };
}

export function reconcileAgentPresence(graph, sessions, observedAt, { confirmed = true } = {}) {
  if (!confirmed) return [];
  const present = new Set(sessions.map(s => s.id));
  const closed = [];
  graph.agentSessions ||= {};
  for (const live of sessions) {
    const previous = graph.agentSessions[live.id] ||= { ...live };
    if (!live.dormant) {
      previous.closureObservationVersion = 2;
      previous.closureObservedOpenAt = observedAt;
    }
  }
  for (const session of Object.values(graph.agentSessions || {})) {
    if (present.has(session.id)) continue;
    if (session.open === false) continue;
    // Parked panes can be temporarily absent while Herdr restores its layout.
    if (session.dormant) continue;
    const eligible = session.closureObservationVersion === 2 &&
      session.closureObservedOpenAt > 0 && session.closureObservedOpenAt < observedAt;
    session.open = false; session.closedAt = observedAt; session.observedAt = observedAt;
    session.closureEvidence = eligible ? { version: 2, kind: "observed-transition",
      conversationId: session.id, observedOpenAt: session.closureObservedOpenAt, closedAt: observedAt } : null;
    dismissReplyCheck(graph, session.id);
    closed.push(session.id);
  }
  for (const id of closed) {
    if (!graph.agentSessions[id].closureEvidence) continue;
    closeConversationTasks(graph, id, openSourceConversationIds(graph, { dormant: true }),
      observedAt, "agent_session_closed", graph.agentSessions[id].closureEvidence);
  }
  return closed;
}

export function agentTaskId(graph, conversationId) {
  const bound = graph.bindings?.[conversationId]?.taskId;
  if (graph.nodes?.[bound]) return bound;
  for (const node of Object.values(graph.nodes || {})) {
    if (!effectiveMessageRefs(node).some(ref => ref.conversationId === conversationId)) continue;
    let current = node;
    const seen = new Set();
    while (current && !seen.has(current.id)) {
      seen.add(current.id);
      if ((current.user?.type || current.type) === "Task") return current.id;
      current = graph.nodes[effectiveParentId(current)];
    }
  }
  return null;
}

export function agentTaskStatusLabel(graph, node, now = Date.now()) {
  const source = Object.values(graph?.agentSessions || {}).find(session =>
    session.open !== false && graph.bindings?.[session.id]?.taskId === node.id);
  if (!source) return "";
  if (node.user?.accepted) return "已验收";
  if (effectiveStatus(node) === "resolved") return "";
  if (source.dormant) return "Agent 已休眠";
  if (!source.observedAt || now - source.observedAt > 90000 || source.sourceError) return "状态待核对";
  if (source.state === "working") return "Agent 执行中";
  if (source.state === "blocked") return "等你回答";
  if (["idle", "done"].includes(source.state)) return source.lastAnswerId ? "成果待验收" : "空闲";
  return "状态待核对";
}
