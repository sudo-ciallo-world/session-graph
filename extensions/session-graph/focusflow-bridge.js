import {
  effectiveOrder,
  createTaskProjectionIndex,
  effectiveFocusNodeId,
  effectiveParentId,
  effectiveType,
  effectivePriorityRank,
  effectiveTitle,
  effectiveUserPriority,
  isNodeHidden,
  isNodeInFocusScope,
  isNodeInWaitingScope,
  nodeEstimateSnapshot,
  openConversationNodeIds,
  openConversationRootNodes,
  inboxConversationNodeIds,
  blockingDependencies,
  dependencyIndex,
} from "./graph-core.js";
import { buildFocusFlowContext, focusFlowChildren } from "./focusflow-handoff.js";
import { fitFocusFlowPayload } from "./focusflow-budget.js";
import { attachSourceMessages } from "./source-steps.js";
import { consoleSnapshot } from "./task-console-core.js";
import { humanTimelineTask, humanAttention } from "./task-routing-core.js";
import { SAVED_REWARDS_KEY, REWARD_RECORDS_KEY, REWARD_STORAGE_KEYS, savedRewards, rewardState, rewardWrites } from "./reward-store.js";
import { createCoalescedRefresh } from "./coalesced-refresh.js";
import { REWARD_COMPLETIONS_KEY } from "./reward-save.js";
import { classifyReward } from "./reward-exchange.js";
import { installSidebarQueueBridge } from "./sidebar-queue-bridge.js";
import { sidebarReplyRows, openReplyConversationIds } from "./reply-checks.js";
import { focusWebConversation } from "./web-focus.js";
import { createFocusFlowConfigStore } from "./focusflow-config.js";

const KEY = "ctg:focusflow:v1";
const API = "http://127.0.0.1:8767/api/session-graph";
const WEB = "http://127.0.0.1:5174";
const REWARD_REQUEST_TIMEOUT_MS = 130000;
const REWARD_TYPES = new Set(["elliptical_game_30m"]);
const OPEN_PROJECTION_VERSION = 2;

export function mergeSyncPayloads(graph, payloads, previousTasks, focus) {
  const result = [...payloads], present = new Set(result.map(t => t.node_id));
  for (const old of previousTasks || []) {
    // Deleted in Graph by the user (not just a closed tab): FocusFlow must drop it, even
    // when it is today's main task, the focus, or a daily/desktop task (user rule 2026-11-17).
    const deleted = Boolean(graph.nodes[old.node_id]?.user?.deleted) && !old.hidden;
    if (!present.has(old.node_id) && (deleted || (old.node_id !== focus?.node_id &&
        (!old.hidden || old.merged_into || old.merge_migration) &&
        !old.daily_created && !old.desktop_created))) {
      result.push({
        node_id: old.node_id, title: old.title, hidden: true, timeline_selected: false,
        summary: old.summary || "", nodes: old.nodes || [], parents: old.parents || [],
        merged_into: graph.nodes[old.node_id]?.user?.mergedInto || graph.nodes[old.node_id]?.auto?.mergedInto || "",
        ...(deleted ? { source_deleted: true } : {}),
      });
      present.add(old.node_id);
    }
  }
  // A canonical target may be a closed child rather than an open root. Sync its
  // context without enrolling it in the timeline or changing focus.
  for (const payload of [...result]) {
    let id = payload.merged_into;
    const seen = new Set();
    while (id && !seen.has(id)) {
      seen.add(id);
      const node = graph.nodes[id];
      if (!node) break;
      const next = node.user?.mergedInto || node.auto?.mergedInto || "";
      const old = (previousTasks || []).find(t => t.node_id === id);
      if (!present.has(id)) {
        const { captured_at, ...context } = buildFocusFlowContext(graph, id);
        result.push({ ...context, node_id: id, title: effectiveTitle(node),
          merged_into: next, hidden: false, completed: Boolean(node.user?.accepted || node.user?.status === "resolved"),
          timeline_selected: old?.timeline_selected === true,
          open_projection_version: old?.open_projection_version || 0,
          projection_kind: old?.projection_kind || "merge_target",
          waiting: old?.waiting || false, dependency_blocked: old?.dependency_blocked || false,
        });
        present.add(id);
      } else {
        const target = result.find(t => t.node_id === id);
        target.merged_into = next;
        if (!isNodeHidden(node)) target.hidden = false;
      }
      id = next;
    }
  }
  return result;
}

// A merge whose target changed waits for an undo, which only a graph edit (merged_into)
// can deliver, and a graph edit changes the context digest and uploads anyway.
// Re-uploading for it made every sync resend all tasks (and rerun server
// reconcile/planning) forever. A missing target may still arrive later: keep retrying.
const GRAPH_DRIVEN_MERGE_BLOCKS = new Set(["target_changed_requires_undo"]);
export const needsMergeRetry = tasks => (tasks || []).some(task =>
  (task.merged_into && !GRAPH_DRIVEN_MERGE_BLOCKS.has(task.merge_migration?.reason) &&
    (task.merge_migration?.pending_count || task.merge_migration?.reason)) ||
  ["pending", "error"].includes(task.merge_generation?.status));

function taskPriorityBucket(node) {
  return { extreme: -1, high: 0, medium: 1, low: 2 }[effectiveUserPriority(node)] ?? 3;
}

// Scoped to one synchronous projection: graph objects may be edited in place.
function projectionIndex(graph) {
  return { ...createTaskProjectionIndex(graph),
    children: focusFlowChildren(graph), candidates: new Map(), estimates: new Map(),
    dependsOn: dependencyIndex(graph) };
}

function focusBlockers(graph, node, projection) {
  const blockers = blockingDependencies(graph, node, projection.dependsOn);
  if (blockers.length || effectiveType(node) !== "Project") return blockers;
  const work = (projection.tasksByAncestor.get(node.id) || []).filter(task =>
    !humanAttention(task) && humanTimelineTask(task) && isNodeInFocusScope(graph, task));
  if (!work.length) return [];
  const groups = work.map(task => blockingDependencies(graph, task, projection.dependsOn));
  return groups.every(group => group.length)
    ? [...new Map(groups.flat().map(item => [item.node_id, item])).values()] : [];
}

function isFocusCandidate(graph, node, projection) {
  if (!node) return false;
  if (projection.candidates.has(node.id)) return projection.candidates.get(node.id);
  let candidate = humanTimelineTask(node) && isNodeInFocusScope(graph, node) &&
    !focusBlockers(graph, node, projection).length;
  if (candidate && effectiveType(node) === "Project" && !humanAttention(node)) {
    const tasks = projection.tasksByAncestor.get(node.id) || [];
    candidate = !tasks.length || tasks.some(task => !humanAttention(task) &&
      isNodeInFocusScope(graph, task) && !blockingDependencies(graph, task, projection.dependsOn).length);
  }
  projection.candidates.set(node.id, candidate);
  return candidate;
}

