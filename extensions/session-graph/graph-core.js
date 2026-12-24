import { EXECUTION_ROUTES, EXECUTION_PHASES, humanTimelineTask, humanAttention } from "./task-routing-core.js";
import { decodeStoredGraph } from "./graph-storage.js";
import { normalizeReminder, waitingSortTime } from "./waiting-reminder-time.js";
import { openSourceConversationIds } from "./conversation-presence.js";
import { normalizeGoalChannel } from "./goal-channels.js";
import { excludedMessageRefKeys, messageRefKey } from "./message-ref-policy.js";
export { modelMessageRefs } from "./message-ref-policy.js";

export const NODE_TYPES = [
  "Project",
  "Goal",
  "Task",
  "Branch",
  "Question",
  "Hypothesis",
  "Decision",
  "Conclusion",
  "NextAction",
  "Parked"
];

export const EDGE_TYPES = [
  "parent_of",
  "derived_from",
  "supports",
  "contradicts",
  "resolves",
  "related_to",
  "depends_on"
];

export const NODE_STATUSES = [
  "active",
  "normal",
  "parked",
  "resolved",
  "merged"
];

// A priority the user set by hand. Empty means "not assigned": the AI review
// decides the order on its own. A non-empty value is a user instruction, so the
// review may reorder that Task but must never exclude it.
export const USER_PRIORITIES = ["low", "medium", "high"];
export const ESTIMATE_MINUTE_BUCKETS = [15, 30, 60, 90, 120, 180, 240, 360];

export function normalizeUserPriority(value) {
  const priority = String(value || "");
  return USER_PRIORITIES.includes(priority) ? priority : "";
}

const NOW_SLOTS = {
  activeProjectId: "Project",
  activeGoalId: "Goal",
  activeTaskId: "Task",
  activeBranchId: "Branch",
  currentConclusionId: "Conclusion",
  currentQuestionId: "Question",
  nextActionId: "NextAction"
};

const PATCH_NOW_FIELDS = {
  active_project_id: "activeProjectId",
  active_goal_id: "activeGoalId",
  active_task_id: "activeTaskId",
  active_branch_id: "activeBranchId",
  current_conclusion_id: "currentConclusionId",
  current_unresolved_question_id: "currentQuestionId",
  next_action_id: "nextActionId"
};

