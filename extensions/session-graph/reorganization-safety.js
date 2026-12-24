import { effectiveParentId, isNodeHidden } from "./graph-core.js";

export const REORGANIZATION_LIMITS = Object.freeze({
  maxBytes: 768 * 1024, maxNodes: 16384, maxEdges: 32768, maxTasks: 4096, maxDetailNodes: 120,
});
export const REORGANIZATION_REPLY_INTERVAL = 15;
export const REORGANIZATION_MAX_FAILURES = 3;

export function refreshReorganizationBudget(state) {
  if (state.inputBudgetBytes === REORGANIZATION_LIMITS.maxBytes && state.batchingVersion === 1) return false;
  state.inputBudgetBytes = REORGANIZATION_LIMITS.maxBytes;
  state.batchingVersion = 1;
  if (state.retryable === false && /快照超过.*安全上限/.test(state.lastError || "")) {
    Object.assign(state, { retryable: true, retryCount: 0, nextRetryAt: 0,
      historyPending: true, status: "queued", lastError: "", failedBatch: 0 });
  }
  return true;
}

export function scheduleReplyThreshold(state) {
  const threshold = Math.floor(Number(state.replyCount || 0) / REORGANIZATION_REPLY_INTERVAL) *
    REORGANIZATION_REPLY_INTERVAL;
  if (threshold <= Number(state.lastScheduledThreshold || 0)) return false;
  Object.assign(state, { lastScheduledThreshold: threshold, pendingThreshold: threshold,
    retryCount: 0, nextRetryAt: 0, retryable: true, retryThreshold: threshold });
  return true;
}

export function recordCompletedAssistantReplies(graph, conversationId, messages) {
  const state = graph.reorganization ||= {};
  const counted = state.countedAssistantMessageIds ||= {};
  let changed = false;
  for (const message of messages) {
    if (message.source?.role !== "assistant" || message.auto?.streaming ||
        !String(message.source.text || "").trim()) continue;
    const key = `${conversationId}:${message.id}`;
    if (counted[key]) continue;
    counted[key] = true;
    state.replyCount = Number(state.replyCount || 0) + 1;
    changed = true;
  }
  return scheduleReplyThreshold(state) || changed;
}

function oversized() {
  return Object.assign(new Error("重整快照超过扩容后的安全上限；本次未发送模型请求，全部节点与原文保留。请分批整理后重试。"), {
    code: "REORGANIZATION_INPUT_TOO_LARGE", retryable: false,
  });
}
const text = (value, length) => String(value || "").slice(0, length);

// Keep every node/edge/task ID in the scope. Compress descriptive text and
// source previews, never silently drop topology or required task coverage.
export function boundReorganizationInput(input, limits = REORGANIZATION_LIMITS) {
  if (input.graph.nodes.length > limits.maxNodes || input.graph.edges.length > limits.maxEdges ||
      input.tasks.length > limits.maxTasks) throw oversized();
  const taskIds = new Set(input.tasks.map(t => t.id));
  for (const [summaryLimit, titleLimit, refLimit] of [[2048, 200, 16], [768, 160, 8], [256, 96, 4], [64, 64, 2], [0, 48, 0]]) {
    const nodes = input.graph.nodes.map(n => ({
      ...n, title: text(n.title, titleLimit), summary: text(n.summary, summaryLimit),
      message_refs: n.message_refs.slice(0, refLimit),
    }));
    const tasks = input.tasks.map(t => ({
      ...t, title: text(t.title, titleLimit), summary: text(t.summary, summaryLimit),
      project: text(t.project, titleLimit),
    }));
    const previous = input.previous_priority || {};
    const items = Object.fromEntries(Object.entries(previous.items || {})
      .filter(([id]) => taskIds.has(id)).map(([id, item]) => [id, {
        rank: item.rank, decision: item.decision, importanceTier: item.importanceTier,
        urgencyTier: item.urgencyTier, waiting: item.waiting,
        reason: text(item.reason, 160),
      }]));
    const bounded = { ...input, graph: { nodes, edges: input.graph.edges }, tasks,
      ...(input.source_evidence ? { source_evidence: input.source_evidence.map(message => ({
        ...message, chunks: message.chunks.map(chunk => ({ ...chunk,
          facts: chunk.facts.map(fact => ({ ...fact, title: text(fact.title, titleLimit),
            summary: text(fact.summary, summaryLimit) })),
        })),
      })) } : {}),
      previous_priority: {
        ordered_task_ids: (previous.ordered_task_ids || []).filter(id => taskIds.has(id)),
        excluded_task_ids: (previous.excluded_task_ids || []).filter(id => taskIds.has(id)), items,
      },
      snapshot_budget: {
        max_bytes: limits.maxBytes, all_scope_ids_preserved: true,
        summary_char_limit: summaryLimit, title_char_limit: titleLimit,
        message_refs_per_node: refLimit, descriptions_and_refs_may_be_truncated: true,
        all_source_message_ids_and_chunk_ranges_preserved: true,
      },
    };
    if (new TextEncoder().encode(JSON.stringify(bounded)).byteLength <= limits.maxBytes) return bounded;
  }
  throw oversized();
}

