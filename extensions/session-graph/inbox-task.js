import {
  effectiveMessageRefs, hasConversationRef, effectiveType, effectiveParentId, effectiveStatus,
  effectiveTitle, effectiveOrder, effectiveUserPriority, effectivePriorityRank,
  isNodeHidden, normalizeUserPriority, openConversationNodeIds, inboxConversationNodeIds,
  patchUserNode, isManualDesktopTask,
} from "./graph-core.js";
import { EXECUTION_ROUTES, executionRoute } from "./task-routing-core.js";

// A reference may live on a Question/Conclusion below its Task.
// Retain closed sources as tombstones so hydration cannot resurrect them.
export function inboxTaskIndex(graph) {
  const index = new Map();
  for (const seed of Object.values(graph?.nodes || {})) {
    if (!hasConversationRef(seed, "ctg-inbox")) continue;
    const refs = effectiveMessageRefs(seed).filter(ref => ref.conversationId === "ctg-inbox");
    if (!refs.length) continue;
    let node = seed, task = null;
    const seen = new Set();
    while (node && !seen.has(node.id)) {
      seen.add(node.id);
      const merged = node.user?.mergedInto || node.auto?.mergedInto;
      if (merged) { node = graph.nodes[merged]; continue; }
      if (isNodeHidden(node)) break;
      if (effectiveType(node) === "Task") { task = node; break; }
      node = graph.nodes[effectiveParentId(node)];
    }
    for (const ref of refs) {
      if (!index.has(ref.messageId)) index.set(ref.messageId, { tasks: new Map(), sources: [] });
      const entry = index.get(ref.messageId);
      entry.sources.push(seed);
      if (task) entry.tasks.set(task.id, task);
    }
  }
  return index;
}

export function inboxTaskNodes(graph, inboxId, index = inboxTaskIndex(graph)) {
  return [...(index.get(inboxId)?.tasks.values() || [])];
}

export function inboxNodeState(graph, node) {
  const seen = new Set();
  let excluded = false, waiting = false;
  while (node && !seen.has(node.id)) {
    seen.add(node.id);
    if (isNodeHidden(node)) return "hidden";
    if (node.user?.accepted ||
        (["Task", "Project"].includes(effectiveType(node)) && node.user?.status === "resolved")) return "completed";
    // node.user.keep is the user's "keep this": an AI exclusion cannot hide it.
    excluded ||= executionRoute(node) === "defer" || (node.user?.keep !== true && !isManualDesktopTask(node) &&
      (graph.priority?.excludedTaskIds?.includes(node.id) ||
       graph.priority?.items?.[node.id]?.decision === "exclude"));
    waiting ||= node.user?.waiting === true;
    node = graph.nodes[effectiveParentId(node)];
  }
  return excluded ? "excluded" : waiting ? "waiting" : "active";
}

export function inboxItemState(graph, item, index = inboxTaskIndex(graph)) {
  if (item.completion?.source === "minimalist_snapshot") return "completed";
  const entry = index.get(item.id);
  const nodes = entry?.tasks.size ? [...entry.tasks.values()] : entry?.sources || [];
  if (!nodes.length) return "active";
  const states = nodes.map(node => {
    const status = inboxNodeState(graph, node);
    return status === "active" && !["Task", "Project"].includes(effectiveType(node)) &&
      effectiveStatus(node) === "resolved" ? "completed" : status;
  });
  if (states.includes("active")) return "active";
  if (states.includes("waiting")) return "waiting";
  if (states.includes("excluded")) return "excluded";
  return states.includes("completed") ? "completed" : "hidden";
}

export function partitionInboxItems(graph, items, index = inboxTaskIndex(graph)) {
  const active = [], history = [], other = [];
  const visible = openConversationNodeIds(graph);
  for (const item of items || []) {
    const status = inboxItemState(graph, item, index);
    const tasks = inboxTaskNodes(graph, item.id, index);
    (status === "completed" ? history : status === "active" &&
      (item.capturePending || !tasks.length || tasks.some(node => visible.has(node.id))) ? active : other).push(item);
  }
  return { active, history, other };
}

function createInboxTask(graph, item, index) {
  const existing = index.get(item.id);
  if (existing?.tasks.size) return [...existing.tasks.keys()][0];
  if (existing?.sources.length &&
      existing.sources.every(node => effectiveStatus(node) === "resolved" ||
        ["hidden", "completed", "excluded"].includes(inboxNodeState(graph, node)))) {
    return null;
  }
  const id = `inbox_task_${item.id}`;
  if (graph.nodes[id]) return null;
  const order = Math.max(-1, ...Object.values(graph.nodes)
    .filter(node => !isNodeHidden(node) && !effectiveParentId(node)).map(effectiveOrder)) + 1;
  graph.nodes[id] = {
    id, type: "Task",
    source: { createdBy: "inbox", createdAt: item.capturedAt || Date.now(), inboxId: item.id },
    auto: {
      title: item.text.slice(0, 120), summary: item.text, status: "normal",
      parentId: null, order,
      messageRefs: [{ conversationId: "ctg-inbox", messageId: item.id }],
    },
    user: { ...(item.priority ? { priority: normalizeUserPriority(item.priority) } : {}),
      ...(Object.hasOwn(EXECUTION_ROUTES, item.executionRoute)
        ? { executionRoute: item.executionRoute, keep: item.executionRoute !== "defer" }
        : item.executionMode === "direct" ? { executionRoute: "agent", keep: true } : {}) },
  };
  index.set(item.id, { tasks: new Map([[id, graph.nodes[id]]]), sources: [graph.nodes[id]] });
  return id;
}