function humanEstimate(graph, node, projection) {
  if (projection.estimates.has(node.id)) return projection.estimates.get(node.id);
  const estimate = nodeEstimateSnapshot(graph, node, projection);
  projection.estimates.set(node.id, estimate);
  if (effectiveType(node) !== "Project") return estimate;
  const tasks = projection.tasksByAncestor.get(node.id) || [];
  if (!tasks.some(task => !humanTimelineTask(task) || humanAttention(task))) return estimate;
  const work = tasks.filter(task => !humanAttention(task) && isNodeInFocusScope(graph, task));
  const estimates = work.map(task => nodeEstimateSnapshot(graph, task));
  const result = { ...estimate,
    estimatedMinutesP50: estimates.reduce((sum, value) => sum + (Number(value.estimatedMinutesP50) || 0), 0),
    estimatedMinutesP80: estimates.reduce((sum, value) => sum + (Number(value.estimatedMinutesP80) || 0), 0),
    estimateBasis: `人工任务 ${work.length} 项`,
  };
  projection.estimates.set(node.id, result);
  return result;
}

export function focusedDisplayNodeId(graph, projection = projectionIndex(graph)) {
  const manual = graph?.nodes?.[graph?.view?.userFocusNodeId];
  if (isFocusCandidate(graph, manual, projection)) return manual.id;
  for (const id of graph?.priority?.orderedTaskIds || []) {
    const node = graph?.nodes?.[id];
    if (effectiveType(node) === "Task" && isFocusCandidate(graph, node, projection)) {
      return node.id;
    }
  }
  const openIds = projection.openIds;
  if (!openIds.size) return null;
  const candidates = [
    graph?.view?.autoFocusNodeId,
    graph?.now?.activeBranchId,
    graph?.now?.activeTaskId,
    graph?.now?.activeGoalId,
    graph?.now?.activeProjectId,
  ];
  for (const id of candidates) {
    const node = graph?.nodes?.[id];
    if (openIds.has(id) && isFocusCandidate(graph, node, projection)) return id;
  }
  return [...openIds]
    .map(id => graph?.nodes?.[id])
    .filter(node => isFocusCandidate(graph, node, projection))
    .sort(
      (a, b) =>
        effectiveOrder(a) - effectiveOrder(b) ||
        effectiveTitle(a).localeCompare(effectiveTitle(b), "zh-CN") ||
        a.id.localeCompare(b.id)
    )[0]?.id || null;
}

function rootProjectionMeta(node, projection, reviewedRanks) {
  const tasks = (projection.tasksByAncestor.get(node.id) || []).filter((candidate) =>
    projection.openIds.has(candidate.id)
  );
  const reviewed = [
    reviewedRanks.get(node.id),
    ...tasks.map((task) => reviewedRanks.get(task.id)),
  ].filter((value) => value !== undefined);
  const manual = [
    effectivePriorityRank(node),
    ...tasks.map((task) => effectivePriorityRank(task)),
  ].filter((value) => value !== null);
  const priorityNodes = [node, ...tasks].sort(
    (a, b) => taskPriorityBucket(a) - taskPriorityBucket(b)
  );
  // 长期目标通道：取这棵树里排名最靠前、已分好类的 Task 的通道。
  const items = projection.priorityItems || {};
  const labelled = [node, ...tasks]
    .map(candidate => ({ channel: candidate.user?.goalChannel || items[candidate.id]?.goalChannel || "",
      rank: reviewedRanks.get(candidate.id) ?? Infinity }))
    .filter(row => row.channel);
  const named = labelled.filter(row => row.channel !== "none").sort((a, b) => a.rank - b.rank)[0];
  const goalChannel = named?.channel || (labelled.length ? "none" : "");
  return {
    reviewedRank: reviewed.length ? Math.min(...reviewed) : null,
    manualRank: manual.length ? Math.min(...manual) : null,
    userPriority: effectiveUserPriority(priorityNodes[0]) || "",
    goalChannel,
  };
}

export function graphTaskPayloads(graph, projection = projectionIndex(graph)) {
  const reviewedRanks = new Map(
    (graph?.priority?.orderedTaskIds || []).map((id, index) => [id, index])
  );
  projection = { ...projection, priorityItems: graph?.priority?.items || {} };
  const metadata = new Map();
  const metaFor = node => {
    if (!metadata.has(node.id)) metadata.set(node.id, rootProjectionMeta(node, projection, reviewedRanks));
    return metadata.get(node.id);
  };
  const nodes = openConversationRootNodes(graph)
    .sort((a, b) => {
      const metaA = metaFor(a), metaB = metaFor(b);
      if (metaA.reviewedRank !== null || metaB.reviewedRank !== null) {
        if (metaA.reviewedRank === null) return 1;
        if (metaB.reviewedRank === null) return -1;
        if (metaA.reviewedRank !== metaB.reviewedRank) {
          return metaA.reviewedRank - metaB.reviewedRank;
        }
      }
      if (metaA.manualRank !== null || metaB.manualRank !== null) {
        if (metaA.manualRank === null) return 1;
        if (metaB.manualRank === null) return -1;
        if (metaA.manualRank !== metaB.manualRank) {
          return metaA.manualRank - metaB.manualRank;
        }
      }
    return ({ extreme: -1, high: 0, medium: 1, low: 2 }[metaA.userPriority] ?? 3) -
      ({ extreme: -1, high: 0, medium: 1, low: 2 }[metaB.userPriority] ?? 3) ||
        effectiveOrder(a) - effectiveOrder(b) ||
        effectiveTitle(a).localeCompare(effectiveTitle(b), "zh-CN") ||
        a.id.localeCompare(b.id);
    });
  const openRoots = new Set(nodes.map(node => node.id));
  const inboxIds = inboxConversationNodeIds(graph);
  const manualFocus = graph?.nodes?.[graph?.view?.userFocusNodeId];
  const focused = isFocusCandidate(graph, manualFocus, projection) ? focusedTaskPayload(graph, "", projection)?.node_id : null;
  let manualOwner = manualFocus;
  const ancestors = new Set();
  while (manualOwner && !["Task", "Project"].includes(effectiveType(manualOwner)) &&
         !ancestors.has(manualOwner.id)) {
    ancestors.add(manualOwner.id);
    manualOwner = graph.nodes[effectiveParentId(manualOwner)];
  }
  // Inbox tasks and manually focused work are scheduled without a chat tab.
  // Rows under "要我处理" sync with their SG steps, so warm-up can continue the real task.
  const attentionRows = new Set(sidebarReplyRows(graph, openReplyConversationIds(graph))
    .filter(row => row.section === "attention" && row.nodeId).map(row => row.nodeId));
  nodes.push(...projection.nodes.filter(node =>
    (humanAttention(node) || node.user?.focusflowTimeline === true || attentionRows.has(node.id) ||
      ((inboxIds.has(node.id) || node.id === focused || node.id === manualOwner?.id) &&
        humanTimelineTask(node) && isNodeInFocusScope(graph, node))) &&
    !node.user?.accepted && !isNodeHidden(node) &&
    ["Task", "Project"].includes(effectiveType(node)) &&
    !openRoots.has(node.id)
  ).sort((a, b) => effectiveOrder(a) - effectiveOrder(b) || a.id.localeCompare(b.id)));
  return nodes.map((node, index) => {
    const context = buildFocusFlowContext(graph, node.id, projection.children);
    const { captured_at, ...stable } = context;
    const meta = metaFor(node);
    const estimate = humanEstimate(graph, node, projection);
    const attention = humanAttention(node) || attentionRows.has(node.id);
    const human = attention || isFocusCandidate(graph, node, projection);
    const blockers = focusBlockers(graph, node, projection);
    return { ...stable, node_id: node.id, completed: Boolean(node.user?.accepted || node.user?.status === "resolved"),
      hidden: isNodeHidden(node), waiting: (!human && !blockers.length) || (!attention && isNodeInWaitingScope(graph, node)),
      dependency_blocked: blockers.length > 0, blocking_dependencies: blockers,
      references: node.user?.references || [],
      projection_kind: openRoots.has(node.id) ? "open_conversation_root" : "timeline_selected",
      timeline_selected: human,
      open_projection_version: OPEN_PROJECTION_VERSION,
      user_priority: meta.userPriority,
      user_priority_rank: meta.manualRank,
      goal_channel: meta.goalChannel,
      estimated_minutes_p50: attention ? 15 : Number(estimate.estimatedMinutesP50) || 0,
      estimated_minutes_p80: attention ? 30 : Number(estimate.estimatedMinutesP80) || 0,
      estimate_scope: effectiveType(node) === "Project" ? "aggregate" : "task",
      estimate_model: String(estimate.estimateModel || ""),
      estimate_basis: String(estimate.estimateBasis || ""),
      estimate_confidence: String(estimate.estimateConfidence || ""),
      estimated_at: String(estimate.estimatedAt || ""),
      estimate_context_version: String(estimate.estimateContextVersion || ""),
      priority_rank: index };
  });
}

