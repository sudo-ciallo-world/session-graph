import { effectiveParentId, effectiveType, isNodeHidden } from "./graph-core.js";

export function acceptanceChanges(graph, nodeIds, accepted, restoreAncestors = false) {
  const ids = new Set(nodeIds);
  if (!accepted && restoreAncestors) {
    for (const id of nodeIds) {
      let node = graph.nodes[id];
      const seen = new Set();
      while (node && !seen.has(node.id)) {
        seen.add(node.id);
        // An ancestor closed by FocusFlow is resolved without being accepted.
        if (node.user?.accepted || node.user?.status === "resolved") ids.add(node.id);
        node = graph.nodes[effectiveParentId(node)];
      }
    }
  }
  return [...ids].map(nodeId => ({ nodeId, accepted }));
}

// One pass through the affected subtree. Never collapse unrelated siblings.
export function updateAcceptance(graph, changes, stored = {}, now = Date.now()) {
  const collapsed = new Set(stored.autoCollapsed || []);
  const owners = { ...(stored.owners || {}) };
  const children = new Map();
  for (const node of Object.values(graph.nodes)) {
    const parent = effectiveParentId(node);
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(node.id);
  }
  // Validate the whole batch before mutating anything.
  for (const change of changes) {
    if (typeof change.accepted !== "boolean" || !graph.nodes[change.nodeId] ||
        isNodeHidden(graph.nodes[change.nodeId])) throw new Error("验收节点不存在或已删除");
  }
  const undo = [];
  for (const { nodeId, accepted } of changes) {
    const node = graph.nodes[nodeId];
    node.user ||= {};
    undo.push({ nodeId, accepted: node.user.accepted === true });
    node.user.accepted = accepted;
    node.user.updatedAt = now;
    if (accepted) {
      node.user.acceptedAt = now;
      node.user.manualCompletedAt = now;
      delete node.user.agentClosePrevious;
      delete node.user.agentCloseEvidence;
      if (node.user.completionReason === "agent_session_closed") delete node.user.completionReason;
      // Only a Task-level close folds its branch; a card accepted below a Task
      // stays open and is drawn faded.
      const fold = ["Task", "Project"].includes(effectiveType(node)) || !effectiveParentId(node);
      const stack = [nodeId], seen = new Set();
      while (stack.length) {
        const id = stack.pop();
        if (seen.has(id)) continue;
        seen.add(id);
        if (fold) collapsed.add(id);
        // Preserve independently accepted descendants' ownership.
        if (!owners[id] || !graph.nodes[owners[id]]?.user?.accepted) owners[id] = nodeId;
        stack.push(...(children.get(id) || []));
      }
      owners[nodeId] = nodeId;
    } else {
      delete node.user.manualCompletedAt;
      if (node.user.status === "resolved") node.user.status = "normal";
      if (node.user.completionReason === "agent_session_closed") {
        node.user.status = node.user.agentClosePrevious?.status || "normal";
        node.user.waiting = Boolean(node.user.agentClosePrevious?.waiting);
        node.user.agentCloseRestoredAt = now;
        delete node.user.completedAt;
        delete node.user.completionReason;
        delete node.user.agentClosePrevious;
        delete node.user.agentCloseEvidence;
      }
      // Also cleans up this node's legacy sibling-collapse ownership.
      for (const [id, owner] of Object.entries(owners)) {
        if (owner === nodeId) { collapsed.delete(id); delete owners[id]; }
      }
      collapsed.delete(nodeId);
      delete owners[nodeId];
    }
  }
  return { autoCollapsed: [...collapsed], owners, undo };
}

export function revealPath(graph, nodeId, manualCollapsed, autoCollapsed) {
  const manual = new Set(manualCollapsed), auto = new Set(autoCollapsed);
  let node = graph.nodes[nodeId];
  const seen = new Set();
  while (node && !seen.has(node.id)) {
    seen.add(node.id);
    manual.delete(node.id); auto.delete(node.id);
    node = graph.nodes[effectiveParentId(node)];
  }
  graph.view ||= {};
  graph.view.userFocusNodeId = nodeId;
  return { collapsed: [...manual], autoCollapsed: [...auto] };
}
