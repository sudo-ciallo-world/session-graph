import { effectiveParentId, effectiveStatus, isNodeHidden } from "./graph-core.js";

export function taskFinished(graph, nodeId) {
  let node = graph?.nodes?.[nodeId];
  if (!node) return true;
  const seen = new Set();
  while (node && !seen.has(node.id)) {
    seen.add(node.id);
    if (isNodeHidden(node) || node.user?.accepted || effectiveStatus(node) === "resolved") return true;
    node = graph.nodes[effectiveParentId(node)];
  }
  return false;
}

export function manualCompletionAt(graph, nodeId) {
  let node = graph?.nodes?.[nodeId];
  const seen = new Set();
  while (node && !seen.has(node.id)) {
    seen.add(node.id);
    if (node.user?.manualCompletedAt && (node.user.accepted || effectiveStatus(node) === "resolved"))
      return node.user.manualCompletedAt;
    node = graph.nodes[effectiveParentId(node)];
  }
  return 0;
}

export function pruneCompletedQuestions(graph) {
  const removed = [];
  if (graph.priority?.questions) graph.priority.questions = graph.priority.questions.filter(question => {
    if (!question.taskId || !taskFinished(graph, question.taskId)) return true;
    removed.push(question.id); return false;
  });
  return removed;
}

export function completionTargets(graph, taskquay = {}, web = {}) {
  const ids = new Set([
    ...(taskquay.jobs || []).filter(j => !j.manualCompletedAt).map(j => j.input?.nodeId),
    ...(taskquay.herdrSubmissions || []).filter(j => !j.manualCompletedAt).map(j => j.nodeId),
    ...Object.values(web).filter(j => !j.manualCompletedAt).map(j => j.nodeId),
  ]);
  return [...ids].filter(id => id && taskFinished(graph, id));
}