export function hydrateInboxTasks(graph, items) {
  if (!items?.length) return { graph, created: [] };
  const index = inboxTaskIndex(graph), created = [];
  for (const item of [...(items || [])].sort((a, b) => (Number(a.capturedAt) || 0) - (Number(b.capturedAt) || 0))) {
    if (item.capturePending) continue;
    if (item.completion?.source === "minimalist_snapshot") continue;
    if (!item.id || !item.text?.trim() || index.get(item.id)?.tasks.size) continue;
    const id = createInboxTask(graph, item, index);
    if (id) created.push(id);
  }
  return { graph, created };
}

export function resolveInboxTask(graph, item) {
  if (item.completion?.source === "minimalist_snapshot") throw new Error("这条 Inbox 已完成，不会重新创建任务");
  const index = inboxTaskIndex(graph), linked = inboxTaskNodes(graph, item.id, index);
  if (linked.length > 1) throw new Error("这条 Inbox 对应多个任务，请在分支树中选择具体任务");
  if (linked.length) return { graph, nodeId: linked[0].id };
  const nodeId = createInboxTask(graph, item, index);
  if (!nodeId) throw new Error("这条 Inbox 已关联已完成、已排除或已删除的内容，不会重新创建任务");
  return { graph, nodeId };
}

export function completeMinimalistItem(graph, inbox, payload) {
  if (payload?.source !== "minimalist" || !payload.listKey ||
      !Number.isFinite(payload.completedAt) || payload.completedAt <= 0 ||
      !Number.isInteger(payload.snapshotRevision) || payload.snapshotRevision < 1) {
    throw new Error("极简完成快照无效");
  }
  const item = inbox.items.find(entry => entry.id === payload.id && entry.source === "minimalist");
  if (!item || (item.completion?.source === "minimalist_snapshot" && item.completion.acceptanceSynced)) {
    return { graph, completedNodeIds: [], changed: false };
  }
  if (item.listKey && item.listKey !== payload.listKey) throw new Error("极简清单不匹配");
  item.completion = { source: "minimalist_snapshot", listKey: payload.listKey,
    revision: payload.snapshotRevision, at: payload.completedAt, acceptanceSynced: true };
  if (item.autoRoute) item.autoRoute = { ...item.autoRoute, state: "completed" };
  const index = inboxTaskIndex(graph), completedNodeIds = [];
  for (const node of inboxTaskNodes(graph, item.id, index)) {
    const otherSources = [...index].filter(([id, entry]) => id !== item.id && entry.tasks.has(node.id));
    if (otherSources.some(([id]) => !inbox.items.find(entry => entry.id === id)?.completion) ||
        effectiveMessageRefs(node).some(ref => ref.conversationId !== "ctg-inbox")) continue;
    graph = patchUserNode(graph, node.id, { status: "resolved", accepted: true });
    graph.nodes[node.id].user.acceptedAt ||= payload.completedAt;
    graph.nodes[node.id].user.minimalistCompletion = { ...item.completion };
    completedNodeIds.push(node.id);
  }
  return { graph, completedNodeIds, changed: true };
}

export function currentTaskRows(graph, visibleIds = openConversationNodeIds(graph)) {
  const priority = graph?.priority || {}, rows = [], seen = new Set();
  const inboxIds = inboxConversationNodeIds(graph);
  const decorate = row => inboxIds.has(row.id)
    ? { ...row, inboxLinked: true, inboxState: inboxNodeState(graph, graph.nodes[row.id]) } : row;
  const available = node => node && effectiveType(node) === "Task" &&
    visibleIds.has(node.id) && inboxNodeState(graph, node) === "active";
  for (const id of priority.orderedTaskIds || []) {
    if (seen.has(id) || !priority.items?.[id] || !available(graph.nodes[id])) continue;
    rows.push(decorate(priority.items[id])); seen.add(id);
  }
  // Visibility must not depend on a successful AI review. Never invent ratings.
  for (const node of Object.values(graph?.nodes || {})) {
    if (seen.has(node.id) || !available(node)) continue;
    const reviewed = priority.items?.[node.id];
    const parent = graph.nodes[effectiveParentId(node)];
    rows.push(decorate(reviewed || {
      id: node.id, title: effectiveTitle(node),
      project: parent ? effectiveTitle(parent) : "未归属 Project",
      unreviewed: true, userPriority: effectiveUserPriority(node),
      userRank: effectivePriorityRank(node), waiting: node.user?.waiting === true,
      reason: "已进入当前任务，等待 AI 评审；可查看原文、排期或生成执行 Prompt。",
    }));
    seen.add(node.id);
  }
  return rows;
}
