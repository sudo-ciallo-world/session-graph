import { effectiveType, effectiveParentId, effectiveMessageRefs, hasConversationRef, isNodeInWaitingScope } from "./graph-core.js";
import { dismissReplyCheck } from "./reply-checks.js";

// One pass over all nodes: conversation id -> Tasks referencing it. Lets loops
// over many conversations avoid rescanning every node per conversation.
export function conversationTaskIndex(graph) {
  const index = new Map();
  const add = (id, node) => { const list = index.get(id); if (!list) index.set(id, [node]); else if (list.at(-1) !== node) list.push(node); };
  for (const node of Object.values(graph.nodes || {})) {
    if (effectiveType(node) !== "Task") continue;
    if (node?.source?.createdBy === "inbox" && node.source.inboxId) add("ctg-inbox", node);
    for (const refs of [node?.auto?.messageRefs, node?.user?.messageRefs]) {
      for (const ref of refs || []) if (ref?.conversationId && ref.messageId) add(ref.conversationId, node);
    }
  }
  return index;
}

export function conversationTasks(graph, conversationId, index = null) {
  const bound = graph.bindings?.[conversationId]?.taskId;
  const remembered = graph.replyChecks?.[conversationId]?.taskId;
  if (index) {
    const found = new Set(index.get(conversationId) || []);
    for (const id of [bound, remembered]) {
      const node = id == null ? null : graph.nodes?.[id];
      if (node && node.id === id && effectiveType(node) === "Task") found.add(node);
    }
    return [...found];
  }
  return Object.values(graph.nodes || {}).filter(node => effectiveType(node) === "Task" &&
    (node.id === bound || node.id === remembered || hasConversationRef(node, conversationId)));
}

export function manualWaiting(graph, node) {
  const seen = new Set();
  while (node && !seen.has(node.id)) {
    seen.add(node.id);
    // Legacy human waiting flags predate the explicit source marker.
    if (node.user?.manualWaiting === true ||
        (node.user?.waiting && node.user.manualWaiting !== false && !node.user.executionPhase)) return true;
    node = graph.nodes?.[effectiveParentId(node)];
  }
  return false;
}

export function conversationWaiting(graph, id, index = null) {
  return conversationTasks(graph, id, index).some(node => manualWaiting(graph, node)) ||
    manualWaiting(graph, graph.nodes?.[graph.bindings?.[id]?.projectId]);
}

// Closing is a local task lifecycle event, never parent acceptance or an Agent
// command. Keep priority arrays, step attempts and source evidence intact.
export function closeConversationTasks(graph, id, openIds, now = Date.now(), reason = "gpt_tab_closed", evidence = null) {
  if (openIds.has(id)) return false;
  let changed = dismissReplyCheck(graph, id, Infinity, now);
  // Closing a source never completes waiting work, including waiting descendants.
  if (reason !== "agent_session_closed" || evidence?.version !== 2 ||
      evidence.conversationId !== id || !["observed-transition", "explicit-close"].includes(evidence.kind)) return changed;
  const tasks = conversationTasks(graph, id), taskIds = new Set(tasks.map(node => node.id));
  const waitingAncestors = new Set();
  for (const waiting of Object.values(graph.nodes || {})) {
    if (!waiting.user?.waiting || waiting.user.accepted || waiting.user.status === "resolved") continue;
    let current = waiting;
    const seen = new Set();
    while (current && !seen.has(current.id)) {
      seen.add(current.id);
      waitingAncestors.add(current.id);
      current = graph.nodes[effectiveParentId(current)];
    }
  }
  for (const node of tasks) {
    if (isNodeInWaitingScope(graph, node) || waitingAncestors.has(node.id)) continue;
    let parent = graph.nodes[effectiveParentId(node)], nested = false;
    const seen = new Set([node.id]);
    while (parent && !seen.has(parent.id)) {
      seen.add(parent.id);
      if (taskIds.has(parent.id)) { nested = true; break; }
      parent = graph.nodes[effectiveParentId(parent)];
    }
    if (nested) continue;
    const sharedOpen = [...openIds].some(other => other !== "ctg-inbox" &&
      conversationTasks(graph, other).some(n => n.id === node.id));
    if (sharedOpen || node.user?.accepted || node.user?.agentCloseRestoredAt >= now) continue;
    node.user ||= {};
    node.user.agentClosePrevious = { status: node.user.status || "normal", waiting: Boolean(node.user.waiting) };
    Object.assign(node.user, { agentCloseEvidence: evidence, status: "resolved", accepted: true, acceptedAt: now, waiting: false, completedAt: now,
      completionReason: reason, updatedAt: now });
    changed = true;
  }
  return changed;
}

export function restoreLegacyWebClosures(graph) {
  let changed = false;
  for (const node of Object.values(graph.nodes || {})) {
    if (node.user?.completionReason !== "gpt_tab_closed" || node.user.accepted ||
        node.user.status !== "resolved") continue;
    node.user.status = "normal";
    delete node.user.completedAt; delete node.user.completionReason;
    changed = true;
  }
  return changed;
}
