import { boundReorganizationInput, REORGANIZATION_LIMITS } from "./reorganization-safety.js";

export const REORGANIZATION_MAX_BATCHES = 64;
export const reorganizationInputBytes = value => new TextEncoder().encode(JSON.stringify(value)).byteLength;
export function reorganizationFieldBytes(input) {
  return Object.fromEntries(Object.entries(input).map(([key, value]) => [key, reorganizationInputBytes(value)]));
}
const fail = message => {
  throw Object.assign(new Error(message), { code: "REORGANIZATION_INPUT_TOO_LARGE", retryable: false });
};

export function activeReorganizationInput(raw) {
  // "parked" is a switched-away Task, not an archive (graph-core deriveTaskContext).
  const active = raw.graph.nodes.filter(n => !n.context_only && !n.structure_only && !n.hidden && !n.archived &&
    !n.merged_into && !n.replaced && !n.user_accepted &&
    !["resolved", "completed", "merged", "archived"].includes(n.status));
  const ids = new Set(active.map(n => n.id));
  const all = new Map(raw.graph.nodes.map(n => [n.id, n]));
  // Finished cards inside an active Task stay movable so the Task can be
  // reshaped into one chain; their content is frozen (structure_only).
  const owningTask = node => {
    let parent = node.parent_id;
    const seen = new Set();
    while (parent && all.has(parent) && !seen.has(parent)) {
      seen.add(parent);
      if (all.get(parent).type === "Task") return parent;
      parent = all.get(parent).parent_id;
    }
    return "";
  };
  const structure = new Set(raw.graph.nodes.filter(n => n.structure_only || (!ids.has(n.id) &&
    !n.context_only && !n.hidden && !n.archived && !n.merged_into && !n.replaced && n.type !== "Task" &&
    ids.has(owningTask(n)))).map(n => n.id));
  const included = new Set([...ids, ...structure]);
  // A focused run still lists the other open Tasks so cards can move into them.
  for (const node of [...active, ...raw.graph.nodes.filter(n => n.focus_target)]) {
    let parent = node.parent_id;
    const seen = new Set();
    while (parent && all.has(parent) && !seen.has(parent)) {
      seen.add(parent); included.add(parent); parent = all.get(parent).parent_id;
    }
  }
  for (const node of raw.graph.nodes) if (node.focus_target) included.add(node.id);
  const catalogIds = new Set(included);
  // Retain incident relations, even to inactive endpoints, as minimal boundary
  // context. They do not expand the repeated merge-candidate catalog.
  const edges = raw.graph.edges.filter(e => ids.has(e.from) || ids.has(e.to) ||
    (included.has(e.from) && included.has(e.to)));
  for (const edge of edges) for (const endpoint of [edge.from, edge.to]) {
    let id = endpoint;
    const seen = new Set();
    while (id && all.has(id) && !seen.has(id)) {
      seen.add(id); included.add(id); id = all.get(id).parent_id;
    }
  }
  const refs = new Set(active.flatMap(n => (n.message_refs || [])
    .map(r => JSON.stringify([r.conversation_id, r.message_id]))));
  return { ...raw,
    graph: {
      nodes: raw.graph.nodes.filter(n => included.has(n.id)).map(n => ids.has(n.id) ? n : structure.has(n.id) ? {
        id: n.id, type: n.type, title: n.title, summary: String(n.summary || "").slice(0, 160),
        status: n.status, parent_id: n.parent_id, order: n.order, user_locked: n.user_locked,
        user_locked_fields: n.user_locked_fields, user_accepted: n.user_accepted,
        merge_source_protected: n.merge_source_protected, structure_only: true,
      } : {
        id: n.id, type: n.type, title: String(n.title || "").slice(0, 64), parent_id: n.parent_id,
        status: n.status, user_locked: n.user_locked, user_accepted: n.user_accepted,
        merge_source_protected: n.merge_source_protected, context_only: true,
        boundary_context: !catalogIds.has(n.id),
      }),
      edges: edges.filter(e => included.has(e.from) && included.has(e.to)),
    },
    tasks: raw.tasks.filter(t => ids.has(t.id)),
    source_evidence: (raw.source_evidence || []).flatMap(e => {
      const referenced = refs.has(JSON.stringify([e.conversation_id, e.message_id]));
      const chunks = (e.chunks || []).map(c => ({ ...c,
        facts: (c.facts || []).filter(f => f.node_id ? ids.has(f.node_id) : referenced),
      })).filter(c => c.facts.length);
      return chunks.length ? [{ ...e, chunks }] : [];
    }),
  };
}

