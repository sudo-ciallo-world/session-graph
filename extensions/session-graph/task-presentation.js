import {
  effectiveMessageRefs, effectiveParentId, effectiveType, effectiveUserPriority,
  isNodeHidden, isNodeInActiveTaskScope, isNodeInWaitingScope, waitingTaskNodes, supersededAgentNodeIds,
} from "./graph-core.js";
import { reminderTime, waitingSortTime } from "./waiting-reminder-time.js";
import { openSourceConversationIds } from "./conversation-presence.js";
import { webSource } from "./web-source.js";
import { inheritTiers } from "./priority-inherit.js";

const STRUCTURAL = new Set(["Project", "Goal", "Task", "Branch"]);
// 每张项目/任务卡实际按哪一档看待：任务下面的跟任务，主题大类里的跟大类（规则和 sg-core 同一份）。
export function effectiveTiers(graph, waiting = waitingPresentation(graph).scope) {
  const rows = [], excluded = new Set(graph.priority?.excludedTaskIds || []);
  for (const node of Object.values(graph.nodes || {})) {
    const type = effectiveType(node);
    if (!STRUCTURAL.has(type)) continue;
    const item = graph.priority?.items?.[node.id];
    rows.push({ id: node.id, type, parent: effectiveParentId(node) || null, hand: effectiveUserPriority(node),
      ai: item?.importanceTier || item?.aiImportanceTier, channel: node.user?.goalChannel || item?.goalChannel,
      open: !isNodeHidden(node) && !node.user?.accepted && node.status !== "completed" && node.nodeStatus !== "resolved" &&
        item?.decision !== "exclude" && !excluded.has(node.id), waiting: waiting.has(node.id) });
  }
  return inheritTiers(rows);
}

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
    if (node.source?.createdBy === "user") add(node.id, "manual");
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

// 2026-12-29 大类整理定下的分类（规则和 sg-core task-tree.mjs 同一份）：他自己改过的优先，拿不准的单独一类。
export const LANES = [["push", "直接推进"], ["daily", "日常做"], ["optional", "可选"], ["ask", "拿不准，要你定"]];
const LANE_RANK = { daily: 1, optional: 2, ask: 3 };
export const laneOf = node => node?.user?.lane || node?.tidy?.lane || (node?.tidy?.ask ? "ask" : "");
export const isTidied = node => Boolean(laneOf(node) || node?.tidy?.order);
// 同一层整理过就按「分类 → 整理出来的先后」排；他在整理之后又拖过的，以他拖的为准。没整理过返回 null。
export function tidyOrder(nodes, orderOf, urgent = () => 0) {
  if (!nodes.some(isTidied)) return null;
  const manual = nodes.some(node => node.user?.manualOrder === true || (node.user?.orderAt ?? 0) > (node.tidy?.at ?? 0));
  const place = node => manual ? orderOf(node) : node.tidy?.order ?? Number.MAX_SAFE_INTEGER;
  return [...nodes].sort((a, b) => (LANE_RANK[laneOf(a)] ?? 0) - (LANE_RANK[laneOf(b)] ?? 0) ||
    urgent(b) - urgent(a) || place(a) - place(b) || orderOf(a) - orderOf(b) || (a.id < b.id ? -1 : 1));
}

// Waiting work waits on the outside world, not on a page or Agent, so a closed
// tab or a parked Agent never hides it; only acceptance or completion does.
export function inactiveAgentNodeIds(graph, sources = taskSourceIds(graph)) {
  const open = openSourceConversationIds(graph);
  const waiting = waitingPresentation(graph).scope;
  // 整理过的卡是他的待办，不再跟着来源会话一起消失；上面的几层也留着。
  const kept = new Set();
  for (const node of Object.values(graph.nodes || {})) {
    if (!isTidied(node)) continue;
    for (let at = node; at && !kept.has(at.id); at = graph.nodes[effectiveParentId(at)]) kept.add(at.id);
  }
  return new Set([...supersededAgentNodeIds(graph), ...[...sources].filter(([nodeId, ids]) => ids.size &&
    [...ids].every(id => {
    if (["ctg-inbox", "desktop", "manual"].includes(id)) return false;
    const session = graph.agentSessions?.[id];
    return id.startsWith("herdr:") ? Boolean(session &&
      (session.open === false || session.dormant || session.hasTask === false)) : !open.has(id);
  })).map(([id]) => id)].filter(id => !waiting.has(id) && !kept.has(id)));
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
  const waiting = waitingPresentation(graph).scope;
  const tiers = effectiveTiers(graph, waiting);
  const ranks = new Map((graph.priority?.orderedTaskIds || []).map((id, index) => [id, index + 1]));
  for (const node of Object.values(graph.nodes || {})) {
    const item = graph.priority?.items?.[node.id];
    const tier = tiers.get(node.id) || "";
    rows.set(node.id, {
      sources: [...new Set([...(sources.get(node.id) || [])].filter(id => !id.startsWith("herdr:")).map(id => webSource(id).label))],
      webSources: [...(sources.get(node.id) || [])].filter(id => !id.startsWith("herdr:")).map(id => ({
        id, ...webSource(id), tabId: Object.keys(graph.tabToConversation || {}).find(tab => graph.tabToConversation[tab] === id),
      })),
      provenance: node.source?.createdBy === "inbox" || node.source?.inboxId ||
        effectiveMessageRefs(node).some(ref => ref.conversationId === "ctg-inbox") ? "收件箱" :
        node.source?.createdBy === "desktop" ? "悬浮窗" :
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
      // 12-04: a Project card shows the highest tier among itself and its work; only a hand-set
      // priority on the Project itself is kept as is.
      if (effectiveType(parent) === "Project" && !effectiveUserPriority(parent) && !row.excluded &&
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
