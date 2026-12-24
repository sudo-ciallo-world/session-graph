import { effectiveType, effectiveUserPriority, isUserKept, isManualDesktopTask, isNodeInActiveTaskScope,
  openConversationNodeIds, isNodeInWaitingScope } from "./graph-core.js";

export function priorityTaskIds(graph) {
  const visible = openConversationNodeIds(graph);
  return Object.values(graph.nodes || {}).filter(node =>
    effectiveType(node) === "Task" && !isManualDesktopTask(node) && isNodeInActiveTaskScope(graph, node) &&
    (visible.has(node.id) || isNodeInWaitingScope(graph, node) ||
      effectiveUserPriority(node) || isUserKept(node))).map(node => node.id);
}

export function updatePriorityCoverage(graph) {
  graph.priority ||= {};
  const priority = graph.priority;
  // Drop any AI verdict a manual overlay task picked up before it was kept out of review.
  const manual = id => isManualDesktopTask(graph.nodes?.[id]);
  for (const id of Object.keys(priority.items || {})) if (manual(id)) delete priority.items[id];
  for (const key of ["orderedTaskIds", "excludedTaskIds", "reviewedTaskIds"])
    if (Array.isArray(priority[key]) && priority[key].some(manual)) priority[key] = priority[key].filter(id => !manual(id));
  priority.pendingTaskIds = priorityTaskIds(graph).filter(id =>
    !effectiveUserPriority(graph.nodes[id]) &&
    !["high", "medium", "low"].includes(priority.items?.[id]?.importanceTier));
  if (priority.pendingTaskIds.length && !["analyzing", "error"].includes(priority.status))
    priority.status = "queued";
  return priority.pendingTaskIds;
}

export function priorityRetryDue(graph, now = Date.now()) {
  const missing = updatePriorityCoverage(graph);
  const priority = graph.priority;
  return (missing.length > 0 || priority.reviewPending) &&
    Number(priority.retryCount || 0) < 3 && Number(priority.nextRetryAt || 0) <= now;
}
