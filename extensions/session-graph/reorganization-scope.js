import { effectiveMessageRefs, effectiveParentId, effectiveType, isNodeHidden } from "./graph-core.js";

// Sol reorganizes only Tasks whose cards or source messages changed since it
// last saw them; every REORGANIZATION_FULL_INTERVAL replies it sees every open
// Task again. Closed Tasks never enter either scope.
export const REORGANIZATION_FULL_INTERVAL = 100;
export const LOOSE_SCOPE = "__loose__";

export function owningTaskId(graph, node) {
  const seen = new Set();
  while (node && !seen.has(node.id)) {
    seen.add(node.id);
    if (effectiveType(node) === "Task") return node.id;
    node = graph.nodes[effectiveParentId(node)];
  }
  return "";
}

function hash(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(16);
}

// One signature per Task: which cards sit under it and which messages they cite.
// Loose cards outside any Task share the LOOSE_SCOPE signature.
export function taskSignatures(graph, taskIds, looseIds = []) {
  const wanted = new Set(taskIds);
  const rows = new Map([...wanted, LOOSE_SCOPE].map(id => [id, []]));
  const loose = new Set(looseIds);
  for (const node of Object.values(graph.nodes || {})) {
    if (isNodeHidden(node)) continue;
    const owner = owningTaskId(graph, node);
    const key = wanted.has(owner) ? owner : !owner && loose.has(node.id) ? LOOSE_SCOPE : "";
    if (!key) continue;
    const refs = effectiveMessageRefs(node).map(r => `${r.conversationId}:${r.messageId}`).sort().join(",");
    rows.get(key).push(`${node.id}|${effectiveParentId(node) || ""}|${refs}`);
  }
  return Object.fromEntries([...rows].map(([id, list]) => [id, hash(list.sort().join("\n"))]));
}

export function fullReorganizationDue(state) {
  const due = Math.floor(Number(state.replyCount || 0) / REORGANIZATION_FULL_INTERVAL) * REORGANIZATION_FULL_INTERVAL;
  return due > Number(state.lastFullThreshold || 0) ? due : 0;
}

// The first run after this rule ships treats the current layout as already
// reorganized instead of re-sending every Task.
export function seedReorganizationScope(state, signatures) {
  let changed = false;
  if (state.lastFullThreshold == null) {
    state.lastFullThreshold = Math.floor(Number(state.replyCount || 0) / REORGANIZATION_FULL_INTERVAL) *
      REORGANIZATION_FULL_INTERVAL;
    changed = true;
  }
  if (!state.taskSignatures) { state.taskSignatures = { ...signatures }; changed = true; }
  return changed;
}

export function changedTaskIds(previous, current) {
  return Object.keys(current).filter(id => previous?.[id] !== current[id]);
}

// Only the run's own Tasks are marked seen; a Task that changed elsewhere
// mid-run stays pending. Tasks that are no longer open drop out.
export function recordTaskSignatures(state, signatures, seenIds, openIds) {
  const open = new Set([...openIds, LOOSE_SCOPE]);
  const next = Object.fromEntries(Object.entries(state.taskSignatures || {}).filter(([id]) => open.has(id)));
  for (const id of seenIds) if (open.has(id) && signatures[id]) next[id] = signatures[id];
  state.taskSignatures = next;
}

// Cards outside the focused Tasks are reference and move targets only.
export function focusedPatch(patch, frozenIds) {
  if (!frozenIds?.size) return patch;
  const frozen = id => frozenIds.has(String(id));
  return { ...patch,
    update_nodes: (patch.update_nodes || []).filter(item => !frozen(item.id)),
    merges: (patch.merges || []).filter(m => !frozen(m.source_id) && !frozen(m.target_id)),
    splits: (patch.splits || []).filter(s => !frozen(s.source_id)),
  };
}