// This runs twice per model request, not per UI render. Only what the run read
// and the user decided can make its result stale: the snapshot's nodes and
// edges (existence, type, manual edits) and the preference text. New pages,
// new Agent replies and nodes created mid-run are left for the next quick
// organize instead of discarding minutes of model work.
export function reorganizationVersion(graph, preferenceText = "", scope = {}) {
  const nodeIds = scope.nodeIds || Object.keys(graph.nodes || {});
  const edgeIds = scope.edgeIds || Object.keys(graph.edges || {});
  const nodes = Object.fromEntries(nodeIds.map(id => {
    const node = graph.nodes?.[id];
    return [id, node ? { type: node.type, hidden: isNodeHidden(node), user: node.user || null } : null];
  }));
  const edges = Object.fromEntries(edgeIds.map(id => {
    const edge = graph.edges?.[id];
    return [id, edge ? { from: edge.from, to: edge.to, user: edge.user || null } : null];
  }));
  return JSON.stringify({ nodes, edges, preferenceText });
}

// Automatic text a quick organize wrote to a snapshot node mid-run. The run's
// own wording for that node is older, so the commit keeps the newer text.
export function reorganizationAutoVersions(graph, nodeIds) {
  return Object.fromEntries(nodeIds.map(id => {
    const { updatedAt, agentState, agentSourceError, ...auto } = graph.nodes?.[id]?.auto || {};
    return [id, JSON.stringify(auto)];
  }));
}

export function changedAutoNodeIds(graph, snapshot) {
  const now = reorganizationAutoVersions(graph, Object.keys(snapshot.autoVersions || {}));
  return new Set(Object.keys(now).filter(id => now[id] !== snapshot.autoVersions[id]));
}

export function assertFreshReorganization(graph, snapshot, preferenceText) {
  if (reorganizationVersion(graph, preferenceText, snapshot) !== snapshot.version) {
    throw Object.assign(new Error("重整期间图或用户设置已变化，旧结果已丢弃，不会覆盖新修改。"), {
      code: "REORGANIZATION_STALE",
    });
  }
}

export function reorganizationRetryDelay(state, now = Date.now()) {
  if (!(state?.historyPending || Number(state?.pendingThreshold) > Number(state?.lastCompletedThreshold || 0)) ||
      state?.retryable === false || Number(state?.retryCount || 0) >= REORGANIZATION_MAX_FAILURES) return null;
  return Math.max(0, Number(state.nextRetryAt || 0) - now);
}
export function recordReorganizationFailure(state, threshold, error, now = Date.now()) {
  const retryCount = state.retryThreshold === threshold ? Number(state.retryCount || 0) + 1 : 1;
  return { ...state, retryThreshold: threshold, retryCount,
    retryable: error.retryable !== false && retryCount < REORGANIZATION_MAX_FAILURES,
    nextRetryAt: now + Math.min(120000, 30000 * (2 ** (retryCount - 1))) };
}

