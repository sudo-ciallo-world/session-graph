import { effectiveTitle, openConversationNodeIds } from "./graph-core.js";
import { taskFinished } from "./completion-core.js";

// Review-level questions are ordering preferences. Per-task clarifications are
// stored in the same array, but carry taskId/required and a clarify: identity.
function priorityQuestion(question) {
  return !question.taskId && !question.required && !String(question.id || "").startsWith("clarify:");
}

// One open clarification per task at most. Once any question of the task is
// answered, leftovers from older review rounds stay hidden; otherwise only the
// newest unanswered one is shown.
export function taskQuestions(graph, nodeId) {
  if (taskFinished(graph, nodeId)) return [];
  const own = (graph.priority?.questions || []).filter(q => q.taskId === nodeId &&
    String(q.question || "").trim());
  if (own.some(q => q.answer?.trim())) return [];
  const newest = own.reduce((best, q) => !best || (q.createdAt || 0) > (best.createdAt || 0) ? q : best, null);
  return newest ? [newest] : [];
}

// Tasks the priority review's hard filter decided not to do. They leave the
// task views and wait in 需要你判断 until the user restores or completes them.
export function aiExcludedTaskIds(graph) {
  const ids = new Set();
  for (const [id, item] of Object.entries(graph?.priority?.items || {})) {
    const node = graph.nodes?.[id];
    if (item?.decision === "exclude" && node && !node.user?.keep && !taskFinished(graph, id)) ids.add(id);
  }
  return ids;
}

// Only tasks from an open web chat, an active agent or Inbox need a decision
// (execution-route confirmations were removed 2026-11-13);
// exclusions left over from closed chats stay out of the queue.
export function decisionQueue(graph, inbox = {}, taskquay = {},
  live = graph ? openConversationNodeIds(graph, { includeAccepted: true }) : new Set()) {
  // Ranking questions ("排序偏好") are retired: the order follows the AI's own
  // inference, so leftovers stored by older reviews are not shown.
  const rows = [];
  for (const id of aiExcludedTaskIds(graph)) {
    if (!live.has(id)) continue;
    rows.push({ id: `excluded:${id}`, kind: "excluded", nodeId: id, title: effectiveTitle(graph.nodes[id]),
      question: "AI 判断：暂时不做", reason: graph.priority.items[id].reason || "AI 没有给出理由" });
  }
  return rows;
}