// Content-addressed markers detect edited facts as well as newly appended messages.
// Retain only the current scope; missing/evicted markers safely resend full evidence.
export async function incrementalReorganizationEvidence(raw, previous = {}) {
  const baseline = {}, changed = [];
  let retained = 0;
  for (const item of raw.source_evidence || []) {
    const key = JSON.stringify([item.conversation_id, item.message_id]);
    const digest = await crypto.subtle.digest("SHA-256",
      new TextEncoder().encode(JSON.stringify(item)));
    const marker = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
    if (retained < 16384) { baseline[key] = marker; retained++; }
    if (previous[key] !== marker) changed.push(item);
  }
  return { input: { ...raw, source_evidence: changed }, baseline };
}

// Detail units are lossless. Ancestors and edge endpoints are repeated to close
// topology; the catalog exposes cross-batch targets without duplicating evidence.
export function partitionReorganizationInput(raw, limits = REORGANIZATION_LIMITS) {
  raw = activeReorganizationInput(raw);
  const byId = new Map(raw.graph.nodes.map(n => [n.id, n]));
  const catalogFields = ["id", "title", "parent_id", "type", "merge_source_protected", "user_locked", "user_accepted"];
  const catalog = raw.graph.nodes.filter(n => !n.boundary_context).map(n => [n.id, String(n.title || "").slice(0, 64),
    n.parent_id || "", n.type, Boolean(n.merge_source_protected), Boolean(n.user_locked), Boolean(n.user_accepted)]);
  const units = [];
  // Depth-first order keeps each Task subtree contiguous, so one batch sees a
  // whole chain instead of the same sibling rank from many Tasks.
  const kids = new Map();
  const bySlot = (a, b) => Number(a.order || 0) - Number(b.order || 0) || a.id.localeCompare(b.id);
  for (const node of raw.graph.nodes) {
    const parent = node.parent_id && byId.has(node.parent_id) ? node.parent_id : "";
    if (!kids.has(parent)) kids.set(parent, []);
    kids.get(parent).push(node);
  }
  const visited = new Set();
  const visit = node => {
    if (visited.has(node.id)) return;
    visited.add(node.id); units.push({ node: node.id });
    for (const child of (kids.get(node.id) || []).sort(bySlot)) visit(child);
  };
  for (const root of (kids.get("") || []).sort(bySlot)) visit(root);
  for (const node of [...raw.graph.nodes].sort(bySlot)) visit(node);
  // An edge rides right after its later endpoint, so it rarely drags in cards
  // from elsewhere; a trailing edge-only batch would list hundreds of cards.
  const slot = new Map(units.map((u, i) => [u.node, i]));
  const after = new Map();
  for (const edge of raw.graph.edges) {
    const at = Math.max(slot.get(edge.from) ?? -1, slot.get(edge.to) ?? -1);
    if (!after.has(at)) after.set(at, []);
    after.get(at).push({ edge });
  }
  units.splice(0, units.length, ...(after.get(-1) || []),
    ...units.flatMap((u, i) => [u, ...(after.get(i) || [])]));
  for (const evidence of raw.source_evidence || []) {
    if (!evidence.chunks?.length) units.push({ evidence });
    for (const chunk of evidence.chunks || []) {
      if (!chunk.facts?.length) units.push({ evidence: { ...evidence, chunks: [chunk] } });
      for (const fact of chunk.facts || []) {
        units.push({ evidence: { ...evidence, chunks: [{ ...chunk, facts: [fact] }] } });
      }
    }
  }
  const render = selected => {
    const ids = new Set(selected.flatMap(u => u.node ? [u.node] :
      u.edge ? [u.edge.from, u.edge.to] :
        (u.evidence?.chunks || []).flatMap(c => (c.facts || []).map(f => f.node_id).filter(id => byId.has(id)))));
    for (const id of [...ids]) {
      let node = byId.get(id);
      const seen = new Set();
      while (node?.parent_id && byId.has(node.parent_id) && !seen.has(node.id)) {
        seen.add(node.id); ids.add(node.parent_id); node = byId.get(node.parent_id);
      }
    }
    const previous = raw.previous_priority || {};
    // Estimates and duplicated title/summary belong to the subsequent review.
    const tasks = raw.tasks.filter(t => ids.has(t.id)).map(t => ({
      id: t.id, execution_route: t.execution_route, user_priority: t.user_priority,
      user_keep: t.user_keep, user_priority_rank: t.user_priority_rank,
    }));
    const taskIds = new Set(tasks.map(t => t.id));
    return {
      ...raw,
      open_conversations: (raw.open_conversations || []).map(c => ({
        ...c, node_ids: c.node_ids?.filter(id => ids.has(id)),
        binding: c.binding ? Object.fromEntries(Object.entries(c.binding).filter(([, id]) => ids.has(id))) : null,
      })),
      graph: { nodes: [...ids].map(id => byId.get(id)).filter(Boolean),
        edges: raw.graph.edges.filter(e => ids.has(e.from) && ids.has(e.to)) },
      tasks,
      source_evidence: selected.filter(u => u.evidence).map(u => u.evidence),
      previous_priority: {
        ordered_task_ids: (previous.ordered_task_ids || []).filter(id => taskIds.has(id)),
        excluded_task_ids: (previous.excluded_task_ids || []).filter(id => taskIds.has(id)),
        items: Object.fromEntries(Object.entries(previous.items || {}).filter(([id]) => taskIds.has(id))),
      },
      batch_catalog: catalog,
      batch_catalog_fields: catalogFields,
      batch: { index: 64, count: 65, phase: "structure", atomic: true },
    };
  };
  const batches = [];
  // The detail cap bounds the reply: every listed card may need an update row.
  const fits = (input, selected) => reorganizationInputBytes(input) <= limits.maxBytes &&
        input.graph.nodes.length <= limits.maxNodes && input.graph.edges.length <= limits.maxEdges &&
        input.tasks.length <= limits.maxTasks &&
        new Set(selected.flatMap(u => u.node ? [u.node] : u.edge ? [u.edge.from, u.edge.to] : []))
          .size <= (limits.maxDetailNodes || Infinity);
  let offset = 0;
  while (offset < units.length) {
    let low = 1, high = units.length - offset, best = null, consumed = 0;
    // Find the largest fitting prefix instead of paying for half-empty batches.
    while (low <= high) {
      const length = Math.floor((low + high) / 2);
      const selected = units.slice(offset, offset + length);
      const input = render(selected);
      if (fits(input, selected)) { best = input; consumed = length; low = length + 1; }
      else high = length - 1;
    }
    if (!best) fail("自动分批的单个节点、证据或全图目录超过安全上限；全部结果未提交。");
    batches.push(best);
    offset += consumed;
    if (batches.length >= REORGANIZATION_MAX_BATCHES)
      fail(`自动分批超过 ${REORGANIZATION_MAX_BATCHES} 批上限；全部结果未提交。`);
  }
  return batches.map((input, index) => ({
    ...input, batch: { ...input.batch, index: index + 1, count: batches.length + 1 },
  }));
}