export function cleanText(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

export function emptyGraph() {
  return {
    version: 3,
    conversationIds: [],
    tabToConversation: {},
    bindings: {},
    nodes: {},
    edges: {},
    now: {
      activeProjectId: null,
      activeGoalId: null,
      activeTaskId: null,
      activeBranchId: null,
      currentConclusionId: null,
      currentQuestionId: null,
      nextActionId: null
    },
    view: {
      autoFocusNodeId: null,
      userFocusNodeId: null
    },
    semantic: {
      status: "idle",
      lastRunAt: null,
      lastError: "",
      metrics: {
        activeCalls: 0,
        totalCalls: 0,
        successfulCalls: 0,
        failedCalls: 0,
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        totalDurationMs: 0,
        lastDurationMs: 0,
        lastStartedAt: null,
        lastCompletedAt: null,
        intervalCount: 0,
        totalIntervalMs: 0,
        recent: []
      }
    },
    priority: {
      status: "idle",
      lastRunAt: null,
      lastError: "",
      lastModel: "",
      orderedTaskIds: [],
      excludedTaskIds: [],
      items: {},
      changes: [],
      questions: [],
      pendingPreferenceDiff: null,
      reviewCount: 0
    },
    reorganization: {
      status: "idle",
      startedAt: null,
      replyCount: 0,
      lastScheduledThreshold: 0,
      lastCompletedThreshold: 0,
      pendingThreshold: 0,
      countedAssistantMessageIds: {},
      lastRunAt: null,
      lastError: "",
      lastModel: ""
    }
  };
}

export function normalizeGraph(value) {
  value = decodeStoredGraph(value);
  const graph = value && typeof value === "object" ? value : emptyGraph();
  const defaults = emptyGraph();
  graph.version = 3;
  graph.conversationIds = Array.isArray(graph.conversationIds)
    ? graph.conversationIds
    : [];
  graph.tabToConversation = graph.tabToConversation || {};
  graph.bindings = graph.bindings || {};
  graph.nodes = graph.nodes || {};
  graph.edges = graph.edges || {};
  graph.now = { ...defaults.now, ...(graph.now || {}) };
  graph.view = { ...defaults.view, ...(graph.view || {}) };
  graph.semantic = { ...defaults.semantic, ...(graph.semantic || {}) };
  graph.semantic.metrics = {
    ...defaults.semantic.metrics,
    ...(graph.semantic.metrics || {})
  };
  graph.semantic.metrics.recent = Array.isArray(
    graph.semantic.metrics.recent
  )
    ? graph.semantic.metrics.recent.slice(0, 20)
    : [];
  graph.priority = { ...defaults.priority, ...(graph.priority || {}) };
  graph.priority.orderedTaskIds = Array.isArray(graph.priority.orderedTaskIds)
    ? graph.priority.orderedTaskIds
    : [];
  graph.priority.excludedTaskIds = Array.isArray(graph.priority.excludedTaskIds)
    ? graph.priority.excludedTaskIds
    : [];
  graph.priority.items =
    graph.priority.items && typeof graph.priority.items === "object"
      ? graph.priority.items
      : {};
  graph.priority.changes = Array.isArray(graph.priority.changes)
    ? graph.priority.changes.slice(0, 40)
    : [];
  graph.priority.questions = Array.isArray(graph.priority.questions)
    ? graph.priority.questions
    : [];
  graph.reorganization = {
    ...defaults.reorganization,
    ...(graph.reorganization || {})
  };
  graph.reorganization.countedAssistantMessageIds =
    graph.reorganization.countedAssistantMessageIds &&
    typeof graph.reorganization.countedAssistantMessageIds === "object"
      ? graph.reorganization.countedAssistantMessageIds
      : {};

  for (const node of Object.values(graph.nodes)) {
    node.source = node.source || {};
    node.auto = node.auto || {};
    node.user = node.user || {};
    node.user.lockedFields = node.user.lockedFields || {};
    node.auto.messageRefs = Array.isArray(node.auto.messageRefs)
      ? node.auto.messageRefs
      : [];
    node.user.messageRefs = Array.isArray(node.user.messageRefs)
      ? node.user.messageRefs
      : [];
  }

  return graph;
}

function hasOwn(object, key) {
  return Object.prototype.hasOwnProperty.call(object || {}, key);
}

export function effectiveTitle(node) {
  return (
    cleanText(node?.user?.title) ||
    cleanText(node?.auto?.title) ||
    "未命名节点"
  );
}

export function effectiveType(node) {
  return NODE_TYPES.includes(node?.user?.type) ? node.user.type : node?.type;
}

export function effectiveSummary(node) {
  return cleanText(node?.user?.summary) || cleanText(node?.auto?.summary);
}

export function effectiveStatus(node) {
  return node?.user?.status || node?.auto?.status || "normal";
}

// A manual "waiting for someone/something" flag. It never changes the node
// status, parentage, children or order; it only marks the task for the
// waiting summaries on both surfaces.
export function isNodeWaiting(node) {
  return node?.user?.waiting === true;
}

// The user's own priority for a Task, or "" when they never assigned one.
export function effectiveUserPriority(node) {
  // Read only: the SG editor, Inbox and AI still offer the original three tiers.
  if (node?.source?.createdBy === "desktop" && node.id?.startsWith("desktop:") &&
      node.user?.priority === "extreme") return "extreme";
  return normalizeUserPriority(node?.user?.priority);
}

// Explicit "this Task stays" instruction, set when the user restores a Task the
// review wanted to exclude. It keeps the Task in the list without pretending the
// user assigned a priority tier.
// User rule 2026-11-18: tasks the user typed into the overlay are never judged or rewritten by AI.
export function isManualDesktopTask(node) {
  return node?.source?.createdBy === "desktop" && String(node?.id || "").startsWith("desktop:");
}

export function isUserKept(node) {
  return node?.user?.keep === true;
}

// The list slot the user placed this Task in by dragging it in the priority
// rail. null means the user never placed it, so the AI orders it freely. A
// number is a user instruction: the Task keeps that slot while the review
// orders everything around it.
export function effectivePriorityRank(node) {
  const raw = node?.user?.priorityRank;
  if (raw === null || raw === undefined || raw === "") return null;
  const rank = Number(raw);
  return Number.isInteger(rank) && rank >= 0 ? rank : null;
}
export function hasWaitingProjectAncestor(graph, node) {
  const seen = new Set();
  let parent = graph?.nodes?.[effectiveParentId(node)];
  while (parent && !seen.has(parent.id)) {
    if (effectiveType(parent) === "Project" && isNodeWaiting(parent)) return true;
    seen.add(parent.id); parent = graph.nodes[effectiveParentId(parent)];
  }
  return false;
}

export function isNodeInWaitingScope(graph, node) {
  const seen = new Set();
  let current = node;
  while (current && !seen.has(current.id)) {
    if (isNodeWaiting(current)) return true;
    seen.add(current.id);
    current = graph?.nodes?.[effectiveParentId(current)];
  }
  return false;
}

// Waiting tasks that still deserve a reminder: not accepted or resolved
// themselves and not under a hidden or accepted ancestor. Marking a parent
// done (e.g. from the overlay) is not accepting its waiting children.
function waitingStillOpen(graph, node) {
  if (node.user?.accepted || effectiveStatus(node) === "resolved") return false;
  const seen = new Set();
  while (node && !seen.has(node.id)) {
    if (isNodeHidden(node) || (seen.size && node.user?.accepted)) return false;
    seen.add(node.id);
    node = graph.nodes[effectiveParentId(node)];
  }
  return true;
}

export function waitingTaskNodes(graph, now = Date.now()) {
  const result = [];
  for (const node of Object.values(graph?.nodes || {})) {
    if (!isNodeWaiting(node) || isNodeHidden(node)) continue;
    if (!["Task", "Project"].includes(effectiveType(node))) continue;
    if (waitingStillOpen(graph, node)) result.push(node);
  }
  return result.sort(
    (a, b) =>
      waitingSortTime(a, now) - waitingSortTime(b, now) ||
      effectiveOrder(a) - effectiveOrder(b) ||
      effectiveTitle(a).localeCompare(effectiveTitle(b), "zh-CN")
  );
}

// A Task the surfaces can still push forward: inside the open projection,
// unfinished and not blocked on someone else. Waiting is a manual block, so a
// waiting task never becomes the next thing to work on.
export function isActionableTask(graph, node, openIds = openConversationNodeIds(graph)) {
  return Boolean(
    graph?.nodes?.[node?.id] === node &&
      !graph.priority?.excludedTaskIds?.includes(node.id) &&
      graph.priority?.items?.[node.id]?.decision !== "exclude" &&
      !isNodeHidden(node) &&
      effectiveType(node) === "Task" &&
      !node.user?.accepted &&
      (!isNodeWaiting(node) || humanAttention(node)) &&
      isNodeInFocusScope(graph, node) &&
      !hasWaitingProjectAncestor(graph, node) &&
      !blockingDependencies(graph, node).length &&
      effectiveStatus(node) !== "resolved" &&
      openIds.has(node.id) &&
      isNodeInActiveTaskScope(graph, node)
  );
}

// One pass over every edge. A caller looking up many nodes in one synchronous
// pass builds this once; rescanning ~14k edges per lookup cost ~4 s per sync.
export function dependencyIndex(graph) {
  const index = new Map();
  for (const edge of Object.values(graph?.edges || {})) {
    if (edge.type !== "depends_on") continue;
    if (!index.has(edge.from)) index.set(edge.from, new Set());
    index.get(edge.from).add(edge.to);
  }
  return index;
}

// 2026-12-23: today's main task is often a Project card (e.g. 求职雷达); it can need something done first too.
export const canHaveDependency = type => type === "Task" || type === "Project";
export function taskDependencyIds(graph, nodeId, index) {
  if (index) return [...(index.get(nodeId) || [])];
  return [...new Set(Object.values(graph?.edges || {})
    .filter(edge => edge.type === "depends_on" && edge.from === nodeId)
    .map(edge => edge.to))];
}

export function blockingDependencies(graph, node, index) {
  const blocked = new Map(), owners = new Set();
  // A focused action inherits the dependency of its owning task.
  while (node && !owners.has(node.id)) {
    owners.add(node.id);
    for (const id of taskDependencyIds(graph, node.id, index)) {
      let dependency = graph.nodes[id];
      const seen = new Set();
      while (dependency && !seen.has(dependency.id)) {
        seen.add(dependency.id);
        const merged = dependency.user?.mergedInto || dependency.auto?.mergedInto;
        if (!merged) break;
        dependency = graph.nodes[merged];
      }
      if (dependency && !isNodeHidden(dependency) &&
          (dependency.user?.accepted || dependency.user?.status === "resolved")) continue;
      blocked.set(id, { node_id: id, title: dependency ? effectiveTitle(dependency) : id,
        missing: !dependency || isNodeHidden(dependency) });
    }
    node = graph.nodes[effectiveParentId(node)];
  }
  return [...blocked.values()];
}

function assertDependencyDag(edges) {
  const children = new Map(), state = new Map();
  for (const edge of edges) {
    if (edge.type !== "depends_on") continue;
    if (!children.has(edge.from)) children.set(edge.from, []);
    children.get(edge.from).push(edge.to);
  }
  // Iterative traversal also handles long imported chains.
  for (const start of children.keys()) {
    if (state.get(start) === 2) continue;
    const stack = [[start, false]];
    while (stack.length) {
      const [id, exit] = stack.pop();
      if (exit) { state.set(id, 2); continue; }
      if (state.get(id) === 1) throw new Error("任务依赖不能形成循环");
      if (state.get(id) === 2) continue;
      state.set(id, 1);
      stack.push([id, true]);
      for (const target of children.get(id) || []) stack.push([target, false]);
    }
  }
}

function validateTaskDependencies(graph, node, values) {
  if (!canHaveDependency(effectiveType(node)) || !Array.isArray(values)) {
    throw new Error("只能为任务或项目设置前置任务");
  }
  const ids = [...new Set(values)];
  for (const id of ids) {
    const target = graph.nodes[id];
    if (id === node.id || !target || isNodeHidden(target) || !canHaveDependency(effectiveType(target))) {
      throw new Error("前置任务不存在、已隐藏或与当前任务相同");
    }
    if (isDescendantOf(graph, target, node.id) || isDescendantOf(graph, node, id)) {
      throw new Error("父子任务不能互设依赖");
    }
  }
  assertDependencyDag([
    ...Object.values(graph.edges).filter(edge => edge.type !== "depends_on" || edge.from !== node.id),
    ...ids.map(to => ({ from: node.id, to, type: "depends_on" })),
  ]);
  return ids;
}

function dependencyProblem(graph, edge) {
  const from = graph.nodes[edge.from], to = graph.nodes[edge.to];
  if (!from || !to || isNodeHidden(from) || isNodeHidden(to)) return "前置任务不存在或已隐藏";
  if (!canHaveDependency(effectiveType(from)) || !canHaveDependency(effectiveType(to))) return "只能为任务或项目设置前置任务";
  if (edge.from === edge.to) return "任务不能依赖自身";
  if (isDescendantOf(graph, from, edge.to) || isDescendantOf(graph, to, edge.from))
    return "父子任务不能互设依赖";
  return "";
}

// Build the final relationship projection before touching the caller's graph.
// Historical invalid edges are tolerated only while their meaning is unchanged.
export function validateNodePatch(graph, nodeId, patch = {}) {
  const node = graph.nodes?.[nodeId];
  if (!node) throw Error("语义节点不存在");
  if (hasOwn(patch, "type") && !NODE_TYPES.includes(patch.type)) throw Error("节点类型无效");
  if (hasOwn(patch, "executionRoute") && !Object.hasOwn(EXECUTION_ROUTES, patch.executionRoute)) throw Error("执行方式无效");
  if (hasOwn(patch, "executionPhase") && patch.executionPhase &&
      !Object.hasOwn(EXECUTION_PHASES, patch.executionPhase)) throw Error("执行状态无效");
  if (hasOwn(patch, "order") && !Number.isFinite(Number(patch.order))) throw Error("节点顺序无效");
  if (hasOwn(patch, "waitingReminder")) normalizeReminder(patch.waitingReminder);
  if (hasOwn(patch, "estimatedMinutesP50") || hasOwn(patch, "estimatedMinutesP80")) {
    const p50 = hasOwn(patch, "estimatedMinutesP50") ? patch.estimatedMinutesP50 : Number(node.user?.estimatedMinutesP50) || 0;
    const p80 = hasOwn(patch, "estimatedMinutesP80") ? patch.estimatedMinutesP80 : Number(node.user?.estimatedMinutesP80) || 0;
    if (![p50, p80].some(value => value === null || value === undefined || value === "")) {
      if (![p50, p80].every(value => ESTIMATE_MINUTE_BUCKETS.includes(Number(value)))) throw Error("预计时长必须使用预设档位");
      if (Number(p80) < Number(p50)) throw Error("保守预计 P80 不能短于常规预计 P50");
    }
  }
  const candidate = { ...node, user: { ...node.user,
    ...(hasOwn(patch, "type") ? { type: patch.type } : {}),
    ...(hasOwn(patch, "parentId") ? { parentId: cleanText(patch.parentId) || null } : {}) } };
  const projected = { ...graph, nodes: { ...graph.nodes, [nodeId]: candidate }, edges: { ...graph.edges } };
  const parentId = effectiveParentId(candidate);
  if (hasOwn(patch, "parentId") && parentId !== effectiveParentId(node)) {
    if (parentId && (!graph.nodes[parentId] || isNodeHidden(graph.nodes[parentId]))) throw Error("父节点不存在或已隐藏");
    if (parentId && wouldCreateCycle(projected, nodeId, parentId)) throw Error("不能把节点移动到自己的子树中");
  }
  let dependencies = null;
  if (hasOwn(patch, "dependsOn")) {
    if (!Array.isArray(patch.dependsOn)) throw Error("前置任务必须是列表");
    dependencies = [...new Set(patch.dependsOn)];
    if (!canHaveDependency(effectiveType(candidate)) && dependencies.length) throw Error("只能为任务或项目设置前置任务");
    for (const [id, edge] of Object.entries(projected.edges)) {
      if (edge.type === "depends_on" && edge.from === nodeId) delete projected.edges[id];
    }
    dependencies.forEach((to, index) => {
      projected.edges[`draft-dependency-${index}`] = { from: nodeId, to, type: "depends_on" };
    });
  }
  const oldEdges = Object.values(graph.edges || {}).filter(edge => edge.type === "depends_on");
  const oldPairs = new Map(oldEdges.map(edge => [`${edge.from}\0${edge.to}`, edge]));
  const edges = Object.values(projected.edges).filter(edge => edge.type === "depends_on");
  for (const edge of edges) {
    const previous = oldPairs.get(`${edge.from}\0${edge.to}`);
    const problem = dependencyProblem(projected, edge);
    if (problem && (!previous || problem !== dependencyProblem(graph, previous))) throw Error(problem);
    if (hasOwn(patch, "type") && !canHaveDependency(effectiveType(candidate)) &&
        (edge.from === nodeId || edge.to === nodeId)) throw Error("含前置任务的节点必须保留为任务或项目");
  }
  // Only new links can introduce a dependency cycle; old unrelated imported
  // cycles must not turn a title edit into a repair of the entire graph.
  const outgoing = new Map();
  for (const edge of edges) {
    if (!outgoing.has(edge.from)) outgoing.set(edge.from, []);
    outgoing.get(edge.from).push(edge.to);
  }
  for (const edge of edges.filter(edge => !oldPairs.has(`${edge.from}\0${edge.to}`))) {
    const stack = [edge.to], seen = new Set();
    while (stack.length) {
      const id = stack.pop();
      if (id === edge.from) throw Error("任务依赖不能形成循环");
      if (seen.has(id)) continue;
      seen.add(id); stack.push(...(outgoing.get(id) || []));
    }
  }
  return { projected, dependencies };
}

export function relationCandidateReason(graph, nodeId, draft, kind, targetId) {
  try {
    if (kind === "merge") {
      const source = graph.nodes[nodeId], target = graph.nodes[targetId];
      if (!target || isNodeHidden(target) || targetId === nodeId) return "节点不存在、已隐藏或与当前相同";
      if (effectiveType(target) !== (draft?.type || effectiveType(source))) return "只能合并同类型节点";
      if (isDescendantOf(graph, source, targetId) || isDescendantOf(graph, target, nodeId)) return "不能合并祖先或后代";
    } else {
      const patch = { ...(draft || {}) };
      if (kind === "parent") patch.parentId = targetId || null;
      else patch.dependsOn = [...new Set([...(draft?.dependsOn || taskDependencyIds(graph, nodeId)), targetId])];
      validateNodePatch(graph, nodeId, patch);
    }
    return "";
  } catch (error) { return error.message; }
}

// One index per opened/refreshed selector, not one graph copy per candidate.
export function createRelationCandidateValidator(graph, nodeId, draft = {}, kind) {
  const node = graph.nodes[nodeId], dependencyEdges = Object.values(graph.edges || {}).filter(edge => edge.type === "depends_on");
  const descendants = new Set([nodeId]), children = new Map(), incoming = new Map();
  for (const candidate of Object.values(graph.nodes)) {
    const parent = effectiveParentId(candidate);
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(candidate.id);
  }
  const walk = [nodeId];
  while (walk.length) for (const id of children.get(walk.pop()) || []) {
    if (descendants.has(id)) continue;
    descendants.add(id); walk.push(id);
  }
  for (const edge of dependencyEdges) {
    if (!incoming.has(edge.to)) incoming.set(edge.to, []);
    incoming.get(edge.to).push(edge.from);
  }
  const cycleSources = new Set(), pending = [...(incoming.get(nodeId) || [])];
  while (pending.length) {
    const id = pending.pop(); if (cycleSources.has(id)) continue;
    cycleSources.add(id); pending.push(...(incoming.get(id) || []));
  }
  const nodes = Object.create(graph.nodes), edited = { ...node, user: { ...node?.user,
    ...(hasOwn(draft, "type") ? { type: draft.type } : {}),
    ...(hasOwn(draft, "parentId") ? { parentId: draft.parentId || null } : {}) } };
  nodes[nodeId] = edited;
  const projected = { ...graph, nodes };
  const finalDependencies = hasOwn(draft, "dependsOn") ? [
    ...dependencyEdges.filter(edge => edge.from !== nodeId),
    ...draft.dependsOn.map(to => ({ type: "depends_on", from: nodeId, to })),
  ] : dependencyEdges;
  const affected = finalDependencies.filter(edge => descendants.has(edge.from) || descendants.has(edge.to));
  return targetId => {
    try {
      if (!node || isNodeHidden(node)) return "源节点已删除或合并";
      const target = graph.nodes[targetId];
      if (kind === "parent") {
        if (targetId && (!target || isNodeHidden(target))) return "父节点不存在或已隐藏";
        if (targetId && descendants.has(targetId)) return "不能选择自身或后代";
        edited.user.parentId = targetId || null;
        for (const edge of affected) {
          const problem = dependencyProblem(projected, edge);
          const existed = dependencyEdges.some(old => old.from === edge.from && old.to === edge.to);
          if (problem && (!existed || problem !== dependencyProblem(graph, edge))) return problem;
        }
        return "";
      }
      if (!target || isNodeHidden(target) || targetId === nodeId) return "节点不存在、已隐藏或与当前相同";
      if (kind === "dependency") {
        const problem = dependencyProblem(projected, { from: nodeId, to: targetId });
        if (problem) return problem;
        return cycleSources.has(targetId) ? "任务依赖不能形成循环" : "";
      }
      if (effectiveType(node) !== effectiveType(target)) return "只能合并同类型节点";
      if (descendants.has(targetId) || isDescendantOf(graph, node, targetId)) return "不能合并祖先或后代";
      const mergeNodes = Object.create(graph.nodes);
      for (const id of children.get(nodeId) || []) {
        const child = graph.nodes[id]; if (isNodeHidden(child)) continue;
        mergeNodes[id] = { ...child, user: { ...child.user, parentId: targetId } };
      }
      const replacements = dependencyEdges.map(edge => ({ ...edge,
        from: edge.from === nodeId ? targetId : edge.from, to: edge.to === nodeId ? targetId : edge.to,
      })).filter(edge => edge.from !== edge.to);
      for (const edge of replacements) {
        const problem = dependencyProblem({ ...graph, nodes: mergeNodes }, edge);
        if (problem) return problem;
      }
      assertDependencyDag(replacements);
      return "";
    } catch (error) { return error.message; }
  };
}

// The next focus target after a task stops being actionable: the highest ranked
// review order first, then the earliest manual order as a fallback.
export function nextActionableTaskId(graph) {
  const openIds = openConversationNodeIds(graph);
  const ordered = Array.isArray(graph?.priority?.orderedTaskIds)
    ? graph.priority.orderedTaskIds
    : [];
  for (const taskId of ordered) {
    const node = graph?.nodes?.[taskId];
    if (node && isActionableTask(graph, node, openIds)) return taskId;
  }
  const fallback = Object.values(graph?.nodes || {})
    .filter((node) => isActionableTask(graph, node, openIds))
    .sort((a, b) => effectiveOrder(a) - effectiveOrder(b));
  return fallback[0]?.id || null;
}

export function effectiveParentId(node) {
  if (hasOwn(node?.user, "parentId")) {
    return node.user.parentId || null;
  }
  return node?.auto?.parentId || null;
}

export function effectiveOrder(node) {
  return Number.isFinite(node?.user?.order)
    ? node.user.order
    : Number.isFinite(node?.auto?.order)
      ? node.auto.order
      : 0;
}
export function isNodeHidden(node) {
  return Boolean(
    node?.user?.deleted ||
      node?.user?.mergedInto ||
      node?.auto?.mergedInto ||
      node?.auto?.agentEmpty ||
      node?.auto?.replaced
  );
}


export function effectiveMessageRefs(node) {
  const manual = node?.user?.messageRefs || [];
  const manualKeys = new Set(manual.map(messageRefKey));
  const refs = [
    ...(node?.auto?.messageRefs || []).filter(ref =>
      !ref?.contextSupplement || !manualKeys.has(messageRefKey(ref))),
    ...manual,
    ...(node?.source?.createdBy === "inbox" && node.source.inboxId
      ? [{ conversationId: "ctg-inbox", messageId: node.source.inboxId }] : [])
  ];
  const seen = new Set();
  const excluded = excludedMessageRefKeys(node);
  return refs.filter((ref) => {
    const key = messageRefKey(ref);
    if (!ref?.conversationId || !ref?.messageId || seen.has(key) || excluded.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

// Membership does not require materializing or deduplicating every source ref.
export function hasConversationRef(node, conversation) {
  const matches = typeof conversation === "string"
    ? id => id === conversation : id => conversation.has(id);
  if (node?.source?.createdBy === "inbox" && node.source.inboxId && matches("ctg-inbox")) return true;
  for (const refs of [node?.auto?.messageRefs, node?.user?.messageRefs]) {
    for (const ref of refs || []) {
      if (ref?.conversationId && ref.messageId && matches(ref.conversationId)) return true;
    }
  }
  return false;
}

// Inbox is a persistent conversation source. Project its owning Tasks and full
// branches without changing completion, parentage or manual order.
export function inboxConversationNodeIds(graph, { includeCompleted = true } = {}) {
  const nodes = graph?.nodes || {}, included = new Set(), seeds = new Set(), children = new Map();
  for (const node of Object.values(nodes)) {
    if (isNodeHidden(node)) continue;
    const parent = effectiveParentId(node);
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(node.id);
  }
  for (const source of Object.values(nodes)) {
    if (!hasConversationRef(source, "ctg-inbox")) continue;
    let node = source;
    const seen = new Set();
    while (node && !seen.has(node.id)) {
      seen.add(node.id);
      const merged = node.user?.mergedInto || node.auto?.mergedInto;
      if (merged) { node = nodes[merged]; continue; }
      if (isNodeHidden(node)) break;
      included.add(node.id);
      if (effectiveType(node) === "Task") { seeds.add(node.id); break; }
      node = nodes[effectiveParentId(node)];
    }
  }
  const queue = [...seeds], expanded = new Set();
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i];
    if (expanded.has(id)) continue;
    expanded.add(id); included.add(id);
    queue.push(...(children.get(id) || []));
  }
  for (const id of [...included]) {
    let node = nodes[id];
    const seen = new Set();
    while (node && !seen.has(node.id)) {
      seen.add(node.id);
      if (isNodeHidden(node)) break;
      included.add(node.id);
      node = nodes[effectiveParentId(node)];
    }
  }
  return includeCompleted ? included : excludeCompletedInboxNodes(nodes, included);
}

function excludeCompletedInboxNodes(nodes, included) {
  for (const id of included) {
    let node = nodes[id];
    const seen = new Set();
    while (node && !seen.has(node.id)) {
      seen.add(node.id);
      if (node.user?.accepted ||
          (["Task", "Project"].includes(effectiveType(node)) && node.user?.status === "resolved")) {
        included.delete(id); break;
      }
      node = nodes[effectiveParentId(node)];
    }
  }
  return included;
}

export function currentConversationIds(graph) {
  return new Set([...openSourceConversationIds(graph), "ctg-inbox"]);
}

// A native session can have historical wrapper tasks after completion/rebinding.
// Only its current wrapper participates in the live view; real nested work and
// branches shared with another live source keep their identities.
export function supersededAgentNodeIds(graph) {
  const nodes = graph.nodes || {}, active = currentConversationIds(graph), protectedIds = new Set();
  for (const [source, binding] of Object.entries(graph.bindings || {})) {
    if (!active.has(source)) continue;
    for (const id of [binding.taskId, binding.branchId]) {
      let node = nodes[id];
      const seen = new Set();
      while (node && !seen.has(node.id)) {
        seen.add(node.id); protectedIds.add(node.id);
        node = nodes[effectiveParentId(node)];
      }
    }
  }
  const shared = (node, ownerSource) => node.source?.inboxId || effectiveMessageRefs(node).some(ref =>
    ref.conversationId !== ownerSource && active.has(ref.conversationId));
  const roots = [];
  for (const node of Object.values(nodes)) {
    const source = node.source?.conversationId, current = graph.bindings?.[source]?.taskId;
    if (node.source?.createdBy !== "herdr" || !source?.startsWith("herdr:") ||
        !nodes[current] || current === node.id || protectedIds.has(node.id) || shared(node, source)) continue;
    let parent = nodes[effectiveParentId(node)];
    const seen = new Set([node.id]);
    while (parent && parent.id !== current && !seen.has(parent.id)) {
      seen.add(parent.id); parent = nodes[effectiveParentId(parent)];
    }
    if (parent?.id !== current) roots.push({ id: node.id, source });
  }
  const children = new Map(), hidden = new Set();
  for (const node of Object.values(nodes)) {
    const parent = effectiveParentId(node);
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(node.id);
  }
  for (let index = 0; index < roots.length; index++) {
    const { id, source } = roots[index];
    if (hidden.has(id) || protectedIds.has(id)) continue;
    if (shared(nodes[id], source)) {
      // A genuinely shared child needs its parent chain, never a floating root.
      let node = nodes[id];
      const seen = new Set();
      while (node && !seen.has(node.id)) {
        seen.add(node.id); protectedIds.add(node.id); hidden.delete(node.id);
        node = nodes[effectiveParentId(node)];
      }
      continue;
    }
    hidden.add(id);
    roots.push(...(children.get(id) || []).map(childId => ({ id: childId, source })));
  }
  return hidden;
}

export function openConversationNodeIds(graph, { includeAccepted = false } = {}) {
  const openConversationIds = new Set(
    [...openSourceConversationIds(graph), "ctg-inbox"]
  );
  const included = new Set();

  for (const conversationId of openConversationIds) {
    const binding = graph?.bindings?.[conversationId] || {};
    for (const nodeId of [
      binding.projectId,
      binding.taskId,
      binding.branchId
    ]) {
      const node = graph?.nodes?.[nodeId];
      if (node && !isNodeHidden(node)) included.add(nodeId);
    }
  }

  for (const node of Object.values(graph?.nodes || {})) {
    if (
      !isNodeHidden(node) &&
      (hasConversationRef(node, openConversationIds) ||
        // 悬浮窗建的和自己手动建的卡没有来源对话，做完之前一直算开着（12-23：手动建的以前会被藏掉）。
        (["desktop", "user"].includes(node.source?.createdBy) &&
          (includeAccepted || node.user?.status !== "resolved")))
    ) {
      included.add(node.id);
    }
  }

  // Saved execution steps belong to the visible task, not to a fabricated chat.
  const planChildren = new Map();
  for (const node of Object.values(graph?.nodes || {})) {
    if (node.source?.createdBy !== "execution-plan" || isNodeHidden(node)) continue;
    const parentId = effectiveParentId(node);
    if (!planChildren.has(parentId)) planChildren.set(parentId, []);
    planChildren.get(parentId).push(node.id);
  }
  const queue = [...included];
  for (let index = 0; index < queue.length; index++) {
    for (const id of planChildren.get(queue[index]) || []) {
      if (included.has(id)) continue;
      included.add(id);
      queue.push(id);
    }
  }

  for (const nodeId of [...included]) {
    let current = graph.nodes[nodeId];
    const seen = new Set();
    while (current) {
      const parentId = effectiveParentId(current);
      if (!parentId || seen.has(parentId)) break;
      const parent = graph.nodes[parentId];
      if (!parent || isNodeHidden(parent)) break;
      included.add(parentId);
      seen.add(parentId);
      current = parent;
    }
  }

  if (!includeAccepted) for (const nodeId of [...included]) {
    let current = graph.nodes[nodeId];
    const seen = new Set();
    while (current && !seen.has(current.id)) {
      if (current.user?.accepted) {
        included.delete(nodeId);
        break;
      }
      seen.add(current.id);
      current = graph.nodes[effectiveParentId(current)];
    }
  }

  // Completed Inbox branches live in history. Keep their identities available
  // for explicit recovery/show-accepted views without mixing them into work.
  const inboxIds = inboxConversationNodeIds(graph);
  const currentInboxIds = includeAccepted ? inboxIds
    : excludeCompletedInboxNodes(graph.nodes || {}, new Set(inboxIds));
  for (const id of inboxIds) if (!currentInboxIds.has(id)) included.delete(id);
  for (const id of currentInboxIds) included.add(id);
  for (const id of supersededAgentNodeIds(graph)) included.delete(id);
  return included;
}

function nodeDepth(graph, node) {
  let depth = 0;
  let current = node;
  const seen = new Set();
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    const parent = graph?.nodes?.[effectiveParentId(current)];
    if (!parent || isNodeHidden(parent)) break;
    depth += 1;
    current = parent;
  }
  return depth;
}

function conversationProjectionSeeds(graph, conversationId) {
  const binding = graph?.bindings?.[conversationId] || {};
  for (const nodeId of [binding.branchId, binding.taskId, binding.projectId]) {
    const node = graph?.nodes?.[nodeId];
    if (node && !isNodeHidden(node)) return [node];
  }
  return Object.values(graph?.nodes || {})
    .filter((node) =>
      !isNodeHidden(node) &&
      hasConversationRef(node, conversationId)
    )
    .sort((a, b) => nodeDepth(graph, b) - nodeDepth(graph, a));
}

// A page-local view may show waiting work without changing the global focus.
// Its wait control belongs to the nearest Task, preserving manual ancestry.
export function conversationBranch(graph, conversationId) {
  if (!conversationId) return { focus: null, task: null };
  const focus = conversationProjectionSeeds(graph, conversationId)
    .find(node => isNodeInOpenProjectionScope(graph, node)) || null;
  let current = focus, project = null;
  const seen = new Set();
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    if (effectiveType(current) === "Task") return { focus, task: current };
    if (!project && effectiveType(current) === "Project") project = current;
    current = graph?.nodes?.[effectiveParentId(current)];
  }
  return { focus, task: project };
}

function projectionRootForNode(graph, seed) {
  let current = seed;
  let highestProject = null;
  let highestTask = null;
  const seen = new Set();
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    const type = effectiveType(current);
    if (type === "Project") highestProject = current;
    if (type === "Task") highestTask = current;
    const parent = graph?.nodes?.[effectiveParentId(current)];
    if (!parent || isNodeHidden(parent)) break;
    current = parent;
  }
  return highestProject || highestTask;
}

