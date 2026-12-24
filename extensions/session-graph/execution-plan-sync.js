const owned = node => node?.source?.createdBy === "execution-plan";
// Only a renamed/rewritten card is the user's own note. user.parentId is not:
// merges and Del promotion re-parent mirrored children automatically.
const userWork = node => ["title", "summary"].some(key => Object.hasOwn(node.user || {}, key));

// Execution steps live inside the task (card "执行小步" panel and the desktop
// overlay), never as Graph nodes. Earlier versions mirrored every plan group
// and step into Branch/NextAction cards; retire those mirrors on each sync.
export function syncExecutionPlans(graph, _tasks) {
  let changed = false;
  for (const node of Object.values(graph.nodes || {})) {
    if (!owned(node) || node.auto?.replaced || userWork(node)) continue;
    node.auto = { ...node.auto, replaced: true };
    node.source.planRetired = true;
    changed = true;
  }
  return changed;
}

export function needsPlanRetirement(graph) {
  return Object.values(graph.nodes || {}).some(node => owned(node) && !node.auto?.replaced && !userWork(node));
}