export function combineReorganizationPatches(analyses) {
  const patch = { merges: [], splits: [], update_nodes: [], remove_edge_ids: [], add_edges: [] };
  for (const key of Object.keys(patch)) {
    const seen = new Set();
    for (const analysis of analyses) for (const item of analysis.patch?.[key] || []) {
      const value = JSON.stringify(item);
      if (!seen.has(value)) { seen.add(value); patch[key].push(item); }
    }
  }
  // The same repetition lets two batches split one shared card differently.
  // The owner batch comes first, so its split stands; a later different split
  // is dropped along with that run's references to the IDs it invented, which
  // would otherwise fail the scope check. A reply contradicting itself rejects.
  const splits = new Map();
  const splitBatch = new Map();
  const dropped = new Set();
  for (const [index, analysis] of analyses.entries()) for (const item of analysis.patch?.splits || []) {
    const previous = splits.get(item.source_id);
    if (!previous) { splits.set(item.source_id, item); splitBatch.set(item.source_id, index); continue; }
    if (JSON.stringify(previous) === JSON.stringify(item)) continue;
    if (splitBatch.get(item.source_id) === index) throw new Error(`批次结构操作冲突：${item.source_id}`);
    for (const node of item.new_nodes || []) dropped.add(String(node.id));
  }
  patch.splits = [...splits.values()];
  for (const split of patch.splits) for (const node of split.new_nodes || []) dropped.delete(String(node.id));
  if (dropped.size) {
    const gone = id => id != null && dropped.has(String(id));
    const liveEdges = edges => edges.filter(e => !gone(e.from) && !gone(e.to));
    const keepParent = item => gone(item.parent_id) ? { ...item, parent_id: null } : item;
    patch.update_nodes = patch.update_nodes.filter(n => !gone(n.id)).map(keepParent);
    patch.add_edges = liveEdges(patch.add_edges);
    patch.splits = patch.splits.map(split => ({
      ...split,
      ...(Array.isArray(split.new_nodes) ? { new_nodes: split.new_nodes.map(keepParent) } : {}),
      ...(Array.isArray(split.child_assignments) ? { child_assignments: split.child_assignments
        .filter(a => !gone(a.child_id) && !gone(a.new_parent_id)) } : {}),
      ...(Array.isArray(split.add_edges) ? { add_edges: liveEdges(split.add_edges) } : {}),
    }));
  }
  // Ancestors repeat in every batch as context, so two batches may word the
  // same node differently. The batch that owns the node comes first (units are
  // ordered depth-first); later batches only fill fields it left empty.
  const updates = new Map();
  for (const item of patch.update_nodes) {
    const previous = updates.get(item.id);
    if (!previous) { updates.set(item.id, { ...item }); continue; }
    for (const [field, value] of Object.entries(item)) {
      if (field === "source_message_ids") {
        previous[field] = [...new Set([...(previous[field] || []), ...(value || [])])];
      } else if (previous[field] == null || previous[field] === "") previous[field] = value;
    }
  }
  patch.update_nodes = [...updates.values()];
  // A duplicate card is often listed in several batches, and each batch may
  // pick a different survivor. The first batch's choice stands; a later batch
  // cannot redirect or reverse it. A reply contradicting itself still rejects.
  const sources = new Map();
  const batchOf = new Map();
  patch.merges = [];
  for (const [index, analysis] of analyses.entries()) for (const merge of analysis.patch?.merges || []) {
    if (dropped.has(String(merge.source_id)) || dropped.has(String(merge.target_id))) continue;
    if (sources.has(merge.source_id)) {
      if (sources.get(merge.source_id) !== merge.target_id && batchOf.get(merge.source_id) === index)
        throw new Error(`批次合并目标冲突：${merge.source_id}`);
      continue;
    }
    const chain = [merge.source_id];
    let target = merge.target_id;
    while (sources.has(target) && !chain.includes(target)) { chain.push(target); target = sources.get(target); }
    if (chain.includes(target)) {
      if (chain.every(id => id === merge.source_id || batchOf.get(id) === index))
        throw new Error("批次合并存在循环，全部结果未提交");
      continue;
    }
    sources.set(merge.source_id, merge.target_id);
    batchOf.set(merge.source_id, index);
    patch.merges.push({ ...merge });
  }
  for (const merge of patch.merges) {
    let target = merge.target_id;
    while (sources.has(target)) target = sources.get(target);
    merge.target_id = target;
  }
  return patch;
}