export function focusedTaskPayload(graph, focusedAt = "", projection = projectionIndex(graph)) {
  const focusNodeId = focusedDisplayNodeId(graph, projection);
  let node = graph?.nodes?.[focusNodeId];
  if (!node || !isNodeInFocusScope(graph, node)) return null;
  const seen = new Set();
  while (node && !seen.has(node.id)) {
    if (isNodeHidden(node) || node.user?.accepted ||
        node.user?.status === "resolved" || !isNodeInFocusScope(graph, node)) {
      return null;
    }
    if (["Task", "Project"].includes(effectiveType(node))) break;
    seen.add(node.id);
    node = graph.nodes[effectiveParentId(node)];
  }
  if (!node || !["Task", "Project"].includes(effectiveType(node)) ||
      isNodeHidden(node) || node.user?.accepted ||
      node.user?.status === "resolved" || !isNodeInFocusScope(graph, node)) {
    return null;
  }
  const context = buildFocusFlowContext(graph, node.id, projection.children);
  const { captured_at, ...stable } = context;
  const estimate = humanEstimate(graph, node, projection);
  return {
    ...stable,
    node_id: node.id,
    focus_node_id: focusNodeId,
    focus_source: graph?.view?.userFocusNodeId === focusNodeId ? "manual" : "automatic",
    focused_at: focusedAt,
    completed: false,
    hidden: false,
    waiting: false,
    references: node.user?.references || [],
    projection_kind: "focused_work",
    timeline_selected: true,
    open_projection_version: 0,
    estimated_minutes_p50: Number(estimate.estimatedMinutesP50) || 0,
    estimated_minutes_p80: Number(estimate.estimatedMinutesP80) || 0,
    estimate_scope: effectiveType(node) === "Project" ? "aggregate" : "task",
    estimate_model: String(estimate.estimateModel || ""),
    estimate_basis: String(estimate.estimateBasis || ""),
    estimate_confidence: String(estimate.estimateConfidence || ""),
    estimated_at: String(estimate.estimatedAt || ""),
    estimate_context_version: String(estimate.estimateContextVersion || ""),
  };
}

function rewardOnlyPayload(graph, nodeId) {
  const node = graph?.nodes?.[nodeId];
  if (!node || !["Task", "Project", "Branch", "Conclusion"].includes(effectiveType(node))) {
    throw new Error("奖励对应的任务或分支不存在");
  }
  const context = buildFocusFlowContext(graph, nodeId);
  const { captured_at, ...stable } = context;
  const estimate = nodeEstimateSnapshot(graph, node);
  return {
    ...stable,
    node_id: node.id,
    completed: node.user?.status === "resolved",
    hidden: isNodeHidden(node),
    waiting: true,
    references: node.user?.references || [],
    projection_kind: "reward_only",
    open_projection_version: 0,
    estimated_minutes_p50: Number(estimate.estimatedMinutesP50) || 0,
    estimated_minutes_p80: Number(estimate.estimatedMinutesP80) || 0,
    estimate_scope: effectiveType(node) === "Project" ? "aggregate" : "task",
    estimate_model: String(estimate.estimateModel || ""),
    estimate_basis: String(estimate.estimateBasis || ""),
    estimate_confidence: String(estimate.estimateConfidence || ""),
    estimated_at: String(estimate.estimatedAt || ""),
    estimate_context_version: String(estimate.estimateContextVersion || ""),
  };
}

