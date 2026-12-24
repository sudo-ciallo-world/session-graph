import { createUserNode, emptyGraph, effectiveOrder, effectiveParentId, isNodeHidden } from "./graph-core.js";
import { updateAcceptance } from "./acceptance-core.js";

export function importLocalTasks(graph, tasks) {
  let changed = false;
  for (const task of tasks) {
    const desktop = task?.desktop_created && task.node_id?.startsWith("desktop:");
    const daily = task?.daily_created && task.node_id?.startsWith("daily:");
    if (!desktop && !daily) continue;
    let node = graph.nodes[task.node_id];
    if (!node) {
      const result = createUserNode(emptyGraph(), { type: "Task", title: task.title,
        status: task.completed ? "resolved" : "normal", summary: task.summary || "",
        priority: task.user_priority || "" });
      node = result.graph.nodes[result.nodeId];
      node.id = task.node_id;
      node.user.order = Object.values(graph.nodes).reduce((last, sibling) =>
        !isNodeHidden(sibling) && !effectiveParentId(sibling)
          ? Math.max(last, effectiveOrder(sibling)) : last, -1) + 1;
      node.user.focusflowTimeline = true;
      node.user.executionRoute = "human";
      graph.nodes[task.node_id] = node;
      changed = true;
    }
    // A task the user typed in the overlay is their instruction: the AI review may
    // rank it low but never hide it (user rule 2026-11-18). Applied once per node,
    // so a later manual "暂时不做" (executionRoute defer) still wins.
    if (desktop && !node.user?.desktopKeepApplied) {
      node.user ||= {};
      if (!node.user.accepted && node.user.executionRoute !== "defer" && node.user.keep !== true) {
        node.user.keep = true;
        node.user.keepAt = Date.now();
      }
      node.user.desktopKeepApplied = true;
      changed = true;
    }
    // Repair old imports without resetting titles, layout or completion marks.
    if (desktop && (node.source?.createdBy !== "desktop" || node.source?.taskId !== task.id)) {
      node.source = { ...node.source, createdBy: "desktop", taskId: task.id };
      changed = true;
    }
    if (desktop && task.desktop_title_edited && node.user?.title !== task.title) {
      node.user ||= {};
      node.user.title = task.title;
      changed = true;
    }
  }
  return { graph, changed };
}

export function applyLocalTaskReopens(graph, tasks, stored = {}, now = Date.now()) {
  let changed = false;
  let autoCollapsed = stored.autoCollapsed || [], owners = stored.owners || {};
  const reopened = [];
  for (const task of tasks) {
    const intent = task?.graph_reopen_request, node = graph.nodes[task?.node_id];
    if (!task?.desktop_created || task.completed !== false || !node ||
        !node.id.startsWith("desktop:") || node.source?.taskId !== task.id ||
        typeof intent?.id !== "string" || !intent.id ||
        !Number.isFinite(intent.at) || intent.at <= 0 ||
        node.user?.focusflowReopenRequest?.id === intent.id || isNodeHidden(node)) continue;
    node.user ||= {};
    const previous = { accepted: Boolean(node.user.accepted), acceptedAt: node.user.acceptedAt || 0,
      status: node.user.status || "" };
    const newerAcceptance = node.user.accepted &&
      Math.max(node.user.acceptedAt || 0, node.user.manualCompletedAt || 0) >= intent.at;
    if (!newerAcceptance) {
      ({ autoCollapsed, owners } = updateAcceptance(graph, [{ nodeId: node.id, accepted: false }],
        { autoCollapsed, owners }, now));
      reopened.push(node.id);
    }
    node.user.focusflowReopenRequest = { ...intent, previous, superseded: Boolean(newerAcceptance) };
    changed = true;
  }
  return { changed, autoCollapsed, owners, reopened };
}