export async function requestReorganizationBatches(inputs, request) {
  const analyses = await concurrentReorganizationRequests(inputs, request);
  return { patch: combineReorganizationPatches(analyses), model: analyses.at(-1)?.model };
}

export async function retryReorganizationRequest(input, request, sleep = ms =>
  new Promise(resolve => setTimeout(resolve, ms))) {
  for (let attempt = 0; ; attempt++) {
    try { return await request(input); }
    catch (error) {
      if (Number(error.status) !== 429 || attempt >= 3) throw error;
      await sleep(Math.min(30000, Math.max(1000 * 2 ** attempt, Number(error.retryAfterMs) || 0)));
    }
  }
}

export async function concurrentReorganizationRequests(inputs, request) {
  const results = new Array(inputs.length);
  let next = 0, failure;
  async function worker() {
    while (!failure && next < inputs.length) {
      const index = next++, input = inputs[index];
      try { results[index] = await request(input); }
      catch (error) {
        failure ||= Object.assign(error, {
          batchIndex: input.batch?.index || index + 1,
          batchCount: input.batch?.count || inputs.length,
        });
      }
    }
  }
  // Drain in-flight requests before surfacing failure; no late write after abort.
  await Promise.all(Array.from({ length: Math.min(3, inputs.length) }, worker));
  if (failure) throw failure;
  return results;
}