export function installGraphBridge({ getGraph, readGraph, readActiveGraph, patchNode, focusNode, importDailyTasks, importExecutionPlans,
  rewardTransaction = operation => operation(), saveTaskReward, consumeSavedReward, reviewConsole, acknowledgeReply,
  writeQueueStatus }) {
  let chain = Promise.resolve();
  let enrichedPayloadCache = null;
  let sourceGeneration = 0;
  let debounce;
  const rewardLaunches = new Map();
  const serialized = fn => {
    const operation = chain.catch(() => {}).then(fn);
    chain = operation;
    return operation;
  };
  const refreshSync = createCoalescedRefresh(() => sync(), serialized);
  let balancePoll = null, balanceCache = null, balanceGeneration = 0;
  const invalidateBalance = () => { balanceGeneration++; balanceCache = null; };
  function pollRewardBalance(cfg) {
    const identity = JSON.stringify([cfg.instanceId, cfg.token]);
    if (balanceCache?.identity === identity && Date.now() - balanceCache.at < 30000) {
      return Promise.resolve(balanceCache.ledger);
    }
    if (balancePoll?.identity === identity) return balancePoll.promise;
    const generation = balanceGeneration;
    const entry = { identity };
    entry.promise = syncRewardBank(cfg).then(ledger => {
      if (balancePoll === entry && generation === balanceGeneration) {
        balanceCache = { identity, ledger, at: Date.now() };
      }
      return ledger;
    }).finally(() => { if (balancePoll === entry) balancePoll = null; });
    balancePoll = entry;
    return entry.promise;
  }
  const configStore = createFocusFlowConfigStore();
  const load = configStore.read;
  const save = configStore.save;
  async function loadWithRewardCompletions() {
    return rewardTransaction(async () => {
      const cfg = await load();
      const stored = await chrome.storage.local.get(REWARD_COMPLETIONS_KEY);
      const completions = Object.values(stored[REWARD_COMPLETIONS_KEY] || {});
      if (!completions.length || !cfg.token || cfg.focusflowSyncDisabled) return cfg;
      cfg.pending ||= [];
      cfg.statuses ||= {};
      for (const pending of completions) {
        if (!cfg.pending.some(item => item.nodeId === pending.nodeId && item.body.action === "complete")) {
          cfg.pending.push(pending);
        }
        cfg.statuses[pending.nodeId] = "resolved";
      }
      // Transfer durably before HTTP. Fast saves never mutate the in-flight cfg.
      await save(cfg, { [REWARD_COMPLETIONS_KEY]: {} });
      return cfg;
    });
  }
  async function request(
    cfg,
    path,
    body,
    method = body ? "POST" : "GET",
    timeoutMs = 15000
  ) {
    if (path === "/agents/focus" || path === "/web/focus") timeoutMs = 25000;
    const response = await fetch(API + path, {
      method, headers: { "Content-Type": "application/json", "X-Session-Graph-Token": cfg.token },
      ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(timeoutMs),
    });
    const data = await response.json();
    if (!response.ok) {
      const serverDetail = typeof data?.detail === "string" ? data.detail : "";
      const error = new Error(response.status === 401 ? "连接已失效，请重新连接" :
        serverDetail || (response.status === 409 ? "任务已在另一端变更，请选择保留哪一端" :
          "后台请求失败，请稍后重试"));
      error.conflict = response.status === 409;
      error.unauthorized = response.status === 401;
      error.server = data.detail;
      throw error;
    }
    return data;
  }

  // FocusFlow answers "unchanged" when we send the fingerprint of the state we
  // already hold, which skips downloading and parsing every task (~13 MB) on
  // each sync. Callers get their own copy because they edit what they read.
  // Execution/focus timers move the full fingerprint every few seconds while the
  // task list is untouched; then FocusFlow sends only the small fields
  // (`tasks_unchanged`) and the held task list is reused.
  let heldState = null;
  async function readState(cfg) {
    const held = heldState?.token === cfg.token ? heldState : null;
    const data = await request(cfg, "/state", held ? { if_fingerprint: held.fingerprint,
      ...(held.tasksFingerprint ? { if_tasks_fingerprint: held.tasksFingerprint } : {}) } : {});
    if (data?.unchanged) {
      if (held && data.fingerprint === held.fingerprint) return structuredClone(held.state);
      heldState = null;
      return request(cfg, "/state", {});
    }
    if (data?.tasks_unchanged) {
      if (!held?.tasksFingerprint || data.tasks_fingerprint !== held.tasksFingerprint) {
        heldState = null;
        return request(cfg, "/state", {});
      }
      const { tasks_unchanged, ...rest } = data;
      const state = { tasks: held.state.tasks, ...rest };
      heldState = { token: cfg.token, fingerprint: data.fingerprint, tasksFingerprint: data.tasks_fingerprint, state };
      return structuredClone(state);
    }
    heldState = typeof data?.fingerprint === "string"
      ? { token: cfg.token, fingerprint: data.fingerprint,
          tasksFingerprint: typeof data.tasks_fingerprint === "string" ? data.tasks_fingerprint : "",
          state: structuredClone(data) } : null;
    return data;
  }

  // The mirror only reads: queueing behind long graph writes is what froze it.
  const sidebarQueue = installSidebarQueueBridge({ load: configStore.peek, request, getGraph: readActiveGraph || readGraph || getGraph, acknowledgeReply,
    queueStatus: writeQueueStatus });

  async function syncRewardBank(cfg) {
    const snapshot = await rewardTransaction(async () => rewardState(await chrome.storage.local.get(REWARD_STORAGE_KEYS)));
    const pending = Object.values(snapshot.records).filter(record => record.consumedAt && record.syncPending);
    const uploaded = savedRewards([...snapshot.entries, ...pending.map(record => record.entry)]);
    let result = await request(cfg, "/rewards/bank", { entries: uploaded });
    const confirmed = new Set(), rejected = new Map();
    let syncError;
    for (const record of pending) {
      try {
        result = await request(cfg, "/rewards/ack", { node_id: record.entry.nodeId });
        confirmed.add(record.entry.nodeId);
      } catch (error) {
        if (!error.conflict) { syncError = error; break; }
        rejected.set(record.entry.nodeId, error.message);
      }
    }
    await rewardTransaction(async () => {
      const local = await chrome.storage.local.get([...REWARD_STORAGE_KEYS, "ctg:reward-ledger:v1"]);
      if (local["ctg:reward-ledger:v1"]?.pointsRevision > result.ledger.pointsRevision) return;
      const current = rewardState(local);
      for (const nodeId of confirmed) if (current.records[nodeId]) current.records[nodeId].syncPending = false;
      for (const [nodeId, error] of rejected) {
        const record = current.records[nodeId];
        if (record) { delete record.consumedAt; record.syncPending = false; record.error = error; }
      }
      const uploadedIds = new Set(uploaded.map(entry => entry.nodeId));
      const remoteEntries = savedRewards(result.ledger.available);
      const remoteIds = new Set(remoteEntries.map(entry => entry.nodeId));
      for (const entry of snapshot.entries) {
        const record = current.records[entry.nodeId];
        if (record && !remoteIds.has(entry.nodeId) && !record.consumedAt &&
            !["queued", "starting", "error"].includes(record.launch?.state)) {
          record.consumedAt = Date.now(); record.syncPending = false;
        }
      }
      // A slow response must not erase later awards or resurrect local consumes.
      const entries = new Map(current.entries.filter(entry => !uploadedIds.has(entry.nodeId)).map(entry => [entry.nodeId, entry]));
      for (const entry of remoteEntries) {
        current.records[entry.nodeId] ||= { entry, issuedAt: entry.savedAt || Date.now(), source: "ledger" };
        if (!current.records[entry.nodeId].consumedAt) {
          entries.set(entry.nodeId, entry);
          current.records[entry.nodeId].entry = entry;
          delete current.records[entry.nodeId].exchangeOwner;
          delete current.records[entry.nodeId].exchangeIds;
        }
      }
      // A committed charge can outlive a failed program launch. Keep its retry
      // action visible without presenting the spent points as available.
      for (const entry of snapshot.entries) {
        const record = current.records[entry.nodeId];
        if (!remoteIds.has(entry.nodeId) && !record?.consumedAt &&
            ["queued", "starting", "error"].includes(record?.launch?.state)) {
          entries.set(entry.nodeId, { ...entry, status: "launch_pending", units_remaining: 0 });
        }
      }
      for (const nodeId of rejected.keys()) if (current.records[nodeId]) entries.set(nodeId, current.records[nodeId].entry);
      const writes = {
        ...rewardWrites([...entries.values()], current.records),
        "ctg:reward-ledger:v1": result.ledger,
      };
      // Unchanged records must not schedule another full sync through onChanged.
      for (const key of Object.keys(writes)) {
        if (JSON.stringify(local[key]) === JSON.stringify(writes[key])) delete writes[key];
      }
      if (Object.keys(writes).length) await chrome.storage.local.set(writes);
    });
    if (syncError) throw syncError;
    return result.ledger;
  }

  // The local service answers with an empty slot for a task whose node is gone.
  // `cleanState` sanitizes a bare `{ tasks }` payload (service responses), and
  // `cleanSnapshot` the stored config wrapping one at `cfg.state`; every reader
  // below indexes into the task object and would throw on a null slot.
  const cleanTasks = tasks =>
    (tasks || []).filter(task => task && typeof task === "object" && task.node_id);
  const cleanState = state =>
    state?.tasks ? { ...state, tasks: cleanTasks(state.tasks) } : state;
  const cleanSnapshot = cfg => {
    if (cfg?.state?.tasks) cfg.state.tasks = cleanTasks(cfg.state.tasks);
    return cfg;
  };

  async function sync() {
    let consoleChanged = false;
    const cfg = cleanSnapshot(await loadWithRewardCompletions());
    if (cfg.focusflowSyncDisabled) {
      return {
        connected: !!cfg.token,
        disabled: true,
        state: cfg.state,
        error: "",
        pending: cfg.pending || [],
        lastSync: cfg.lastSync,
      };
    }
    if (!cfg.token) return { connected: false, state: cfg.state };
    const diagnostic = cfg.syncDiagnostics = { ...cfg.syncDiagnostics,
      lastAttemptAt: Date.now(), stage: "graph", lastErrorStage: "", uploadSkipped: true };
    try {
      const graph = await getGraph();
      const projection = projectionIndex(graph);
      const basePayloads = graphTaskPayloads(graph, projection);
      const selectedFocus = focusedTaskPayload(graph, "", projection);
      const focusIdentity = [
        focusedDisplayNodeId(graph, projection) || "",
        selectedFocus?.node_id || "",
      ].join(":");
      if (cfg.focusIdentity !== focusIdentity) {
        cfg.focusIdentity = focusIdentity;
        cfg.focusedAt = focusIdentity ? new Date().toISOString() : "";
      }
      const baseFocus = selectedFocus ? { ...selectedFocus, focused_at: cfg.focusedAt || "" } : null;
      const signature = JSON.stringify({ tasks: basePayloads, focus: baseFocus });
      const generation = sourceGeneration;
      if (!enrichedPayloadCache || enrichedPayloadCache.signature !== signature ||
          enrichedPayloadCache.generation !== generation) {
        const focusNeedsOwnContext = baseFocus &&
          !basePayloads.some(task => task.node_id === baseFocus.node_id);
        const combined = focusNeedsOwnContext
          ? [...basePayloads, baseFocus]
          : basePayloads;
        const enriched = await attachSourceMessages(combined, async id => {
          const key = `ctg:evidence:${id}`;
          return (await chrome.storage.local.get(key))[key];
        });
        const payloads = enriched.slice(0, basePayloads.length);
        const focus = !baseFocus ? null : focusNeedsOwnContext
          ? enriched[enriched.length - 1]
          : {
              ...payloads.find(task => task.node_id === baseFocus.node_id),
              focus_node_id: baseFocus.focus_node_id,
              focused_at: baseFocus.focused_at,
              focus_source: baseFocus.focus_source,
            };
        enrichedPayloadCache = { signature, generation, payloads, focus };
      }
      let payloads = [...enrichedPayloadCache.payloads];
      const focus = enrichedPayloadCache.focus
        ? { ...enrichedPayloadCache.focus }
        : null;
      payloads = mergeSyncPayloads(graph, payloads, cfg.state?.tasks, focus);
      for (const payload of payloads) fitFocusFlowPayload(payload);
      if (focus) fitFocusFlowPayload(focus);
      const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",
        new TextEncoder().encode(JSON.stringify({ tasks: payloads, focus, selectionAck: cfg.selectionAck || "" }))))).join(",");
      // Privileged extension GET requests may omit Origin; POST preserves the
      // browser-generated origin required by the origin-bound pairing token.
      diagnostic.focusNodeId = focus?.focus_node_id || "";
      diagnostic.focusSource = focus?.focus_source || "";
      diagnostic.taskCount = payloads.length;
      diagnostic.stage = "read_state";
      let remote = cleanState(await readState(cfg));
      if (importDailyTasks && await importDailyTasks(remote.tasks)) {
        enrichedPayloadCache = null;
        return sync();
      }
      diagnostic.lastStateAt = Date.now();
      const selection = remote.focus;
      if (selection?.selection_id && selection.selection_id !== cfg.selectionAck && focusNode) {
        const expected = selection.selection_expected_node_id || "";
        const applied = expected === (focusedDisplayNodeId(graph) || "")
          ? await focusNode({ nodeId: selection.focus_node_id,
              expectedFocusNodeId: graph.view?.userFocusNodeId || "", source: "focusflow-selection" })
          : { ok: false };
        cfg.selectionAck = selection.selection_id;
        diagnostic.selectionResult = applied.ok ? "applied" : "superseded_by_graph";
        await save(cfg);
        return sync();
      }
      cfg.pending ||= [];
      cfg.statuses ||= {};
      // Only user-written status changes are sent, never AUTO's conversation status.
      for (const task of remote.tasks) {
        const node = graph.nodes[task.node_id];
        if (!node) continue;
        const status = node.user?.status || "";
        const previous = cfg.statuses[node.id];
        const missingBaseline = previous === undefined && status &&
          (status === "resolved") !== task.completed;
        if (((previous !== undefined && previous !== status) || missingBaseline) &&
            !cfg.pending.some(p => p.nodeId === node.id && ["complete", "reopen"].includes(p.body.action))) {
          const version = cfg.state?.tasks?.find(t => t.id === task.id)?.version ?? task.version;
          cfg.pending.push({ nodeId: node.id, taskId: task.id,
            conflict: Boolean(missingBaseline && status !== "resolved"), body: {
            action: status === "resolved" ? "complete" : "reopen", version,
            op_id: crypto.randomUUID(),
          } });
        }
        cfg.statuses[node.id] = status;
      }
      await save(cfg); // Persist outbox before network writes.
      diagnostic.stage = "outbox";
      for (const pending of [...cfg.pending]) {
        if (pending.conflict) continue;
        try {
          await request(cfg, `/tasks/${encodeURIComponent(pending.taskId)}/action`, pending.body);
          cfg.pending = cfg.pending.filter(p => p.body.op_id !== pending.body.op_id);
        } catch (error) {
          if (!error.conflict) throw error;
          pending.conflict = true;
        }
        await save(cfg);
      }
      // Commit explicit operations against the version the user saw BEFORE
      // uploading our own context changes (which also advance that version).
      if (cfg.contextDigest !== digest || needsMergeRetry(remote.tasks)) {
        diagnostic.stage = "upload";
        const count = Math.max(payloads.length, 1);
        for (let index = 0; index < count; index += 300) {
          await request(cfg, "/sync", {
            instance_id: cfg.instanceId,
            tasks: payloads.slice(index, index + 300),
            ...(index === 0 ? { focus, focus_selection_ack: cfg.selectionAck || "" } : {}),
          });
        }
        cfg.contextDigest = digest;
        diagnostic.lastUploadAt = Date.now();
        diagnostic.uploadSkipped = false;
      }
      diagnostic.stage = "readback";
      remote = cleanState(await readState(cfg));
      diagnostic.lastStateAt = Date.now();
      const currentGraph = await (readGraph || getGraph)();
      for (const task of remote.tasks) {
        const node = graph.nodes[task.node_id];
        if (!node || cfg.pending.some(p => p.nodeId === node.id)) continue;
        // A user edit during network I/O belongs to the next sync, not this old snapshot.
        if ((currentGraph.nodes[task.node_id]?.user?.status || "") !== (node.user?.status || "")) continue;
        if (task.completed !== (node.user?.status === "resolved")) {
          await patchNode({ nodeId: node.id, expectedStatus: node.user?.status || "",
            patch: { status: task.completed ? "resolved" : "normal" }, source: "focusflow-sync" });
          cfg.statuses[node.id] = task.completed ? "resolved" : "normal";
        }
      }
      if (importExecutionPlans) await importExecutionPlans(remote.tasks);
      cfg.state = remote;
      await save(cfg);
      // Queue outages must not block legacy task, review or reward synchronization.
      void sidebarQueue.sync().catch(() => {});
      if (remote.console_supported) {
        diagnostic.stage = "console";
        // Review requests are human actions persisted by FocusFlow. Neither
        // polling nor opening a result creates a review request.
        const pending = await request(cfg, "/console", {});
        const resolutions = [];
        for (const item of pending.requests || []) {
          try {
            if (!reviewConsole) throw new Error("此扩展尚未启用控制台验收");
            await reviewConsole(item);
            if (["resume", "wait"].includes(item.action)) consoleChanged = true;
            resolutions.push({ request_id: item.request_id, error: "" });
          } catch (error) { resolutions.push({ request_id: item.request_id, error: error.message }); }
        }
        const stored = await chrome.storage.local.get(["ctg:taskquay:v1", "ctg:web-tasks:v1"]);
        const snapshot = consoleSnapshot(await (readGraph || getGraph)(), { focusflow: cfg,
          taskquay: stored["ctg:taskquay:v1"], web: stored["ctg:web-tasks:v1"] });
        await request(cfg, "/console/sync", { snapshot, resolutions });
      }
      try {
        await syncRewardBank(cfg);
        cfg.rewardError = "";
      } catch (error) {
        // A ledger outage must not interrupt task/context synchronization.
        cfg.rewardError = error.message;
      }
      cfg.lastSync = Date.now();
      diagnostic.lastSuccessAt = cfg.lastSync;
      diagnostic.stage = "idle";
      diagnostic.pendingCount = cfg.pending.length;
      cfg.error = "";
      await save(cfg);
      // Apply a native wait/resume to the task mirror promptly after its
      // Graph receipt, rather than leaving execution flags stale for a minute.
      if (consoleChanged) setTimeout(() => refreshSync().catch(() => {}), 0);
    } catch (error) {
      cfg.error = error.message;
      diagnostic.lastErrorStage = diagnostic.stage;
      diagnostic.stage = "failed";
      // Keep the instance, cached plans and outbox so reconnecting can recover.
      if (error.unauthorized) cfg.token = "";
      await save(cfg);
    }
    return { connected: !!cfg.token, state: cfg.state, error: cfg.error, rewardError: cfg.rewardError,
      pending: cfg.pending, lastSync: cfg.lastSync, syncDiagnostics: cfg.syncDiagnostics };
  }

  async function connect() {
    const cfg = await load();
    if (cfg.focusflowSyncDisabled) {
      throw new Error("此浏览器实例已关闭 FocusFlow 同步");
    }
    // The click handler already requested permission while user activation existed.
    // This worker runs after storage/queue awaits: never request permission here.
    const granted = await chrome.permissions.contains({ origins: ["http://127.0.0.1/*"] });
    if (!granted) throw new Error("尚未授权访问本机后台，请返回 Graph 点击「连接执行后台」并允许权限");
    const backupKey = "ctg:focusflow:before-smallsteps";
    if (!(await chrome.storage.local.get(backupKey))[backupKey]) {
      await chrome.storage.local.set({ [backupKey]: { graph: await getGraph(), createdAt: Date.now() } });
    }
    const tab = await chrome.tabs.create({ url: WEB + "/stitch/graph-pair.html", active: false });
    try {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => { chrome.tabs.onUpdated.removeListener(listener); reject(new Error("连接页加载超时")); }, 15000);
        function listener(id, change) {
          if (id === tab.id && change.status === "complete") {
            clearTimeout(timer); chrome.tabs.onUpdated.removeListener(listener); resolve();
          }
        }
        chrome.tabs.onUpdated.addListener(listener);
        chrome.tabs.get(tab.id).then(t => { if (t.status === "complete") listener(tab.id, t); });
      });
      const [result] = await chrome.scripting.executeScript({
        target: { tabId: tab.id }, world: "MAIN",
        func: async payload => {
          if (location.origin !== "http://127.0.0.1:5174") return { error: "wrong origin" };
          const response = await fetch("/api/session-graph/pair", {
            method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
          });
          if (!response.ok) {
            const reasons = {
              400: "配对参数无效",
              401: "连接页未取得本机登录身份",
              403: "连接来源未通过本机安全校验",
              404: "后台尚未提供配对接口",
              422: "配对参数缺失或格式不符",
            };
            return { error: `配对失败（HTTP ${response.status}）：${reasons[response.status] || "后台处理失败"}。请检查 Focus Flow 后台。` };
          }
          return response.json();
        },
        args: [{ instance_id: cfg.instanceId, extension_id: chrome.runtime.id }],
      });
      if (!result?.result?.token) throw new Error(result?.result?.error || "配对失败");
      cfg.token = result.result.token;
      await save(cfg);
      chrome.alarms.create("focusflow-sync", { periodInMinutes: 1 });
    } finally {
      await chrome.tabs.remove(tab.id).catch(() => {});
    }
    return sync();
  }

  async function diagnostics() {
    const cfg = await load();
    const graph = await getGraph();
    const data = {
      contractVersion: "2026-10-10.1",
      connected: Boolean(cfg.token), disabled: Boolean(cfg.focusflowSyncDisabled),
      instanceId: cfg.instanceId, error: cfg.error || "", rewardError: cfg.rewardError || "",
      sync: cfg.syncDiagnostics || {}, lastSync: cfg.lastSync || null,
      focus: { nodeId: focusedDisplayNodeId(graph), source: focusedTaskPayload(graph)?.focus_source },
      pending: (cfg.pending || []).map(p => ({ nodeId: p.nodeId, taskId: p.taskId,
        action: p.body?.action, opId: p.body?.op_id, conflict: Boolean(p.conflict) })),
    };
    if (cfg.token) {
      try { data.backend = await request(cfg, "/diagnostics", {}); }
      catch (error) { data.backendError = error.message; }
    }
    return data;
  }

  async function command(message) {
    if (message.type === "SG_FF_WEB_FOCUS") return focusWebConversation(message.payload || {});
    if (message.type === "SG_FF_AGENT_FOCUS") {
      const cfg = await load();
      if (!cfg.token || cfg.focusflowSyncDisabled) throw new Error("请先连接 8767 执行后台");
      try {
        return await request(cfg, "/agents/focus", message.payload || {}, "POST", 18000);
      } catch (error) {
        if (error.server === "Not Found") throw new Error("8767 尚未加载跳转接口，请重启 Session Graph 后台");
        if (Array.isArray(error.server)) throw new Error("Agent 定位参数无效，请刷新会话后重试");
        if (error.name === "TimeoutError") throw new Error("跳转超时，结果未确认；不会自动重试");
        if (error instanceof TypeError) throw new Error("8767 执行后台不可达，请检查服务是否运行");
        throw error;
      }
    }
    if (["SG_FF_DAILY_STATUS", "SG_FF_DAILY_SHOW", "SG_FF_RECORDER_SHOW", "SG_FF_PHONE_PAIR"].includes(message.type)) {
      const cfg = await load();
      if (!cfg.token || cfg.focusflowSyncDisabled) throw new Error("请先连接主 Graph 的执行后台");
      const path = {SG_FF_DAILY_STATUS:"daily-state", SG_FF_DAILY_SHOW:"show-plan",
        SG_FF_RECORDER_SHOW:"show", SG_FF_PHONE_PAIR:"pair-code"}[message.type];
      let response;
      try {
        response = await fetch(`http://127.0.0.1:8768/record/api/${path}`, {
          method:"POST", headers:{"Content-Type":"application/json", "X-Session-Graph-Token":cfg.token},
          body:"{}", signal:AbortSignal.timeout(15000),
        });
      } catch (error) {
        if (error.name === "TimeoutError") throw new Error("记录服务 15 秒未响应");
        throw new Error("记录服务 8768 不可达");
      }
      const value = await response.json().catch(() => ({}));
      if (!response.ok || value.ok === false) throw new Error(value.detail || value.error || `记录服务返回 ${response.status}`);
      if (message.type === "SG_FF_DAILY_STATUS") {
        // Importing missing daily nodes waits on the graph write queue; the status must not.
        if (importDailyTasks) importDailyTasks(value.tasks || []).catch(error => console.warn("daily-task-import", error));
        return { plan: value.plan, ok: true };
      }
      return { ...value, ok: true };
    }
    if (message.type === "SG_FF_CONNECT") return connect();
    if (message.type === "SG_FF_SYNC") return sync();
    if (message.type === "SG_FF_STATUS") {
      const cfg = await load();
      if (!cfg.token || cfg.focusflowSyncDisabled) return { connected: false, state: cfg.state };
      cfg.state = await readState(cfg);
      if (importDailyTasks) await importDailyTasks(cleanTasks(cfg.state.tasks));
      if (importExecutionPlans) await importExecutionPlans(cleanTasks(cfg.state.tasks));
      await save(cfg);
      return { connected: true, state: cfg.state, pending: cfg.pending };
    }
    if (message.type === "SG_FF_REWARD_ACK") {
      const cfg = await load();
      if (!cfg.token || cfg.focusflowSyncDisabled) throw new Error("请先连接执行后台，防止重复领取");
      invalidateBalance();
      await syncRewardBank(cfg);
      const result = await request(cfg, "/rewards/points-use", {
        op_id: message.payload?.op_id || `manual:${message.nodeId}`,
        count: Number.isInteger(message.payload?.count) ? message.payload.count : 1,
      });
      await syncRewardBank(cfg);
      invalidateBalance();
      return { ...result, acknowledged: true, nodeIds: [] };
    }
    let cfg = await cleanSnapshot(await load());
    if (cfg.focusflowSyncDisabled) {
      throw new Error("此浏览器实例已关闭 FocusFlow 同步");
    }
    if (!cfg.token) throw new Error("请先连接执行后台");
    if (message.type === "SG_FF_REWARD_BALANCE") {
      if (!message.automatic) invalidateBalance();
      return { ledger: await (message.automatic ? pollRewardBalance(cfg) : syncRewardBank(cfg)) };
    }
    if (message.type === "SG_FF_TIMELINE") {
      const graph = await getGraph();
      const node = graph?.nodes?.[message.nodeId];
      if (!node || !["Task", "Project"].includes(effectiveType(node))) {
        throw new Error("请先选择一个任务");
      }
      if (message.selected !== false &&
          (isNodeHidden(node) || node.user?.status === "resolved" || isNodeInWaitingScope(graph, node))) {
        throw new Error("已完成、隐藏或等待中的任务不能加入时间轴");
      }
      await patchNode({ nodeId: node.id, patch: { focusflowTimeline: message.selected !== false } });
      const result = await sync();
      return { ...result, timelineSelected: message.selected !== false };
    }
    let task = cfg.state?.tasks?.find(t => t.node_id === message.nodeId);
    if (!task && message.type !== "SG_FF_REWARD") {
      throw new Error("任务尚未同步，请刷新");
    }
    if (message.type === "SG_FF_PLAN") {
      // Refresh source evidence before requesting a new plan.
      const refreshed = await sync();
      if (refreshed.error) throw new Error(refreshed.error);
      cfg = await load();
      const result = await request(cfg, `/tasks/${encodeURIComponent(task.id)}/plan`, message.payload || {});
      cfg.state.tasks = cfg.state.tasks.map(t => t.id === result.task.id ? result.task : t);
      if (!cfg.state.tasks.some(t => t.id === result.task.id)) cfg.state.tasks.push(result.task);
      await save(cfg);
    } else if (message.type === "SG_FF_ACTION") {
      cfg.pending ||= [];
      cfg.pending.push({ nodeId: task.node_id, taskId: task.id,
        body: { ...message.payload, version: task.version, op_id: crypto.randomUUID() } });
      await save(cfg);
    } else if (message.type === "SG_FF_CONFLICT") {
      cfg.pending = (cfg.pending || []).filter(p => {
        if (p.nodeId !== task.node_id) return true;
        if (message.keep === "server") return false;
        p.conflict = false;
        p.body.version = task.version;
        p.body.op_id = crypto.randomUUID();
        return true;
      });
      await save(cfg);
    } else if (message.type === "SG_FF_REWARD") {
      const rewardType = String(message.payload?.reward_type || "");
      if (!REWARD_TYPES.has(rewardType)) throw new Error("不支持的奖励");
      if (!rewardLaunches.has(message.nodeId)) {
        await updateRewardLaunch(message.nodeId, "queued");
        const launch = launchReward(cfg, message.nodeId, rewardType)
          .catch(error => updateRewardLaunch(message.nodeId, "error", error.message))
          .finally(() => rewardLaunches.delete(message.nodeId));
        rewardLaunches.set(message.nodeId, launch);
      }
      return { queued: true, nodeIds: [] };
    }
    return sync();
  }

  async function updateRewardLaunch(nodeId, state, error = "") {
    return rewardTransaction(async () => {
      const value = rewardState(await chrome.storage.local.get(REWARD_STORAGE_KEYS));
      if (!value.records[nodeId]) return;
      value.records[nodeId].launch = { state, error, updatedAt: Date.now() };
      await chrome.storage.local.set(rewardWrites(value.entries, value.records));
    });
  }

  async function launchReward(cfg, nodeId, rewardType, complexity) {
      await updateRewardLaunch(nodeId, "starting");
      await syncRewardBank(cfg);
      // Reward launch needs one task, not the full graph/source/ledger sync.
      const state = cleanState(await readState(cfg));
      let task = state?.tasks?.find(t => t.node_id === nodeId);
      if (!task) {
        const graph = await getGraph();
        const created = cleanState(await request(cfg, "/sync", {
          instance_id: cfg.instanceId,
          tasks: [rewardOnlyPayload(graph, nodeId)],
        }));
        task = created?.tasks?.find(item => item?.node_id === nodeId);
        if (!task) throw new Error("等待任务登记失败，请重试");
      }

      if (!task.completed) {
        const completed = await request(
          cfg,
          `/tasks/${encodeURIComponent(task.id)}/action`,
          {
            action: "complete",
            version: task.version,
            op_id: crypto.randomUUID(),
          }
        );
        task = completed.task;
      }
      // Record the completion as already sent. Otherwise the sync woken by the
      // patch below re-sends it with the stale version and 409s into a stuck conflict.
      // Queued behind any running sync (FIFO), not awaited, so the launch is not delayed.
      const doneTask = task;
      serialized(async () => {
        const fresh = await load();
        fresh.statuses = { ...fresh.statuses, [nodeId]: "resolved" };
        if (fresh.state?.tasks) {
          fresh.state.tasks = fresh.state.tasks.map(t => t?.id === doneTask.id ? doneTask : t);
        }
        await save(fresh);
      }).catch(error => console.warn("reward-status-baseline", error));
      await patchNode({ nodeId, patch: { status: "resolved", waiting: false } });

      const result = await request(
        cfg,
        `/tasks/${encodeURIComponent(task.id)}/reward`,
        { reward_type: rewardType },
        "POST",
        REWARD_REQUEST_TIMEOUT_MS
      );
      await updateRewardLaunch(nodeId, "started");
      await syncRewardBank(cfg);
      return result;
  }

  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (!message?.type?.startsWith("SG_FF_")) return false;
    if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL(""))) {
      respond({ ok: false, error: "仅允许 Graph 扩展页面操作" });
      return false;
    }
    // Saving remains a local queued write; spending always goes to the server.
    const operation = ["SG_FF_WEB_FOCUS", "SG_FF_AGENT_FOCUS", "SG_FF_DAILY_STATUS", "SG_FF_DAILY_SHOW", "SG_FF_RECORDER_SHOW", "SG_FF_PHONE_PAIR"].includes(message.type)
      ? command(message) : message.type === "SG_FF_DIAGNOSTICS" ? diagnostics() :
      ["SG_FF_REWARD_ACK", "SG_FF_REWARD_BALANCE"].includes(message.type)
      ? command(message) :
      message.type === "SG_FF_REWARD_CLASSIFY"
      ? rewardTransaction(async () => {
        const writes = classifyReward(await chrome.storage.local.get(REWARD_STORAGE_KEYS), message.nodeId, message.payload?.complexity);
        await chrome.storage.local.set(writes); return {};
      }) :
      message.type === "SG_FF_REWARD" ? command(message) :
      message.type === "SG_FF_REWARD_SAVE"
      ? Promise.resolve().then(() => saveTaskReward(message.nodeId, message.payload?.complexity)) : serialized(() => command(message));
    operation.then(data => respond({ ok: true, ...data }),
      error => respond({ ok: false, error: error.message }));
    return true;
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && [...REWARD_STORAGE_KEYS, "ctg:reward-ledger:v1", KEY]
      .some(key => changes[key] && (key !== KEY ||
        changes[key].oldValue?.token !== changes[key].newValue?.token ||
        changes[key].oldValue?.instanceId !== changes[key].newValue?.instanceId))) invalidateBalance();
    if (area === "local" && Object.keys(changes).some(key => key.startsWith("ctg:evidence:"))) {
      sourceGeneration++;
    }
    if (area !== "local" || !(changes["ctg:graph:v2"] || changes[REWARD_RECORDS_KEY] ||
        graphRuntimePaths(changes).some(path => ["replyChecks", "tabToConversation", "consoleReviewReceipts", "$nodeAgent", "$nodeMessageRefs"].includes(path[0])))) return;
    clearTimeout(debounce);
    const focusChanged = changes["ctg:graph:v2"]?.oldValue?.view?.userFocusNodeId !==
      changes["ctg:graph:v2"]?.newValue?.view?.userFocusNodeId;
    debounce = setTimeout(() => refreshSync().catch(() => {}), focusChanged ? 0 : 250);
  });
  chrome.alarms.onAlarm.addListener(alarm => {
    if (alarm.name === "focusflow-sync") refreshSync().catch(() => {});
  });
  // A task saved in the desktop overlay should reach the queue in seconds: one parked request
  // to the local service (like the herdr and web-focus watchers) wakes a sync when a desktop
  // task this worker has not seen appears. No timer runs while idle.
  let knownDesktop = null;
  async function watchDesktopTasks() {
    // unref (Node only) lets tests exit; browsers return a number and skip it.
    const pause = ms => new Promise(resolve => setTimeout(resolve, ms).unref?.());
    for (;;) {
      try {
        const cfg = await configStore.peek();
        if (!cfg.token || cfg.focusflowSyncDisabled) { await pause(10000); continue; }
        const startedAt = Date.now();
        const ids = (await request(cfg, "/desktop-tasks", { known: knownDesktop && [...knownDesktop], wait: 20 },
          "POST", 30000)).node_ids || [];
        const fresh = knownDesktop ? ids.filter(id => !knownDesktop.has(id)) : [];
        knownDesktop = new Set(ids);
        if (fresh.length) {
          // Import straight from the lightweight state read: a full sync first rebuilds the whole
          // graph payload, which is what made new tasks appear late. The graph write then wakes
          // the sidebar bridge, and the regular sync catches up afterwards.
          const remote = cleanState(await readState(cfg));
          if (importDailyTasks && await importDailyTasks(remote.tasks)) enrichedPayloadCache = null;
          refreshSync().catch(() => {});
        }
        // A service that answers without parking the request (older build, error page)
        // must not turn this loop into a busy spin.
        if (Date.now() - startedAt < 1000) await pause(2000);
      } catch (_error) {
        await pause(5000);
      }
    }
  }
  watchDesktopTasks();
  // Alarms can be lost on restart; recreating one named alarm is idempotent.
  load().then(cfg => {
    if (cfg.token && !cfg.focusflowSyncDisabled) {
      chrome.alarms.create("focusflow-sync", { periodInMinutes: 1 });
    }
  });
  return { command };
}
import { graphRuntimePaths } from "./graph-runtime.js";