export function assertReorganizationScope(graph, result, context) {
  if (!context?.nodeIds) return;
  const existing = new Set(context.nodeIds);
  const allowed = new Set(existing);
  const edges = new Set(context.edgeIds || []);
  const fail = id => { throw Object.assign(new Error(`重整操作超出快照范围：${String(id)}`), {
    code: "REORGANIZATION_OUT_OF_SCOPE", retryable: false,
  }); };
  const requireNode = id => { if (!allowed.has(String(id))) fail(id); };
  const requireParent = id => { if (id != null && String(id) !== "") requireNode(id); };
  for (const split of result.splits || []) {
    if (!existing.has(String(split.source_id))) fail(split.source_id);
    for (const n of split.new_nodes || []) {
      const id = String(n.id || "");
      if (!id || graph.nodes[id] || allowed.has(id)) fail(id);
      allowed.add(id);
    }
  }
  const allowedRefs = context.messageRefs && new Set(context.messageRefs.map(r =>
    JSON.stringify([r.conversation_id, r.message_id])));
  const checkRefs = item => {
    if (!allowedRefs) return;
    for (const ref of item.source_message_refs || []) {
      if (!allowedRefs.has(JSON.stringify([ref.conversation_id, ref.message_id]))) fail("message_refs");
    }
  };
  const checkEdge = edge => {
    requireNode(edge.from); requireNode(edge.to);
    if (edge.id && graph.edges[edge.id] && !edges.has(String(edge.id))) fail(edge.id);
  };
  // Merge/split helpers also move children, rewrite incident edges and bindings.
  // Validate those implicit effects, not only the IDs returned by the model.
  const checkReplacement = source => {
    if (!existing.has(String(source))) fail(source);
    for (const n of Object.values(graph.nodes)) {
      if (effectiveParentId(n) === source && !existing.has(n.id)) fail(n.id);
    }
    for (const edge of Object.values(graph.edges)) {
      if ((edge.from === source || edge.to === source) &&
          (!edges.has(edge.id) || !existing.has(edge.from) || !existing.has(edge.to))) fail(edge.id);
    }
    if (context.conversationIds) {
      const conversations = new Set(context.conversationIds);
      for (const [id, binding] of Object.entries(graph.bindings)) {
        if (!conversations.has(id) && Object.values(binding).includes(source)) fail(id);
      }
    }
  };
  for (const id of result.remove_edge_ids || []) if (!edges.has(String(id))) fail(id);
  for (const merge of result.merges || []) {
    checkReplacement(String(merge.source_id)); requireNode(merge.target_id);
    if (!existing.has(String(merge.target_id))) fail(merge.target_id);
  }
  for (const split of result.splits || []) {
    checkReplacement(String(split.source_id));
    for (const n of split.new_nodes || []) {
      requireParent(n.parent_id ?? effectiveParentId(graph.nodes[split.source_id]));
      checkRefs(n);
      // The split helper generates this edge ID itself. It must not overwrite
      // an existing closed-scope relation even when the new node ID is unique.
      const generatedId = `reorg_parent_${n.id}`;
      if (graph.edges[generatedId]) fail(generatedId);
    }
    for (const assignment of split.child_assignments || []) {
      requireNode(assignment.child_id); requireNode(assignment.new_parent_id);
    }
    for (const edge of split.add_edges || []) checkEdge(edge);
  }
  for (const item of result.update_nodes || []) {
    requireNode(item.id); requireParent(item.parent_id); checkRefs(item);
  }
  for (const edge of result.add_edges || []) checkEdge(edge);
  for (const task of result.priority_review?.tasks || []) requireNode(task.id);
  return allowed;
}

// A model copying a long random ID sometimes gets one character wrong
// (2026-11-18: edge_f7de7c1d-... written as edge_f7de7c1f-...). An operation
// pointing at an ID that exists nowhere in the graph is dropped on its own
// instead of failing the whole run. IDs that do exist but sit outside the
// snapshot still fail assertReorganizationScope, unchanged.
export function dropMissingReorganizationRefs(graph, patch) {
  let dropped = 0;
  const keep = ok => { if (!ok) dropped++; return ok; };
  // A split whose source card does not exist is dropped first, so the IDs it
  // would have created do not count as existing for the other operations.
  const splits = Array.isArray(patch.splits)
    ? patch.splits.filter(s => keep(Boolean(graph.nodes[String(s.source_id)]))) : null;
  const created = new Set((splits || []).flatMap(s => (s.new_nodes || []).map(n => String(n.id || ""))));
  const node = id => Boolean(graph.nodes[String(id)]) || created.has(String(id));
  const missing = id => id != null && String(id) !== "" && !node(id);
  const edgesOk = edges => edges.filter(e => keep(!missing(e.from) && !missing(e.to)));
  // parent_id null means "leave the parent as it is" (graph-core applies a
  // parent only when it is non-null; a split falls back to the source parent).
  const parentOk = item => missing(item.parent_id) ? (dropped++, { ...item, parent_id: null }) : item;
  const out = { ...patch };
  if (splits) out.splits = splits.map(s => ({
    ...s,
    ...(Array.isArray(s.new_nodes) ? { new_nodes: s.new_nodes.map(parentOk) } : {}),
    ...(Array.isArray(s.child_assignments) ? { child_assignments: s.child_assignments
      .filter(a => keep(!missing(a.child_id) && !missing(a.new_parent_id))) } : {}),
    ...(Array.isArray(s.add_edges) ? { add_edges: edgesOk(s.add_edges) } : {}),
  }));
  if (Array.isArray(patch.merges)) out.merges = patch.merges.filter(m => keep(node(m.source_id) && node(m.target_id)));
  if (Array.isArray(patch.update_nodes)) out.update_nodes = patch.update_nodes.filter(n => keep(node(n.id))).map(parentOk);
  if (Array.isArray(patch.add_edges)) out.add_edges = edgesOk(patch.add_edges);
  if (Array.isArray(patch.remove_edge_ids)) out.remove_edge_ids = patch.remove_edge_ids.filter(id => keep(Boolean(graph.edges[String(id)])));
  return { patch: out, dropped };
}
