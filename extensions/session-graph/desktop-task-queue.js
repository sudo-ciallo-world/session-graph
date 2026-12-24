import { effectiveTitle, effectiveSummary, effectiveType, effectiveParentId } from "./graph-core.js";
import { inboxNodeState } from "./inbox-task.js";
import { executionRoute } from "./task-routing-core.js";

export function desktopTaskRows(graph) {
  const ranks = new Map((graph.priority?.orderedTaskIds || []).map((id, rank) => [id, rank]));
  return Object.values(graph.nodes || {}).filter(node =>
    node.source?.createdBy === "desktop" && node.id.startsWith("desktop:") &&
    effectiveType(node) === "Task" && !["agent", "web"].includes(executionRoute(node)) &&
    inboxNodeState(graph, node) === "active"
  ).map(node => ({
    conversationId: node.id, nodeId: node.id, taskId: node.source.taskId,
    messageId: JSON.stringify([effectiveTitle(node), effectiveSummary(node), effectiveParentId(node),
      node.user?.updatedAt || 0, node.user?.executionRoute || "", Boolean(node.user?.waiting)]),
    completedAt: Number(node.source.createdAt) || 0,
    title: effectiveTitle(node), preview: effectiveSummary(node),
    sourceKind: "desktop", agentKind: "", section: "attention", status: "desktop_task",
    rank: ranks.get(node.id) ?? Infinity,
  }));
}

export function assertDesktopTaskReview(graph, payload) {
  const row = desktopTaskRows(graph).find(row => row.conversationId === payload.conversationId);
  if (!row || row.messageId !== payload.messageId || row.completedAt !== payload.completedAt)
    throw new Error("悬浮窗任务已变化，请查看最新任务后验收");
  return row;
}
