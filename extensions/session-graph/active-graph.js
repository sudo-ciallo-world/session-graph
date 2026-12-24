import { effectiveParentId, effectiveStatus, effectiveType, hasConversationRef, isNodeHidden } from "./graph-core.js";
import { waitingPresentation } from "./task-presentation.js";

// activeGraph reads message refs only through the Inbox chain below. Storage keeps
// refs outside the cold graph and rebuilds this view when cold content or this
// signature changes, so keep the two in step.
export function activeRefsSignature(refsByNode) {
  return JSON.stringify(Object.keys(refsByNode || {}).filter(id => (refsByNode[id] || []).some(ref =>
    ref?.conversationId === "ctg-inbox" && ref.messageId)).sort());
}

// A disposable read model. The complete graph remains the only writable source.
export function activeGraph(graph) {
  const source = graph?.nodes || {};
  const waiting = waitingPresentation(graph).roots;
  const keep = new Set();
  const pendingCompletionNodes = {};
  const active = new WeakMap();
  function unfinished(node, path = new Set()) {
    if (!node) return true;
    if (active.has(node)) return active.get(node);
    if (path.has(node)) return true;
    path.add(node);
    const closed = isNodeHidden(node) || node.user?.accepted ||
      (["Task", "Project"].includes(effectiveType(node)) && effectiveStatus(node) === "resolved");
    const result = !closed && (waiting.has(node.id) ||
      unfinished(source[effectiveParentId(node)], path));
    path.delete(node);
    active.set(node, result);
    return result;
  }
  for (const [id, node] of Object.entries(source)) {
    if (unfinished(node)) keep.add(id);
    const manual = Number(node.user?.manualCompletedAt) > 0 && node.user.completionReason !== "agent_session_closed";
    // User rule 2026-11-17: an Agent close that auto-accepts its task counts toward 3/3 too.
    const autoClosed = node.user?.completionReason === "agent_session_closed" &&
      node.user.agentCloseEvidence?.version === 2 && Number(node.user.acceptedAt) > 0;
    if (node.user?.accepted === true && (manual || autoClosed)) {
      pendingCompletionNodes[id] = { id, source: { createdBy: node.source?.createdBy },
        user: manual ? { accepted: true, manualCompletedAt: node.user.manualCompletedAt, status: node.user.status } :
          { accepted: true, acceptedAt: node.user.acceptedAt, status: node.user.status,
            completionReason: "agent_session_closed", agentCloseEvidence: { version: 2 } } };
    }
  }
  // Inbox entries resolve to their Task through this chain even after it is
  // closed. Without it the page sees no Task and re-creates the finished one.
  for (const seed of Object.values(source)) {
    if (!hasConversationRef(seed, "ctg-inbox")) continue;
    let node = seed;
    const seen = new Set();
    while (node && !seen.has(node.id)) {
      seen.add(node.id); keep.add(node.id);
      const merged = node.user?.mergedInto || node.auto?.mergedInto;
      if (merged) { node = source[merged]; continue; }
      if (isNodeHidden(node) || effectiveType(node) === "Task") break;
      node = source[effectiveParentId(node)];
    }
  }
  // A waiting child can outlive a resolved parent; retain its actual ancestry.
  for (const id of [...keep]) {
    let parent = source[effectiveParentId(source[id])];
    const seen = new Set([id]);
    while (parent && !seen.has(parent.id)) {
      seen.add(parent.id); keep.add(parent.id);
      parent = source[effectiveParentId(parent)];
    }
  }
  const nodes = Object.fromEntries([...keep].filter(id => source[id]).map(id => [id, source[id]]));
  const edges = Object.fromEntries(Object.entries(graph.edges || {}).filter(([, edge]) =>
    nodes[edge.from] && nodes[edge.to]));
  const totalNodeCount = Object.keys(source).length;
  return { ...graph, nodes, edges, pendingCompletionNodes,
    priority: { ...graph.priority,
      items: Object.fromEntries(Object.entries(graph.priority?.items || {}).filter(([id]) => nodes[id])),
    },
    viewStats: { totalNodeCount, activeNodeCount: keep.size, archivedNodeCount: totalNodeCount - keep.size },
  };
}
