import {
  effectiveMessageRefs, effectiveParentId, effectiveType, effectiveUserPriority,
  isNodeHidden, isNodeInActiveTaskScope, isNodeInWaitingScope, waitingTaskNodes, supersededAgentNodeIds,
} from "./graph-core.js";
import { reminderTime, waitingSortTime } from "./waiting-reminder-time.js";
import { openSourceConversationIds } from "./conversation-presence.js";
import { webSource } from "./web-source.js";

export function waitingPresentation(graph) {
  const nodes = Object.values(graph.nodes || {});
  const projects = new Map();
  for (const task of nodes) {
    if (effectiveType(task) !== "Task" || !isNodeInActiveTaskScope(graph, task)) continue;
    const waiting = isNodeInWaitingScope(graph, task);
    let parent = graph.nodes[effectiveParentId(task)];
    const seen = new Set([task.id]);
    while (parent && !seen.has(parent.id)) {
      seen.add(parent.id);
      if (effectiveType(parent) === "Project") {
        const value = projects.get(parent.id) || { count: 0, waiting: 0 };
        value.count++;
        if (waiting) value.waiting++;
        projects.set(parent.id, value);
      }
      parent = graph.nodes[effectiveParentId(parent)];
    }
  }
  const candidates = new Set(waitingTaskNodes(graph).map(node => node.id));
  for (const [id, value] of projects) {
    if (value.count === value.waiting && isNodeInActiveTaskScope(graph, graph.nodes[id])) candidates.add(id);
  }
  const roots = new Set(), scope = new Set();
  for (const node of nodes) {
    let current = node, owner = null;
    const seen = new Set();
    while (current && !seen.has(current.id)) {
      seen.add(current.id);
      if (candidates.has(current.id)) owner = current.id;
      current = graph.nodes[effectiveParentId(current)];
    }
    if (owner) { roots.add(owner); scope.add(node.id); }
  }
  return { roots, scope };
}

export function taskSourceIds(graph) {
  const ids = new Map();
  const add = (id, source) => {
    if (!id || !source || !graph.nodes[id]) return;
    if (!ids.has(id)) ids.set(id, new Set());
    ids.get(id).add(source);
  };
  for (const node of Object.values(graph.nodes || {})) {
    for (const ref of effectiveMessageRefs(node)) add(node.id, ref.conversationId);
    add(node.id, node.source?.conversationId);
    if (node.source?.createdBy === "inbox" || node.source?.inboxId) add(node.id, "ctg-inbox");
    if (node.source?.createdBy === "desktop") add(node.id, "desktop");
  }
  for (const [source, binding] of Object.entries(graph.bindings || {}))
    for (const id of [binding.taskId, binding.projectId, binding.branchId]) add(id, source);
  // Aggregate provenance upward, then inherit it for unreferenced child steps.
  for (const [id, sources] of [...ids].map(([id, sources]) => [id, [...sources]])) {
    let node = graph.nodes[id];
    const seen = new Set([id]);
    while ((node = graph.nodes[effectiveParentId(node)]) && !seen.has(node.id)) {
      seen.add(node.id);
      for (const source of sources) add(node.id, source);
    }
  }
  for (const node of Object.values(graph.nodes || {})) {
    if (ids.has(node.id)) continue;
    let parent = node;
    const seen = new Set([node.id]);
    while ((parent = graph.nodes[effectiveParentId(parent)]) && !seen.has(parent.id)) {
      seen.add(parent.id);
      if (ids.has(parent.id)) { ids.set(node.id, new Set(ids.get(parent.id))); break; }
    }
  }
  return ids;
}

// Waiting work waits on the outside world, not on a page or Agent, so a closed
// tab or a parked Agent never hides it; only acceptance or completion does.
export function inactiveAgentNodeIds(graph, sources = taskSourceIds(graph)) {
  const open = openSourceConversationIds(graph);
  const waiting = waitingPresentation(graph).scope;
  return new Set([...supersededAgentNodeIds(graph), ...[...sources].filter(([nodeId, ids]) => ids.size &&
    [...ids].every(id => {
    if (id === "ctg-inbox" || id === "desktop") return false;
    const session = graph.agentSessions?.[id];
    return id.startsWith("herdr:") ? Boolean(session &&
      (session.open === false || session.dormant || session.hasTask === false)) : !open.has(id);
  })).map(([id]) => id)].filter(id => !waiting.has(id)));
}