function isNodeInOpenProjectionScope(graph, node) {
  const seen = new Set();
  let current = node;
  while (current && !seen.has(current.id)) {
    if (
      isNodeHidden(current) ||
      current.user?.accepted ||
      (["Task", "Project"].includes(effectiveType(current)) &&
        current.user?.status === "resolved")
    ) {
      return false;
    }
    seen.add(current.id);
    current = graph?.nodes?.[effectiveParentId(current)];
  }
  return true;
}

// Visible Inbox history must not become active work. AI status alone is not
// an explicit completion; user completion, acceptance and exclusion apply to
// the entire branch, including a manually focused descendant.
export function isNodeInFocusScope(graph, node) {
  if (!node || !isNodeInOpenProjectionScope(graph, node)) return false;
  const seen = new Set();
  let current = node;
  while (current && !seen.has(current.id)) {
    if (!humanTimelineTask(current) || (isNodeWaiting(current) && !humanAttention(current)) ||
        graph?.priority?.excludedTaskIds?.includes(current.id) ||
        graph?.priority?.items?.[current.id]?.decision === "exclude") return false;
    seen.add(current.id);
    current = graph?.nodes?.[effectiveParentId(current)];
  }
  return true;
}

// FocusFlow receives one execution entry per currently open ChatGPT
// conversation, collapsed to its highest Project (or highest Task when no
// Project exists). Message references are only a fallback when a conversation
// has no explicit binding; they must never fan one tab out into every Task it
// mentioned over time.
export function openConversationRootNodes(graph) {
  const conversationIds = new Set(
    [...openSourceConversationIds(graph)].filter(Boolean)
  );
  const roots = new Map();
  for (const conversationId of conversationIds) {
    for (const seed of conversationProjectionSeeds(graph, conversationId)) {
      if (
        !isNodeInOpenProjectionScope(graph, seed) ||
        isNodeInWaitingScope(graph, seed)
      ) {
        continue;
      }
      const root = projectionRootForNode(graph, seed);
      if (
        !root ||
        isNodeHidden(root) ||
        root.user?.accepted ||
        isNodeInWaitingScope(graph, root) ||
        root.user?.status === "resolved"
      ) {
        continue;
      }
      roots.set(root.id, root);
      break;
    }
  }
  return [...roots.values()];
}

