// Frozen pre-followup partition algorithm, for reproducible before/after costs.
// Audit-only: never imported by the extension runtime.
import { reorganizationInputBytes } from "./reorganization-batches.js";

export function baselinePartition(raw) {
  const byId = new Map(raw.graph.nodes.map(n => [n.id, n]));
  const catalogFields = ["id", "type", "title", "parent_id", "status", "user_locked",
    "merge_source_protected", "user_locked_fields", "user_structure_fields", "user_accepted"];
  const catalog = raw.graph.nodes.map(n => [n.id, n.type, String(n.title || "").slice(0, 96),
    n.parent_id || "", n.status, Boolean(n.user_locked), Boolean(n.merge_source_protected),
    n.user_locked_fields || [], n.user_structure_fields || [], Boolean(n.user_accepted)]);
  const rootOf = node => {
    const seen = new Set();
    while (node?.parent_id && byId.has(node.parent_id) && !seen.has(node.id)) {
      seen.add(node.id); node = byId.get(node.parent_id);
    }
    return node?.id || "";
  };
  const units = [...raw.graph.nodes].sort((a, b) =>
    rootOf(a).localeCompare(rootOf(b)) || Number(a.order || 0) - Number(b.order || 0) || a.id.localeCompare(b.id))
    .map(node => ({ node: node.id }));
  for (const edge of raw.graph.edges) units.push({ edge });
  for (const evidence of raw.source_evidence || []) {
    if (!evidence.chunks?.length) units.push({ evidence });
    for (const chunk of evidence.chunks || []) {
      if (!chunk.facts?.length) units.push({ evidence: { ...evidence, chunks: [chunk] } });
      for (const fact of chunk.facts || [])
        units.push({ evidence: { ...evidence, chunks: [{ ...chunk, facts: [fact] }] } });
    }
  }
  const render = selected => {
    const ids = new Set(selected.flatMap(u => u.node ? [u.node] : u.edge ? [u.edge.from, u.edge.to] :
      (u.evidence?.chunks || []).flatMap(c => (c.facts || []).map(f => f.node_id).filter(id => byId.has(id)))));
    for (const id of [...ids]) {
      let node = byId.get(id);
      const seen = new Set();
      while (node?.parent_id && byId.has(node.parent_id) && !seen.has(node.id)) {
        seen.add(node.id); ids.add(node.parent_id); node = byId.get(node.parent_id);
      }
    }
    const previous = raw.previous_priority || {}, tasks = raw.tasks.filter(t => ids.has(t.id));
    const taskIds = new Set(tasks.map(t => t.id));
    return { ...raw,
      open_conversations: (raw.open_conversations || []).map(c => ({ ...c,
        node_ids: c.node_ids?.filter(id => ids.has(id)),
        binding: c.binding ? Object.fromEntries(Object.entries(c.binding).filter(([, id]) => ids.has(id))) : null })),
      graph: { nodes: [...ids].map(id => byId.get(id)).filter(Boolean),
        edges: raw.graph.edges.filter(e => ids.has(e.from) && ids.has(e.to)) },
      tasks, source_evidence: selected.filter(u => u.evidence).map(u => u.evidence),
      previous_priority: {
        ordered_task_ids: (previous.ordered_task_ids || []).filter(id => taskIds.has(id)),
        excluded_task_ids: (previous.excluded_task_ids || []).filter(id => taskIds.has(id)),
        items: Object.fromEntries(Object.entries(previous.items || {}).filter(([id]) => taskIds.has(id))) },
      batch_catalog: catalog, batch_catalog_fields: catalogFields,
      batch: { index: 64, count: 65, phase: "structure", atomic: true } };
  };
  const batches = [];
  for (let offset = 0; offset < units.length;) {
    let low = 1, high = units.length - offset, best = null, consumed = 0;
    while (low <= high) {
      const length = Math.floor((low + high) / 2), input = render(units.slice(offset, offset + length));
      if (reorganizationInputBytes(input) <= 786432) {
        best = input; consumed = length; low = length + 1;
      } else high = length - 1;
    }
    if (!best || batches.length >= 64) throw Error("Baseline capacity");
    batches.push(best); offset += consumed;
  }
  return batches.map((input, index) => ({ ...input,
    batch: { ...input.batch, index: index + 1, count: batches.length + 1 } }));
}