export function finalReorganizationReviewInputs(raw, offset = 0) {
  raw = activeReorganizationInput(raw);
  const count = offset + Math.ceil(raw.tasks.length / 100) + 1;
  if (count > REORGANIZATION_MAX_BATCHES) fail(`自动分批超过 ${REORGANIZATION_MAX_BATCHES} 批上限；全部结果未提交。`);
  const inputs = [];
  for (let i = 0; i < raw.tasks.length; i += 100) {
    inputs.push(boundReorganizationInput({
      ...raw, graph: { nodes: [], edges: [] }, source_evidence: [],
      open_conversations: [], agent_states: [], tasks: raw.tasks.slice(i, i + 100),
      batch: { phase: "priority", index: offset + inputs.length + 1, count, atomic: true },
    }));
  }
  return inputs;
}

export function priorityOrderInput(raw, reviews, count) {
  const items = reviews.flatMap(r => r.tasks || []);
  const byId = new Map(raw.tasks.map(t => [t.id, t]));
  for (const length of [160, 80, 32, 0]) {
    const input = {
      mode: "full_reorganization", preference_text: raw.preference_text,
      ...(raw.priority_feedback && { priority_feedback: raw.priority_feedback }),
      batch: { phase: "priority_order", index: count, count, atomic: true },
      tasks: items.map((item, index) => ({
        index, title: String(byId.get(item.id)?.title || "").slice(0, Math.max(48, length)),
        importance_tier: item.importance_tier, urgency_tier: item.urgency_tier,
        goal_channel: item.goal_channel,
        decision: item.decision, waiting: item.waiting,
        reason: String(item.reason || "").slice(0, length),
        user_priority: byId.get(item.id)?.user_priority,
        user_priority_rank: byId.get(item.id)?.user_priority_rank,
      })),
    };
    if (reorganizationInputBytes(input) <= REORGANIZATION_LIMITS.maxBytes) return input;
  }
  fail("全局排序目录超过安全上限；全部结果未提交。");
}

export function orderedPriorityReview(reviews, order) {
  const tasks = reviews.flatMap(r => r.tasks || []);
  if (!Array.isArray(order) || order.length !== tasks.length || new Set(order).size !== tasks.length ||
      order.some(i => !Number.isInteger(i) || i < 0 || i >= tasks.length))
    throw new Error("全局排序未完整覆盖最终活动 Task");
  const diffs = [...new Map(reviews.filter(r => r.preference_diff?.replacement_text)
    .map(r => [JSON.stringify(r.preference_diff), r.preference_diff])).values()];
  if (diffs.length > 1) throw new Error("批次偏好建议冲突，全部结果未提交");
  return { tasks: order.map((index, rank) => ({ ...tasks[index], rank: rank + 1 })),
    questions: [...new Map(reviews.flatMap(r => r.questions || []).map(q => [JSON.stringify(q), q])).values()],
    preference_diff: diffs[0] || { summary: "", reason: "", replacement_text: "" },
  };
}