export function taskPresentation(graph) {
  const sources = new Map(), rows = new Map(), open = openSourceConversationIds(graph);
  const add = (id, source) => {
    if (!graph.nodes[id] || !open.has(source)) return;
    if (!sources.has(id)) sources.set(id, new Set());
    sources.get(id).add(source);
  };
  // Agent identity belongs to its bound root and nearest Project, not every
  // ancestor/descendant carrying historical transcript references.
  for (const id of open) {
    if (!id.startsWith("herdr:")) continue;
    const binding = graph.bindings?.[id] || {};
    const root = graph.nodes[binding.taskId || binding.branchId];
    if (!root) continue;
    add(root.id, id);
    let parent = graph.nodes[effectiveParentId(root)];
    const seen = new Set([root.id]);
    while (parent && !seen.has(parent.id)) {
      seen.add(parent.id);
      if (effectiveType(parent) === "Project") { add(parent.id, id); break; }
      parent = graph.nodes[effectiveParentId(parent)];
    }
  }
  for (const node of Object.values(graph.nodes || {})) {
    if (isNodeHidden(node)) continue;
    for (const id of new Set([...effectiveMessageRefs(node).map(ref => ref.conversationId), node.source?.conversationId])) {
      if (!id || id.startsWith("herdr:") || !open.has(id)) continue;
      let owner = node;
      const seen = new Set();
      while (owner && !seen.has(owner.id)) {
        seen.add(owner.id); add(owner.id, id);
        if (effectiveType(owner) === "Project") break;
        owner = graph.nodes[effectiveParentId(owner)];
      }
    }
  }
  for (const [id, binding] of Object.entries(graph.bindings || {}))
    if (!id.startsWith("herdr:")) for (const nodeId of [binding.taskId, binding.projectId, binding.branchId]) add(nodeId, id);
  const ranks = new Map((graph.priority?.orderedTaskIds || []).map((id, index) => [id, index + 1]));
  for (const node of Object.values(graph.nodes || {})) {
    const item = graph.priority?.items?.[node.id];
    const autoTier = item?.importanceTier || item?.aiImportanceTier || "";
    const tier = effectiveUserPriority(node) || (autoTier === "extreme" ? "" : autoTier);
    rows.set(node.id, {
      sources: [...new Set([...(sources.get(node.id) || [])].filter(id => !id.startsWith("herdr:")).map(id => webSource(id).label))],
      webSources: [...(sources.get(node.id) || [])].filter(id => !id.startsWith("herdr:")).map(id => ({
        id, ...webSource(id), tabId: Object.keys(graph.tabToConversation || {}).find(tab => graph.tabToConversation[tab] === id),
      })),
      provenance: node.source?.createdBy === "inbox" || node.source?.inboxId ||
        effectiveMessageRefs(node).some(ref => ref.conversationId === "ctg-inbox") ? "收件箱" :
        node.source?.createdBy === "desktop" ? "来源：悬浮窗" :
        node.source?.createdBy === "user" ? "手动创建" : "",
      agents: [...(sources.get(node.id) || [])].filter(id => id.startsWith("herdr:")).map(id => {
        const session = graph.agentSessions?.[id];
        const agent = String(session?.agent || "agent").replace(/^parked-/, "").toLowerCase();
        const label = String(session?.title || "").trim() || "未命名会话";
        return { id, agent, label, title: `${agent} · ${label}` };
      }),
      tier: ["extreme", "high", "medium", "low"].includes(tier) ? tier : "",
      rank: ranks.get(node.id) || null,
      layer: item?.priorityLayer || "",
      goalChannel: node.user?.goalChannel || item?.goalChannel || "",
      goalChannelManual: Boolean(node.user?.goalChannel),
      urgency: item?.urgencyTier === "high" ? "紧急" : item ? "非紧急" : "",
      reason: item?.reason || "",
      excluded: item?.decision === "exclude" || graph.priority?.excludedTaskIds?.includes(node.id),
      prioritySourceId: ["extreme", "high", "medium", "low"].includes(tier) ? node.id : "",
    });
  }
  const ownRated = new Set([...rows].filter(([, row]) => row.tier).map(([id]) => id));
  const waiting = waitingPresentation(graph).scope;
  const weight = { extreme: 4, high: 3, medium: 2, low: 1, "": 0 };
  // Folded projects summarize their visible work; detached waiting branches do not contribute.
  for (const node of Object.values(graph.nodes || {})) {
    const candidate = rows.get(node.id);
    if (effectiveType(node) !== "Task" || !candidate?.tier || candidate.excluded ||
        !isNodeInActiveTaskScope(graph, node)) continue;
    let parent = graph.nodes[effectiveParentId(node)];
    const seen = new Set([node.id]);
    while (parent && !seen.has(parent.id)) {
      seen.add(parent.id);
      const row = rows.get(parent.id);
      if (effectiveType(parent) === "Project" && !ownRated.has(parent.id) && !row.excluded &&
          waiting.has(parent.id) === waiting.has(node.id) &&
          (weight[candidate.tier] > weight[row.tier] ||
           (candidate.tier === row.tier && (candidate.rank ?? Infinity) < (row.rank ?? Infinity)))) {
        Object.assign(row, {
          tier: candidate.tier, rank: candidate.rank, layer: candidate.layer,
          goalChannel: row.goalChannel || candidate.goalChannel,
          urgency: candidate.urgency, reason: candidate.reason, prioritySourceId: node.id,
        });
      }
      parent = graph.nodes[effectiveParentId(parent)];
    }
  }
  return rows;
}

// Waiting work follows the same priority as the rest of the graph, except a
// reminder set past today: that wait is deliberately parked, so it sinks below
// and orders by its own date instead.
export function waitingAttentionOrder(nodes, presentation, now = Date.now()) {
  const endOfToday = new Date(now).setHours(23, 59, 59, 999);
  const weight = { extreme: 4, high: 3, medium: 2, low: 1 };
  const key = node => {
    const row = presentation?.get(node.id);
    const reminder = reminderTime(node.user?.waitingReminder);
    return {
      later: reminder !== null && reminder > endOfToday,
      weight: row?.excluded ? 0 : weight[row?.tier] || 0,
      rank: row?.rank ?? Number.POSITIVE_INFINITY,
      time: waitingSortTime(node, now),
    };
  };
  const keys = new Map(nodes.map(node => [node.id, key(node)]));
  return [...nodes].sort((a, b) => {
    const x = keys.get(a.id), y = keys.get(b.id);
    if (x.later !== y.later) return x.later ? 1 : -1;
    if (x.later && x.time !== y.time) return x.time - y.time;
    return y.weight - x.weight || x.rank - y.rank || x.time - y.time;
  });
}
