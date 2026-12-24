import { effectiveTitle, isNodeHidden } from "./graph-core.js";
import { updateAcceptance } from "./acceptance-core.js";

export function legacyClosureCandidates(graph) {
  return Object.values(graph.nodes || {}).filter(node => !isNodeHidden(node) &&
    node.user?.accepted && node.user.completionReason === "agent_session_closed" &&
    node.user.agentClosePrevious &&
    (!node.user.agentCloseEvidence || node.user.agentClosePrevious.waiting) &&
    node.user.acceptedAt === node.user.completedAt).map(node => ({
      nodeId: node.id, title: effectiveTitle(node), acceptedAt: node.user.acceptedAt,
      previous: { ...node.user.agentClosePrevious },
      category: node.user.agentClosePrevious.waiting ? "waiting" :
        node.user.agentClosePrevious.status === "resolved" ? "already_resolved" : "unfinished",
    }));
}

export function restoreLegacyClosures(graph, selected, stored, now = Date.now()) {
  if (!Array.isArray(selected) || !selected.length || selected.length > 500)
    throw Error("请选择预览中的 1–500 项");
  const current = new Map(legacyClosureCandidates(graph).map(row => [row.nodeId, row]));
  for (const row of selected) {
    if (!row || !current.has(row.nodeId) || current.get(row.nodeId).acceptedAt !== row.acceptedAt)
      throw Error("恢复对象已变化，请重新预览");
  }
  const result = updateAcceptance(graph, selected.map(row => ({ nodeId: row.nodeId, accepted: false })), stored, now);
  return { ...result, restored: selected.map(row => current.get(row.nodeId)) };
}