function isDescendantOf(graph, node, ancestorId) {
  let current = node;
  const seen = new Set();
  while (current && !seen.has(current.id)) {
    if (current.id === ancestorId) return true;
    seen.add(current.id);
    current = graph?.nodes?.[effectiveParentId(current)];
  }
  return false;
}

function directNodeEstimate(graph, node) {
  const manualP50 = Number(node?.user?.estimatedMinutesP50) || 0;
  const manualP80 = Number(node?.user?.estimatedMinutesP80) || 0;
  if (manualP50 > 0 && manualP80 >= manualP50) {
    return {
      estimatedMinutesP50: manualP50,
      estimatedMinutesP80: manualP80,
      estimateModel: "manual",
      estimateBasis: "用户手动设置",
      estimateConfidence: "high",
      estimatedAt: String(node?.user?.estimateUpdatedAt || ""),
      estimateContextVersion: "manual",
      aggregateTaskCount: 1,
    };
  }
  const item = graph?.priority?.items?.[node?.id] || {};
  const p50 = Number(item.estimatedMinutesP50) || 0;
  const p80 = Number(item.estimatedMinutesP80) || 0;
  if (p50 <= 0 || p80 <= 0) return null;
  return {
    estimatedMinutesP50: p50,
    estimatedMinutesP80: Math.max(p50, p80),
    estimateModel: String(item.estimateModel || ""),
    estimateBasis: String(item.estimateBasis || ""),
    estimateConfidence: String(item.estimateConfidence || ""),
    estimatedAt: String(item.estimatedAt || ""),
    estimateContextVersion: String(item.estimateContextVersion || ""),
    aggregateTaskCount: 1,
  };
}

// Reuse task ancestry within a projection instead of scanning every node per card.
export function createTaskProjectionIndex(graph) {
  const nodes = Object.values(graph?.nodes || {}), tasksByAncestor = new Map();
  for (const node of nodes) {
    if (effectiveType(node) !== "Task") continue;
    let current = node;
    const seen = new Set();
    while (current && !seen.has(current.id)) {
      seen.add(current.id);
      if (!tasksByAncestor.has(current.id)) tasksByAncestor.set(current.id, []);
      tasksByAncestor.get(current.id).push(node);
      current = graph?.nodes?.[effectiveParentId(current)];
    }
  }
  return { nodes, tasksByAncestor, openIds: openConversationNodeIds(graph) };
}

