import { effectiveParentId, effectiveStatus, effectiveTitle, effectiveType, isNodeHidden } from "./graph-core.js";
import { applyReorganization } from "./priority-core.js";

// Replays one finished Sol reorganization without calling a model. An entry
// only applies while its card is still where Sol saw it: anything the user or a
// later parse moved or renamed since keeps the newer state. Closed branches
// (accepted or resolved Task/Project and everything under it) are left alone.
export function solLayoutPatch(graph, entries) {
  const nodes = graph.nodes || {};
  const live = id => nodes[id] && !isNodeHidden(nodes[id]);
  const closedCache = new Map();
  const closed = id => {
    if (closedCache.has(id)) return closedCache.get(id);
    closedCache.set(id, false);
    const node = nodes[id];
    const taskLevel = ["Task", "Project"].includes(effectiveType(node)) || !effectiveParentId(node);
    const value = Boolean(node) && ((taskLevel && node.user?.accepted === true) ||
      (["Task", "Project"].includes(effectiveType(node)) && effectiveStatus(node) === "resolved") ||
      (effectiveParentId(node) ? closed(effectiveParentId(node)) : false));
    closedCache.set(id, value);
    return value;
  };
  const update = new Map(), skipped = { missing: 0, closed: 0, movedSince: 0, renamedSince: 0 };
  for (const entry of entries) {
    if (!live(entry.id) || !live(entry.to)) { skipped.missing++; continue; }
    if (closed(entry.id) || closed(entry.to)) { skipped.closed++; continue; }
    const node = nodes[entry.id], item = { id: entry.id };
    if ((effectiveParentId(node) || "") !== entry.from) skipped.movedSince++;
    else {
      if (entry.from !== entry.to) item.parent_id = entry.to;
      item.order = entry.order;
    }
    if (entry.title) {
      if (effectiveTitle(node) === entry.oldTitle) item.title = entry.title;
      else skipped.renamedSince++;
    }
    if (entry.type) item.type = entry.type;
    if (Object.keys(item).length > 1) update.set(entry.id, item);
  }
  // Moves are only safe as a set; drop any whose skipped neighbours would
  // close a parent loop.
  const parentOf = id => update.get(id)?.parent_id ?? effectiveParentId(nodes[id]) ?? "";
  for (const item of update.values()) {
    if (item.parent_id == null) continue;
    const seen = new Set([item.id]);
    for (let up = parentOf(item.id); up; up = parentOf(up)) {
      if (seen.has(up)) { delete item.parent_id; delete item.order; break; }
      seen.add(up);
    }
  }
  return { update_nodes: [...update.values()], skipped };
}

export function applySolLayout(graph, entries) {
  const before = Object.fromEntries(Object.values(graph.nodes || {}).map(n => [n.id, effectiveParentId(n) || ""]));
  const titles = Object.fromEntries(Object.values(graph.nodes || {}).map(n => [n.id, effectiveTitle(n)]));
  const patch = solLayoutPatch(graph, entries);
  const next = applyReorganization(graph, { update_nodes: patch.update_nodes });
  const changed = Object.values(next.nodes).filter(n => !isNodeHidden(n));
  return {
    graph: next,
    movedNodeIds: changed.filter(n => before[n.id] !== (effectiveParentId(n) || "")).map(n => n.id),
    retitled: changed.filter(n => n.id in titles && titles[n.id] !== effectiveTitle(n)).length,
    skipped: patch.skipped,
  };
}