// Projects sum actionable Tasks in the open projection unless directly estimated.
export function nodeEstimateSnapshot(graph, node, projection) {
  const direct = directNodeEstimate(graph, node);
  if (direct) return direct;
  if (effectiveType(node) !== "Project") {
    return {
      estimatedMinutesP50: 0,
      estimatedMinutesP80: 0,
      estimateModel: "",
      estimateBasis: "",
      estimateConfidence: "",
      estimatedAt: "",
      estimateContextVersion: "",
      aggregateTaskCount: 0,
    };
  }
  const openIds = projection?.openIds || openConversationNodeIds(graph);
  const estimates = (projection?.tasksByAncestor?.get(node.id) || (projection ? [] : Object.values(graph?.nodes || {})))
    .filter((candidate) =>
      effectiveType(candidate) === "Task" &&
      openIds.has(candidate.id) &&
      !isNodeHidden(candidate) &&
      !candidate.user?.accepted &&
      candidate.user?.status !== "resolved" &&
      !isNodeInWaitingScope(graph, candidate) &&
      isNodeInOpenProjectionScope(graph, candidate) &&
      isDescendantOf(graph, candidate, node.id)
    )
    .map((candidate) => directNodeEstimate(graph, candidate))
    .filter(Boolean);
  if (!estimates.length) return directNodeEstimate(graph, node) || {
    estimatedMinutesP50: 0,
    estimatedMinutesP80: 0,
    estimateModel: "",
    estimateBasis: "",
    estimateConfidence: "",
    estimatedAt: "",
    estimateContextVersion: "",
    aggregateTaskCount: 0,
  };
  const confidenceRank = { low: 0, medium: 1, high: 2 };
  const confidence = estimates.reduce(
    (lowest, item) =>
      (confidenceRank[item.estimateConfidence] ?? 0) <
      (confidenceRank[lowest] ?? 0)
        ? item.estimateConfidence
        : lowest,
    estimates[0].estimateConfidence || "low"
  );
  const models = new Set(estimates.map((item) => item.estimateModel).filter(Boolean));
  return {
    estimatedMinutesP50: estimates.reduce(
      (total, item) => total + item.estimatedMinutesP50,
      0
    ),
    estimatedMinutesP80: estimates.reduce(
      (total, item) => total + item.estimatedMinutesP80,
      0
    ),
    estimateModel: models.size === 1 ? [...models][0] : "aggregate",
    estimateBasis: `汇总当前打开分支中的 ${estimates.length} 个任务`,
    estimateConfidence: confidence || "low",
    estimatedAt: estimates
      .map((item) => item.estimatedAt)
      .filter(Boolean)
      .sort()
      .at(-1) || "",
    estimateContextVersion: `project-aggregate:${estimates
      .map((item) => item.estimateContextVersion)
      .join("|")}`,
    aggregateTaskCount: estimates.length,
  };
}

export function isNodeInActiveTaskScope(graph, node) {
  const seen = new Set();
  while (node && !seen.has(node.id)) {
    if (
      isNodeHidden(node) ||
      node.user?.accepted ||
      (["Task", "Project"].includes(effectiveType(node)) && effectiveStatus(node) === "resolved")
    ) {
      return false;
    }
    seen.add(node.id);
    node = graph.nodes[effectiveParentId(node)];
  }
  return true;
}

export function effectiveFocusNodeId(graph) {
  const candidates = [
    graph?.view?.userFocusNodeId,
    graph?.view?.autoFocusNodeId,
    graph?.now?.activeBranchId,
    graph?.now?.activeTaskId,
    graph?.now?.activeGoalId,
    graph?.now?.activeProjectId
  ];
  return (
    candidates.find((id) => {
      const node = graph?.nodes?.[id];
      return node && !isNodeHidden(node);
    }) || null
  );
}

function nextId(type) {
  const prefix = type.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`)
    .replace(/^_/, "");
  const suffix = globalThis.crypto?.randomUUID
    ? globalThis.crypto.randomUUID().slice(0, 12)
    : `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  return `${prefix}_${suffix}`;
}

function safePatchId(value) {
  const id = cleanText(value);
  return /^[A-Za-z0-9_-]{3,120}$/.test(id) ? id : "";
}

function normalizeMessageRefs(messageIds, conversationId) {
  if (!conversationId || !Array.isArray(messageIds)) {
    return [];
  }
  return messageIds
    .map(cleanText)
    .filter(Boolean)
    .map((messageId) => ({ conversationId, messageId }));
}

function mergeMessageRefs(existing, incoming) {
  const direct = new Set((incoming || []).filter(ref => !ref?.contextSupplement).map(messageRefKey));
  const refs = [...(existing || []).map(ref => {
    if (!ref?.contextSupplement || !direct.has(messageRefKey(ref))) return ref;
    const { contextSupplement, ...original } = ref;
    return original;
  }), ...(incoming || [])];
  const seen = new Set();
  return refs.filter((ref) => {
    const key = messageRefKey(ref);
    if (!ref?.conversationId || !ref?.messageId || seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

export function isUserParentLocked(node) {
  // A manual sibling order belongs to its parent group. Moving just that
  // sibling automatically would also undo the user's structural edit.
  return Boolean(
    node.user?.locked ||
    node.user?.lockedFields?.parentId ||
    node.user?.lockedFields?.order ||
    hasOwn(node.user, "parentId") ||
    hasOwn(node.user, "order")
  );
}

// True when the user placed this node's slot themselves (drag / ←→). The canvas
// must then keep that slot instead of re-sorting the row by AI priority rank;
// otherwise a manual drag looks like it did nothing.
export function hasUserOrder(node) {
  if (typeof node?.user?.manualOrder === "boolean") return node.user.manualOrder;
  return node?.source?.createdBy !== "user" &&
    (hasOwn(node?.user, "order") || Boolean(node?.user?.lockedFields?.order));
}

function autoFieldMutable(node, field) {
  return (
    !node.user?.locked &&
    !isNodeHidden(node) &&
    !(field === "parentId" && isUserParentLocked(node)) &&
    !node.user?.lockedFields?.[field]
  );
}

function applyAutoNodeFields(node, patchNode, conversationId) {
  const title = cleanText(patchNode.title);
  if (title && autoFieldMutable(node, "title")) {
    node.auto.title = title;
  }

  if (patchNode.summary != null && autoFieldMutable(node, "summary")) {
    node.auto.summary = cleanText(patchNode.summary);
  }

  if (
    NODE_STATUSES.includes(patchNode.status) &&
    autoFieldMutable(node, "status")
  ) {
    node.auto.status = patchNode.status;
  }

  if (patchNode.parent_id != null && autoFieldMutable(node, "parentId")) {
    node.auto.parentId = cleanText(patchNode.parent_id) || null;
  }
  if (patchNode.order != null && autoFieldMutable(node, "order")) {
    const order = Number(patchNode.order);
    if (Number.isFinite(order)) node.auto.order = order;
  }

  const messageRefs = normalizeMessageRefs(
    patchNode.source_message_ids,
    conversationId
  );
  if (messageRefs.length) {
    const excluded = excludedMessageRefKeys(node);
    node.auto.messageRefs = mergeMessageRefs(node.auto.messageRefs, messageRefs)
      .filter(ref => !excluded.has(messageRefKey(ref)));
  }

  node.auto.updatedAt = Date.now();
}

function resolvePatchId(idMap, value) {
  const id = safePatchId(value);
  return idMap[id] || id;
}

function findAncestor(graph, nodeId, type) {
  let current = graph.nodes[nodeId];
  const seen = new Set();

  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    if (effectiveType(current) === type) {
      return current;
    }
    current = graph.nodes[effectiveParentId(current)];
  }

  return null;
}

function snapshotTask(graph, task) {
  const conclusion = graph.nodes[graph.now.currentConclusionId];
  const question = graph.nodes[graph.now.currentQuestionId];
  const nextAction = graph.nodes[graph.now.nextActionId];
  const summaryNode = conclusion || question || nextAction || task;

  task.auto.resume = {
    summary: effectiveTitle(summaryNode),
    conclusionId: conclusion?.id || null,
    questionId: question?.id || null,
    nextActionId: nextAction?.id || null,
    branchId: graph.now.activeBranchId || null,
    savedAt: Date.now()
  };
}

function deriveTaskContext(graph, task) {
  const goal = findAncestor(graph, task.id, "Goal");
  const project = findAncestor(graph, task.id, "Project");
  graph.now.activeGoalId = goal?.id || null;
  graph.now.activeProjectId = project?.id || null;
}

export function activateTask(graph, taskId) {
  const task = graph.nodes[taskId];
  if (
    !task ||
    effectiveType(task) !== "Task" ||
    isNodeHidden(task)
  ) {
    return false;
  }

  const previous = graph.nodes[graph.now.activeTaskId];
  if (
    previous &&
    previous.id !== task.id &&
    effectiveType(previous) === "Task"
  ) {
    snapshotTask(graph, previous);
    if (autoFieldMutable(previous, "status")) {
      previous.auto.status = "parked";
      previous.auto.updatedAt = Date.now();
    }
  }

  graph.now.activeTaskId = task.id;
  deriveTaskContext(graph, task);
  if (autoFieldMutable(task, "status")) {
    task.auto.status = "active";
    task.auto.updatedAt = Date.now();
  }

  const resume = task.auto.resume || {};
  graph.now.activeBranchId = resume.branchId || null;
  graph.now.currentConclusionId = resume.conclusionId || null;
  graph.now.currentQuestionId = resume.questionId || null;
  graph.now.nextActionId = resume.nextActionId || null;
  return true;
}

function applyActiveNode(graph, nodeId) {
  const node = graph.nodes[nodeId];
  if (!node || isNodeHidden(node)) {
    return;
  }

  const type = effectiveType(node);
  if (type === "Project") graph.now.activeProjectId = node.id;
  if (type === "Goal") graph.now.activeGoalId = node.id;
  if (type === "Branch") graph.now.activeBranchId = node.id;
  if (type === "Conclusion") graph.now.currentConclusionId = node.id;
  if (type === "Question") graph.now.currentQuestionId = node.id;
  if (type === "NextAction") graph.now.nextActionId = node.id;
}

function setNowField(graph, field, nodeId) {
  const expectedType = NOW_SLOTS[field];
  const node = graph.nodes[nodeId];
  if (!nodeId) {
    graph.now[field] = null;
    return;
  }
  if (
    effectiveType(node) === expectedType &&
    !isNodeHidden(node)
  ) {
    graph.now[field] = node.id;
  }
}

function addEdge(graph, edgeInput, idMap, conversationId) {
  const from = resolvePatchId(idMap, edgeInput.from);
  const to = resolvePatchId(idMap, edgeInput.to);
  const type = cleanText(edgeInput.type);
  if (
    !graph.nodes[from] ||
    !graph.nodes[to] ||
    isNodeHidden(graph.nodes[from]) ||
    isNodeHidden(graph.nodes[to]) ||
    !EDGE_TYPES.includes(type) ||
    type === "depends_on"
  ) {
    return false;
  }

  const duplicate = Object.values(graph.edges).find(
    (edge) => edge.from === from && edge.to === to && edge.type === type
  );
  const messageRefs = normalizeMessageRefs(
    edgeInput.source_message_ids,
    conversationId
  );

  if (duplicate) {
    duplicate.auto = duplicate.auto || {};
    duplicate.auto.messageRefs = mergeMessageRefs(
      duplicate.auto.messageRefs,
      messageRefs
    );
    duplicate.auto.updatedAt = Date.now();
  } else {
    const id = nextId("edge");
    graph.edges[id] = {
      id,
      from,
      to,
      type,
      source: { createdAt: Date.now() },
      auto: {
        messageRefs,
        updatedAt: Date.now()
      },
      user: {}
    };
  }

  if (type === "parent_of") {
    const child = graph.nodes[to];
    if (autoFieldMutable(child, "parentId")) {
      child.auto.parentId = from;
      child.auto.updatedAt = Date.now();
    }
  }
  return true;
}

export function applySemanticPatch(graphValue, patchValue, context = {}) {
  const graph = normalizeGraph(graphValue);
  const patch = patchValue && typeof patchValue === "object" ? patchValue : {};
  const conversationId = cleanText(context.conversationId);
  const idMap = {};
  let addedNodes = 0;
  let updatedNodes = 0;
  let addedEdges = 0;

  for (const item of Array.isArray(patch.add_nodes) ? patch.add_nodes : []) {
    if (!NODE_TYPES.includes(item?.type)) {
      continue;
    }

    const requestedId = safePatchId(item.id);
    let id = requestedId || nextId(item.type);
    if (graph.nodes[id] && effectiveType(graph.nodes[id]) !== item.type) {
      id = nextId(item.type);
    }
    if (requestedId) {
      idMap[requestedId] = id;
    }

    let node = graph.nodes[id];
    if (isNodeHidden(node) || isManualDesktopTask(node)) {
      continue;
    }
    if (!node) {
      node = {
        id,
        type: item.type,
        source: { createdAt: Date.now() },
        auto: {
          status: item.type === "Parked" ? "parked" : "normal",
          order: Object.keys(graph.nodes).length,
          messageRefs: []
        },
        user: { lockedFields: {}, messageRefs: [] }
      };
      graph.nodes[id] = node;
      addedNodes += 1;
    }
    applyAutoNodeFields(node, item, conversationId);
  }

  for (const item of Array.isArray(patch.update_nodes) ? patch.update_nodes : []) {
    const id = resolvePatchId(idMap, item?.id);
    const node = graph.nodes[id];
    if (!node || isNodeHidden(node) || isManualDesktopTask(node)) {
      continue;
    }
    applyAutoNodeFields(node, item, conversationId);
    updatedNodes += 1;
  }

  for (const edge of Array.isArray(patch.add_edges) ? patch.add_edges : []) {
    if (addEdge(graph, edge || {}, idMap, conversationId)) {
      addedEdges += 1;
    }
  }

  const requestedTaskId = resolvePatchId(
    idMap,
    patch.now?.active_task_id || ""
  );
  const activeNodeId = resolvePatchId(idMap, patch.active_node);
  const activeNode = graph.nodes[activeNodeId];
  const activeNodeTask =
    effectiveType(activeNode) === "Task"
      ? activeNode
      : activeNode
        ? findAncestor(graph, activeNode.id, "Task")
        : null;
  const taskToActivate = requestedTaskId || activeNodeTask?.id || "";
  if (taskToActivate) activateTask(graph, taskToActivate);

  if (activeNodeId) {
    applyActiveNode(graph, activeNodeId);
  }

  const autoFocusNodeId =
    graph.now.activeBranchId || graph.now.activeTaskId || activeNodeId;
  if (
    autoFocusNodeId &&
    graph.nodes[autoFocusNodeId] &&
    !isNodeHidden(graph.nodes[autoFocusNodeId])
  ) {
    graph.view.autoFocusNodeId = autoFocusNodeId;
  }

  for (const [patchField, graphField] of Object.entries(PATCH_NOW_FIELDS)) {
    if (patch.now?.[patchField] == null || graphField === "activeTaskId") {
      continue;
    }
    setNowField(
      graph,
      graphField,
      resolvePatchId(idMap, patch.now[patchField])
    );
  }

  if (conversationId) {
    const current = graph.bindings[conversationId] || {};
    const binding = patch.conversation_binding || {};
    const projectId = resolvePatchId(idMap, binding.project_id);
    const taskId = resolvePatchId(idMap, binding.task_id);
    const branchId = resolvePatchId(idMap, binding.branch_id);
    if (projectId || taskId || branchId || taskToActivate) {
      graph.bindings[conversationId] = {
        ...current,
        projectId:
          projectId ||
          current.projectId ||
          (taskToActivate ? graph.now.activeProjectId : null),
        taskId: taskId || current.taskId || taskToActivate || null,
        branchId:
          branchId ||
          current.branchId ||
          (taskToActivate ? graph.now.activeBranchId : null),
        updatedAt: Date.now()
      };
    }
  }

  return { graph, addedNodes, updatedNodes, addedEdges };
}

export function patchUserNode(graphValue, nodeId, patch = {}) {
  const waitingReminder = hasOwn(patch, "waitingReminder") ? normalizeReminder(patch.waitingReminder) : undefined;
  const decoded = decodeStoredGraph(graphValue) || emptyGraph();
  const { dependencies } = validateNodePatch(decoded, nodeId, patch);
  const graph = normalizeGraph(decoded);
  const node = graph.nodes[nodeId];

  node.user = node.user || { lockedFields: {}, messageRefs: [] };
  node.user.lockedFields = node.user.lockedFields || {};
  if (waitingReminder !== undefined) {
    if (waitingReminder) node.user.waitingReminder = waitingReminder;
    else delete node.user.waitingReminder;
    node.user.lockedFields.waitingReminder = true;
  }
  if (dependencies) {
    for (const [id, edge] of Object.entries(graph.edges)) {
      if (edge.type === "depends_on" && edge.from === nodeId && !dependencies.includes(edge.to)) {
        delete graph.edges[id];
      }
    }
    const existing = new Set(taskDependencyIds(graph, nodeId));
    for (const to of dependencies) {
      if (existing.has(to)) continue;
      const id = nextId("edge");
      graph.edges[id] = { id, from: nodeId, to, type: "depends_on",
        source: { createdAt: Date.now() }, auto: {}, user: { locked: true } };
    }
  }

  if (hasOwn(patch, "executionRoute")) {
    if (!Object.hasOwn(EXECUTION_ROUTES, patch.executionRoute)) throw new Error("执行方式无效");
    node.user.executionRoute = patch.executionRoute;
    node.user.executionRouteAt = Date.now();
    delete node.user.executionReceiptId;
    node.user.keep = patch.executionRoute !== "defer";
  }
  if (hasOwn(patch, "executionReceiptId")) {
    node.user.executionReceiptId = String(patch.executionReceiptId || "");
  }
  if (hasOwn(patch, "executionPhase")) {
    if (patch.executionPhase && !Object.hasOwn(EXECUTION_PHASES, patch.executionPhase)) throw new Error("执行状态无效");
    node.user.executionPhase = patch.executionPhase || "";
  }

  if (hasOwn(patch, "title")) {
    const title = cleanText(patch.title);
    if (title) {
      node.user.title = title;
      node.user.lockedFields.title = true;
    } else {
      delete node.user.title;
      delete node.user.lockedFields.title;
    }
  }

  if (hasOwn(patch, "summary")) {
    const summary = cleanText(patch.summary);
    if (summary) {
      node.user.summary = summary;
      node.user.lockedFields.summary = true;
    } else {
      delete node.user.summary;
      delete node.user.lockedFields.summary;
    }
  }

  if (hasOwn(patch, "type")) {
    if (!NODE_TYPES.includes(patch.type)) {
      throw new Error("节点类型无效");
    }
    node.user.type = patch.type;
    node.user.lockedFields.type = true;
  }

  if (hasOwn(patch, "status")) {
    if (NODE_STATUSES.includes(patch.status)) {
      node.user.status = patch.status;
      node.user.lockedFields.status = true;
    } else {
      delete node.user.status;
      delete node.user.lockedFields.status;
    }
  }

  if (hasOwn(patch, "parentId")) {
    const parentId = cleanText(patch.parentId);
    if (parentId && !graph.nodes[parentId]) {
      throw new Error("父节点不存在");
    }
    if (parentId && wouldCreateCycle(graph, nodeId, parentId)) {
      throw new Error("不能把节点移动到自己的子树中");
    }
    node.user.parentId = parentId || null;
    node.user.lockedFields.parentId = true;
  }

  if (hasOwn(patch, "order")) {
    const order = Number(patch.order);
    if (!Number.isFinite(order)) {
      throw new Error("节点顺序无效");
    }
    node.user.order = order;
    node.user.manualOrder = true;
    node.user.lockedFields.order = true;
  }

  if (hasOwn(patch, "locked")) {
    node.user.locked = Boolean(patch.locked);
  }

  if (hasOwn(patch, "waiting")) {
    if (patch.waiting) {
      node.user.waiting = true;
      node.user.waitingAt = Date.now();
    } else {
      delete node.user.waiting;
      delete node.user.waitingAt;
    }
  }

  if (hasOwn(patch, "focusflowTimeline")) {
    node.user.focusflowTimeline = Boolean(patch.focusflowTimeline);
  }

  if (hasOwn(patch, "priority") && effectiveUserPriority(node) !== "extreme") {
    const priority = normalizeUserPriority(patch.priority);
    if (priority) {
      node.user.priority = priority;
      node.user.prioritySetAt = Date.now();
    } else {
      delete node.user.priority;
      delete node.user.prioritySetAt;
    }
  }

  // 长期目标通道：手动设定后 AI 不再改；"" 交还给 AI。
  if (hasOwn(patch, "goalChannel")) {
    const channel = normalizeGoalChannel(patch.goalChannel);
    if (channel) {
      node.user.goalChannel = channel;
      node.user.goalChannelSetAt = Date.now();
    } else {
      delete node.user.goalChannel;
      delete node.user.goalChannelSetAt;
    }
  }

  if (
    hasOwn(patch, "estimatedMinutesP50") ||
    hasOwn(patch, "estimatedMinutesP80")
  ) {
    const currentP50 = Number(node.user.estimatedMinutesP50) || 0;
    const currentP80 = Number(node.user.estimatedMinutesP80) || 0;
    const rawP50 = hasOwn(patch, "estimatedMinutesP50")
      ? patch.estimatedMinutesP50
      : currentP50;
    const rawP80 = hasOwn(patch, "estimatedMinutesP80")
      ? patch.estimatedMinutesP80
      : currentP80;
    const cleared =
      rawP50 === null || rawP50 === undefined || rawP50 === "" ||
      rawP80 === null || rawP80 === undefined || rawP80 === "";
    if (cleared) {
      delete node.user.estimatedMinutesP50;
      delete node.user.estimatedMinutesP80;
      delete node.user.estimateUpdatedAt;
    } else {
      const p50 = Number(rawP50);
      const p80 = Number(rawP80);
      if (
        !ESTIMATE_MINUTE_BUCKETS.includes(p50) ||
        !ESTIMATE_MINUTE_BUCKETS.includes(p80)
      ) {
        throw new Error("预计时长必须使用预设档位");
      }
      if (p80 < p50) {
        throw new Error("保守预计 P80 不能短于常规预计 P50");
      }
      node.user.estimatedMinutesP50 = p50;
      node.user.estimatedMinutesP80 = p80;
      node.user.estimateUpdatedAt = Date.now();
    }
  }

  if (hasOwn(patch, "keep")) {
    if (patch.keep) {
      node.user.keep = true;
      node.user.keepAt = Date.now();
    } else {
      delete node.user.keep;
      delete node.user.keepAt;
    }
  }

  // A manual priority-list slot, set by dragging a task in the priority rail.
  // null clears the pin so the AI orders that task freely again.
  if (hasOwn(patch, "priorityRank")) {
    const raw = patch.priorityRank;
    // Number(null) is 0, which would silently pin a released task to slot 0.
    const cleared = raw === null || raw === undefined || raw === "";
    const rank = Number(raw);
    if (!cleared && Number.isInteger(rank) && rank >= 0) {
      node.user.priorityRank = rank;
      node.user.priorityRankSetAt = Date.now();
    } else {
      delete node.user.priorityRank;
      delete node.user.priorityRankSetAt;
    }
  }

  if (hasOwn(patch, "accepted")) {
    node.user.accepted = Boolean(patch.accepted);
  }

  node.user.updatedAt = Date.now();
  return graph;
}

function liveNodes(graph) {
  return Object.values(graph.nodes).filter(
    (node) => !isNodeHidden(node)
  );
}

function wouldCreateCycle(graph, nodeId, parentId) {
  let currentId = parentId;
  const seen = new Set();
  while (currentId && !seen.has(currentId)) {
    if (currentId === nodeId) return true;
    seen.add(currentId);
    currentId = effectiveParentId(graph.nodes[currentId]);
  }
  return false;
}

function setUserOrder(node, order, manual = true) {
  node.user = node.user || {};
  node.user.manualOrder = manual || hasUserOrder(node);
  node.user.lockedFields = node.user.lockedFields || {};
  node.user.order = order;
  node.user.lockedFields.order = true;
  node.user.updatedAt = Date.now();
}

function reorderAt(graph, nodeId, parentId, index, manual = true) {
  const node = graph.nodes[nodeId];
  const siblings = liveNodes(graph)
    .filter(
      (item) =>
        item.id !== nodeId && effectiveParentId(item) === (parentId || null)
    )
    .sort((a, b) => effectiveOrder(a) - effectiveOrder(b));
  const insertAt = Math.max(0, Math.min(Number(index), siblings.length));
  siblings.splice(insertAt, 0, node);
  siblings.forEach((item, order) => setUserOrder(item, order, manual));
}

export function createUserNode(graphValue, input = {}) {
  const waitingReminder = normalizeReminder(input.waitingReminder);
  const graph = normalizeGraph(graphValue);
  const type = NODE_TYPES.includes(input.type) ? input.type : "Task";
  const parentId = cleanText(input.parentId);
  if (parentId && !graph.nodes[parentId]) {
    throw new Error("父节点不存在");
  }

  const id = nextId(type);
  const title = cleanText(input.title) || "新节点";
  const summary = cleanText(input.summary);
  const hasUserStatus =
    hasOwn(input, "status") && NODE_STATUSES.includes(input.status);
  const userPriority = normalizeUserPriority(input.priority);
  const hasUserLocked = hasOwn(input, "locked");
  const siblings = liveNodes(graph).filter(
    (node) => effectiveParentId(node) === (parentId || null)
  );
  const order =
    Number.isFinite(Number(input.order))
      ? Number(input.order)
      : siblings.length;

  graph.nodes[id] = {
    id,
    type,
    source: { createdAt: Date.now(), createdBy: "user" },
    auto: { status: "normal", messageRefs: [] },
    user: {
      type,
      title,
      summary,
      parentId: parentId || null,
      order,
      manualOrder: false,
      lockedFields: {
        type: true,
        title: true,
        summary: true,
        parentId: true,
        order: true
      },
      messageRefs: [],
      updatedAt: Date.now()
    }
  };
  if (hasUserStatus) {
    graph.nodes[id].user.status = input.status;
    graph.nodes[id].user.lockedFields.status = true;
  }
  if (userPriority) {
    graph.nodes[id].user.priority = userPriority;
    graph.nodes[id].user.prioritySetAt = Date.now();
  }
  if (hasUserLocked) {
    graph.nodes[id].user.locked = Boolean(input.locked);
  }
  if (waitingReminder) {
    graph.nodes[id].user.waitingReminder = waitingReminder;
    graph.nodes[id].user.lockedFields.waitingReminder = true;
  }
  if (type === "Task" && input.waiting === true) {
    graph.nodes[id].user.waiting = true;
    graph.nodes[id].user.waitingAt =
      Number.isFinite(Number(input.waitingAt)) && Number(input.waitingAt) > 0
        ? Number(input.waitingAt)
        : Date.now();
  }
  reorderAt(graph, id, parentId || null, order, false);
  return { graph, nodeId: id };
}

export function reparentUserNode(graphValue, nodeId, parentIdValue, index) {
  const graph = normalizeGraph(graphValue);
  const node = graph.nodes[nodeId];
  const parentId = cleanText(parentIdValue) || null;
  if (!node || isNodeHidden(node)) {
    throw new Error("语义节点不存在");
  }
  if (parentId && !graph.nodes[parentId]) {
    throw new Error("父节点不存在");
  }
  if (parentId && wouldCreateCycle(graph, nodeId, parentId)) {
    throw new Error("不能把节点移动到自己的子树中");
  }

  node.user = node.user || {};
  node.user.lockedFields = node.user.lockedFields || {};
  node.user.parentId = parentId;
  node.user.lockedFields.parentId = true;
  node.user.updatedAt = Date.now();
  const targetSiblings = liveNodes(graph).filter(
    (item) =>
      item.id !== nodeId && effectiveParentId(item) === (parentId || null)
  );
  reorderAt(
    graph,
    nodeId,
    parentId,
    Number.isFinite(Number(index)) ? Number(index) : targetSiblings.length
  );
  return graph;
}

// Apply a drag by target identity instead of trusting a numeric index captured
// from an older render. orderedSiblingIds is accepted only when it still covers
// the complete live row; otherwise the target-relative fallback preserves any
// sibling that appeared while the drag request was in flight.
export function applyUserNodeDrop(graphValue, input = {}) {
  let graph = normalizeGraph(graphValue);
  const nodeId = String(input.nodeId || "");
  const targetId = String(input.targetId || "");
  const position = ["before", "after", "inside"].includes(input.position)
    ? input.position
    : "";
  const node = graph.nodes[nodeId];
  const target = graph.nodes[targetId];
  if (!node || isNodeHidden(node) || !target || isNodeHidden(target)) {
    throw new Error("拖动节点不存在");
  }
  if (nodeId === targetId) {
    throw new Error("不能把节点移动到自身");
  }
  if (!position) {
    throw new Error("拖动位置无效");
  }

  const parentId =
    position === "inside" ? targetId : effectiveParentId(target) || null;
  const siblings = liveNodes(graph)
    .filter(
      (item) =>
        item.id !== nodeId &&
        effectiveParentId(item) === (parentId || null)
    )
    .sort(
      (a, b) =>
        effectiveOrder(a) - effectiveOrder(b) ||
        String(a.id).localeCompare(String(b.id))
    );
  const targetIndex = siblings.findIndex((item) => item.id === targetId);
  const index =
    position === "inside"
      ? siblings.length
      : targetIndex + (position === "after" ? 1 : 0);
  graph = reparentUserNode(graph, nodeId, parentId, index);

  let row = liveNodes(graph)
    .filter((item) => effectiveParentId(item) === (parentId || null))
    .sort(
      (a, b) =>
        effectiveOrder(a) - effectiveOrder(b) ||
        String(a.id).localeCompare(String(b.id))
    );
  if (position !== "inside" && Array.isArray(input.orderedSiblingIds)) {
    const requested = [...new Set(input.orderedSiblingIds.map(String))];
    const actual = new Set(row.map((item) => item.id));
    if (
      requested.length === row.length &&
      requested.every((id) => actual.has(id)) &&
      requested.includes(nodeId) &&
      requested.includes(targetId)
    ) {
      row = requested.map((id) => graph.nodes[id]);
      row.forEach((item, order) => setUserOrder(item, order));
    }
  }

  return {
    graph,
    parentId,
    changedNodeIds: row.map((item) => item.id)
  };
}

export function moveUserNode(graphValue, nodeId, direction) {
  const graph = normalizeGraph(graphValue);
  const node = graph.nodes[nodeId];
  if (!node) {
    throw new Error("语义节点不存在");
  }

  const parentId = effectiveParentId(node);
  const siblings = liveNodes(graph)
    .filter(
      (item) => effectiveParentId(item) === parentId
    )
    .sort((a, b) => effectiveOrder(a) - effectiveOrder(b));
  const index = siblings.findIndex((item) => item.id === nodeId);
  const target = direction === "up" ? index - 1 : index + 1;
  if (index < 0 || target < 0 || target >= siblings.length) {
    return graph;
  }

  const [moving] = siblings.splice(index, 1);
  siblings.splice(target, 0, moving);
  siblings.forEach((item, order) => setUserOrder(item, order));
  return graph;
}

export function deleteUserNode(graphValue, nodeId) {
  const graph = normalizeGraph(graphValue);
  const node = graph.nodes[nodeId];
  if (!node || isNodeHidden(node)) {
    throw new Error("语义节点不存在");
  }

  const parentId = effectiveParentId(node);
  const siblings = liveNodes(graph)
    .filter(
      (item) =>
        item.id !== nodeId && effectiveParentId(item) === (parentId || null)
    )
    .sort((a, b) => effectiveOrder(a) - effectiveOrder(b));
  const promoted = liveNodes(graph)
    .filter((item) => effectiveParentId(item) === nodeId)
    .sort((a, b) => effectiveOrder(a) - effectiveOrder(b));
  const insertAt = Math.max(
    0,
    Math.min(
      siblings.length,
      liveNodes(graph)
        .filter(
          (item) => effectiveParentId(item) === (parentId || null)
        )
        .sort((a, b) => effectiveOrder(a) - effectiveOrder(b))
        .findIndex((item) => item.id === nodeId)
    )
  );

  promoted.forEach((child) => {
    child.user = child.user || {};
    child.user.lockedFields = child.user.lockedFields || {};
    child.user.parentId = parentId || null;
    child.user.lockedFields.parentId = true;
    child.user.updatedAt = Date.now();
  });
  siblings.splice(insertAt, 0, ...promoted);
  siblings.forEach((item, order) => setUserOrder(item, order, false));

  node.user = node.user || {};
  node.user.deleted = true;
  node.user.locked = true;
  node.user.lockedFields = Object.fromEntries(
    ["type", "title", "summary", "status", "parentId", "order"].map(
      (field) => [field, true]
    )
  );
  node.user.updatedAt = Date.now();

  for (const [edgeId, edge] of Object.entries(graph.edges)) {
    if (edge.from === nodeId || edge.to === nodeId) {
      delete graph.edges[edgeId];
    }
  }
  for (const [field, value] of Object.entries(graph.now)) {
    if (value === nodeId) graph.now[field] = null;
  }
  if (graph.view.userFocusNodeId === nodeId) {
    graph.view.userFocusNodeId = parentId || null;
  }
  if (graph.view.autoFocusNodeId === nodeId) {
    graph.view.autoFocusNodeId = parentId || null;
  }
  for (const binding of Object.values(graph.bindings)) {
    if (binding.projectId === nodeId) binding.projectId = null;
    if (binding.taskId === nodeId) binding.taskId = null;
    if (binding.branchId === nodeId) binding.branchId = null;
  }
  return graph;
}

export function captureDeleteUndo(graphValue, nodeId) {
  const graph = normalizeGraph(graphValue);
  const node = graph.nodes[nodeId];
  if (!node || isNodeHidden(node)) {
    throw new Error("语义节点不存在");
  }

  const promotedChildren = liveNodes(graph)
    .filter((item) => effectiveParentId(item) === nodeId)
    .map((item) => ({ id: item.id }));

  const edges = Object.values(graph.edges)
    .filter((edge) => edge.from === nodeId || edge.to === nodeId)
    .map((edge) => JSON.parse(JSON.stringify(edge)));

  const nowSlots = Object.entries(graph.now)
    .filter(([, value]) => value === nodeId)
    .map(([field]) => field);

  const bindings = Object.entries(graph.bindings)
    .filter(
      ([, binding]) =>
        binding.projectId === nodeId ||
        binding.taskId === nodeId ||
        binding.branchId === nodeId
    )
    .map(([conversationId, binding]) => ({
      conversationId,
      binding: JSON.parse(JSON.stringify(binding))
    }));

  return {
    nodeId,
    node: JSON.parse(JSON.stringify(node)),
    edges,
    promotedChildren,
    nowSlots,
    userFocusWasNode: graph.view?.userFocusNodeId === nodeId,
    autoFocusWasNode: graph.view?.autoFocusNodeId === nodeId,
    bindings
  };
}

export function restoreDeletedNode(graphValue, undo) {
  const graph = normalizeGraph(graphValue);
  if (!undo?.nodeId || !undo?.node?.id) {
    throw new Error("撤回信息无效");
  }
  const existing = graph.nodes[undo.nodeId];
  if (existing && !isNodeHidden(existing)) {
    return graph;
  }

  graph.nodes[undo.nodeId] = JSON.parse(JSON.stringify(undo.node));

  for (const edge of undo.edges || []) {
    if (!graph.edges[edge.id]) {
      graph.edges[edge.id] = JSON.parse(JSON.stringify(edge));
    }
  }

  for (const child of undo.promotedChildren || []) {
    const childNode = graph.nodes[child.id];
    if (!childNode || isNodeHidden(childNode)) continue;
    childNode.user = childNode.user || {};
    childNode.user.lockedFields = childNode.user.lockedFields || {};
    childNode.user.parentId = undo.nodeId;
    childNode.user.lockedFields.parentId = true;
    childNode.user.updatedAt = Date.now();
  }

  for (const field of undo.nowSlots || []) {
    if (!graph.now[field]) graph.now[field] = undo.nodeId;
  }

  if (undo.userFocusWasNode) {
    graph.view.userFocusNodeId = undo.nodeId;
  }
  if (undo.autoFocusWasNode) {
    graph.view.autoFocusNodeId = undo.nodeId;
  }

  for (const item of undo.bindings || []) {
    const current = graph.bindings[item.conversationId] || {};
    graph.bindings[item.conversationId] = {
      ...current,
      projectId: current.projectId || item.binding.projectId || null,
      taskId: current.taskId || item.binding.taskId || null,
      branchId: current.branchId || item.binding.branchId || null
    };
  }

  return graph;
}

export function setFocusNode(graphValue, nodeIdValue) {
  const graph = normalizeGraph(graphValue);
  const nodeId = cleanText(nodeIdValue);
  if (!nodeId) {
    graph.view.userFocusNodeId = null;
    return graph;
  }
  const node = graph.nodes[nodeId];
  if (!node || isNodeHidden(node)) {
    throw new Error("语义节点不存在");
  }
  graph.view.userFocusNodeId = nodeId;
  return graph;
}

export function mergeUserNodes(graphValue, sourceId, targetId) {
  const graph = decodeStoredGraph(graphValue) || emptyGraph();
  const source = graph.nodes[sourceId];
  const target = graph.nodes[targetId];
  if (!source || !target || sourceId === targetId || isNodeHidden(source) || isNodeHidden(target)) {
    throw new Error("请选择两个不同的有效节点");
  }
  if (effectiveType(source) !== effectiveType(target)) throw new Error("只能合并同类型节点");
  if (isDescendantOf(graph, source, targetId) || isDescendantOf(graph, target, sourceId)) {
    throw new Error("不能合并存在父子关系的节点");
  }
  const replacements = Object.values(graph.edges).map(edge => ({
    ...edge, from: edge.from === sourceId ? targetId : edge.from,
    to: edge.to === sourceId ? targetId : edge.to,
  })).filter(edge => edge.from !== edge.to);
  assertDependencyDag(replacements);
  const projected = { ...graph, nodes: { ...graph.nodes } };
  for (const child of Object.values(graph.nodes)) {
    if (effectiveParentId(child) !== sourceId || isNodeHidden(child)) continue;
    projected.nodes[child.id] = { ...child, user: { ...child.user, parentId: targetId } };
  }
  for (const edge of replacements.filter(edge => edge.type === "depends_on")) {
    const problem = dependencyProblem(projected, edge);
    if (problem) throw Error(problem);
  }
  normalizeGraph(graph);

  target.user = target.user || {};
  target.user.messageRefs = mergeMessageRefs(
    target.user.messageRefs,
    effectiveMessageRefs(source)
  );
  target.user.updatedAt = Date.now();
  target.user.references = [...new Set([
    ...(target.user.references || []), ...(source.user?.references || []),
  ])];

  for (const child of Object.values(graph.nodes)) {
    if (effectiveParentId(child) !== sourceId || isNodeHidden(child)) continue;
    child.user = child.user || {};
    child.user.parentId = targetId;
    child.user.lockedFields = { ...child.user.lockedFields, parentId: true };
  }

  source.user = source.user || {};
  source.user.mergedInto = targetId;
  source.user.locked = true;
  source.user.status = "merged";
  source.user.lockedFields = {
    ...source.user.lockedFields,
    title: true,
    summary: true,
    status: true,
    parentId: true,
    order: true
  };
  source.user.updatedAt = Date.now();

  const removedEdges = [];
  for (const [edgeId, edge] of Object.entries(graph.edges)) {
    if (edge.from !== sourceId && edge.to !== sourceId) {
      continue;
    }
    if ((edge.type === "parent_of" && edge.to === sourceId) ||
        (edge.from === sourceId && edge.to === targetId) ||
        (edge.to === sourceId && edge.from === targetId)) {
      removedEdges.push(edge);
      delete graph.edges[edgeId];
      continue;
    }
    if (edge.from === sourceId) edge.from = targetId;
    if (edge.to === sourceId) edge.to = targetId;
  }
  source.user.mergeRecord = { targetId, removedEdges, mergedAt: Date.now() };

  for (const [field, value] of Object.entries(graph.now)) {
    if (value === sourceId) {
      graph.now[field] = targetId;
    }
  }
  for (const binding of Object.values(graph.bindings)) {
    if (binding.projectId === sourceId) binding.projectId = targetId;
    if (binding.taskId === sourceId) binding.taskId = targetId;
    if (binding.branchId === sourceId) binding.branchId = targetId;
  }
  for (const field of ["userFocusNodeId", "autoFocusNodeId"]) {
    if (graph.view[field] === sourceId) graph.view[field] = targetId;
  }
  graph.priority.orderedTaskIds = graph.priority.orderedTaskIds.includes(targetId)
    ? graph.priority.orderedTaskIds.filter(id => id !== sourceId)
    : graph.priority.orderedTaskIds.map(id => id === sourceId ? targetId : id);
  graph.priority.excludedTaskIds = graph.priority.excludedTaskIds.filter(id => id !== sourceId);
  for (const reply of Object.values(graph.replyChecks || {})) {
    if (reply.taskId === sourceId) reply.taskId = targetId;
    if (reply.projectId === sourceId) reply.projectId = targetId;
  }

  return graph;
}

export function activeNowIds(graph) {
  return new Set(Object.values(graph?.now || {}).filter(Boolean));
}
