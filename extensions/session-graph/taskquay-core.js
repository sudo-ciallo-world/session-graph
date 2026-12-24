import { effectiveType, effectiveTitle, effectiveStatus, effectiveParentId, effectiveSummary, effectiveMessageRefs, isNodeHidden } from "./graph-core.js";
import { buildFocusFlowContext } from "./focusflow-handoff.js";
import { executionRoute, executionNeedsAttention, EXECUTION_PHASES } from "./task-routing-core.js";

export const TASKQUAY_KEY = "ctg:taskquay:v1";
export function sameTaskInput(left, right) {
  const stable = value => Array.isArray(value) ? value.map(stable)
    : value && typeof value === "object"
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])]))
      : value;
  return JSON.stringify(stable(left)) === JSON.stringify(stable(right));
}
export const TASKQUAY_PHASES = {
  planning: "正在生成 Plan", plan_ready: "Plan 待你批准", running: "AI 执行中 · 等待反馈",
  needs_human: "已暂停 · 需要你介入", blocked: "已停止 · 执行受阻", submitted: "已提交 · 待你验收", accepted: "已验收",
  manual_completed: "用户已手动完成",
};
export function taskquayStatus(cfg, now = Date.now()) {
  const age = now - Date.parse(cfg.lastCheckedAt);
  const fresh = Number.isFinite(age) && age >= 0 && age < 75000;
  if (cfg.transport !== "online" || !fresh)
    return { online: false, label: "连接断开 · 运行状态未知", short: "状态未知" };
  if (!cfg.connected || cfg.needsPairing)
    return { online: false, label: "服务在线 · 尚未配对，任务状态未知", short: "待连接" };
  const herdrAge = now - Date.parse(cfg.herdrLastCheckedAt);
  const herdrFresh = cfg.herdrTransport === "online" && Number.isFinite(herdrAge) && herdrAge >= 0 && herdrAge < 75000;
  const jobs = [...(cfg.jobs || []), ...(herdrFresh ? cfg.herdrSubmissions || [] : [])];
  const counts = [
    [["planning", "running"], "运行"],
    [["queued", "intent", "sending"], "排队"],
    [["paused"], "暂停"],
    [["blocked", "failed"], "受阻"],
    [["needs_human", "waiting_input"], "需要你"],
    [["needs_review", "unknown", "closed"], "待核对"],
    [["submitted", "completed"], "待验收"],
    [["plan_ready"], "待批准"],
  ].map(([phases, label]) => {
    const n = jobs.filter(j => phases.includes(j.phase)).length;
    return n ? `${label} ${n}` : "";
  }).filter(Boolean);
  if (!herdrFresh) counts.push("Herdr 状态未知");
  return { online: true, label: counts.join(" · ") || "空闲 · 没有运行中的 Graph 任务",
    short: counts.join(" · ") || "空闲", herdrOnline: herdrFresh };
}
export function mayPlan(graph, nodeId) {
  let node = graph?.nodes?.[nodeId];
  if (!node || !["Task", "Project"].includes(effectiveType(node))) return false;
  const seen = new Set();
  while (node && !seen.has(node.id)) {
    seen.add(node.id);
    if (isNodeHidden(node) || node.user?.accepted || executionRoute(node) === "defer" ||
        (node.user?.agentCloseRestoredAt && !(node.user.executionRouteAt > node.user.agentCloseRestoredAt)) ||
        (["Task", "Project"].includes(effectiveType(node)) && effectiveStatus(node) === "resolved") ||
        graph.priority?.excludedTaskIds?.includes(node.id) ||
        graph.priority?.items?.[node.id]?.decision === "exclude") return false;
    node = graph.nodes[effectiveParentId(node)];
  }
  return true;
}
export function selectedWorkId(state) {
  let node = state?.graph?.nodes?.[state.selectedNodeId || state.graph.view?.userFocusNodeId || state.graph.now?.activeTaskId];
  const seen = new Set();
  while (node && !seen.has(node.id)) {
    if (["Task", "Project"].includes(effectiveType(node))) return node.id;
    seen.add(node.id); node = state.graph.nodes[effectiveParentId(node)];
  }
  return null;
}
function projectContext(graph, nodeId) {
  const root = graph.nodes[nodeId], children = new Map();
  for (const node of Object.values(graph.nodes)) {
    if (isNodeHidden(node)) continue;
    const parent = effectiveParentId(node);
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(node);
  }
  const queue = [root], seen = new Set(), nodes = [];
  for (let i = 0; i < queue.length; i++) {
    const node = queue[i];
    if (seen.has(node.id)) continue;
    seen.add(node.id);
    if (effectiveType(root) === "Task" && node.id !== root.id && effectiveType(node) === "Task") continue;
    nodes.push({ id: node.id, type: effectiveType(node), title: effectiveTitle(node),
      summary: effectiveSummary(node), status: effectiveStatus(node), parent_id: effectiveParentId(node),
      accepted: Boolean(node.user?.accepted),
      excluded: Boolean(graph.priority?.excludedTaskIds?.includes(node.id) || graph.priority?.items?.[node.id]?.decision === "exclude"),
      message_refs: effectiveMessageRefs(node) });
    queue.push(...(children.get(node.id) || []));
  }
  return { source: "session_graph", version: 1, task_id: nodeId, scope: "project",
    title: effectiveTitle(root), summary: effectiveSummary(root), nodes,
    instructions: "以整个项目的大问题为交付单位。子任务及结论仅作为上下文，不逐个派发或逐个要求确认；不重新激活已排除或已完成的子项。只验收当前项目，不改写子节点的验收状态。" };
}
export async function fullTaskContext(graph, nodeId, loadEvidence, workspaceRoot, executionResults = []) {
  if (!mayPlan(graph, nodeId)) throw new Error("任务已排除、隐藏或验收；不会生成 Plan");
  const { captured_at, ...context } = effectiveType(graph.nodes[nodeId]) === "Project"
    ? projectContext(graph, nodeId) : buildFocusFlowContext(graph, nodeId);
  // The compact FocusFlow display has a 20-node/four-reference budget. Agent
  // handoff needs the complete selected scope, including the latest GPT steps.
  if (effectiveType(graph.nodes[nodeId]) === "Task") context.nodes = projectContext(graph, nodeId).nodes;
  context.execution_route = executionRoute(graph.nodes[nodeId]);
  context.execution_plan = graph.priority?.items?.[nodeId]?.executionPlan || null;
  context.clarifications = graph.nodes[nodeId]?.user?.taskClarifications || [];
  if (executionResults.length) context.previous_execution_results = executionResults;
  const sources = [], seen = new Set(), cache = new Map();
  for (const node of context.nodes || []) {
    for (const ref of node.message_refs || []) {
      const key = `${ref.conversationId}:${ref.messageId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (!cache.has(ref.conversationId)) cache.set(ref.conversationId, await loadEvidence(ref.conversationId));
      const message = cache.get(ref.conversationId)?.messages?.[ref.messageId]?.source;
      if (!message?.text) throw new Error("关联原文尚未保存完整。请先让 Graph 读取对应会话；未使用截断摘要代替原文");
      sources.push({ ...ref, role: message.role, text: message.text });
    }
  }
  const serialized = JSON.stringify({ graphContext: context, sources }, null, 2);
  if (serialized.length > 2_000_000) throw new Error("关联原文超过本轮 200 万字符入口上限，请选更具体的任务；原文未截断");
  return { nodeId, title: effectiveTitle(graph.nodes[nodeId]), context: serialized,
    sourcesComplete: true, excluded: false, valueReason: graph.priority?.items?.[nodeId]?.reason || "Graph 尚无评审结论",
    workspaceRoot };
}
export function graphJobProjection(job) {
  if (job.manualCompletedAt) return null;
  if (job.phase === "accepted") return { waiting: false, accepted: true, status: "resolved" };
  if (job.dispatched) return { waiting: ["needs_human", "blocked", "submitted"].includes(job.phase), status: "normal" };
  return null;
}

// Execution completion alone is not acceptance. Confirmed session closure is.
export function herdrJobProjection(job, previous, node, { confirmedControl = false } = {}) {
  if (!node || node.user?.deleted || node.user?.accepted || node.user?.status === "resolved" || job.manualCompletedAt) return null;
  // Recovery receipts are explicitly authorized MinimaList submissions made
  // while the old extension still held its default assist route.
  const recoveredAutoRoute = /^minimalist-auto-v1-[a-f0-9]{64}$/.test(job.id || "") &&
    node.id === job.nodeId && node.id.startsWith("inbox_task_minimalist-") &&
    node.user?.executionRoute === "assist" &&
    Date.parse(job.createdAt) > Number(node.user?.executionRouteAt || 0);
  if (node.user?.executionRoute && node.user.executionRoute !== "agent" && !recoveredAutoRoute) return null;
  if (!confirmedControl && Date.parse(job.createdAt) < Number(node.user?.executionRouteAt || 0) &&
      (!job.id || node.user?.executionReceiptId !== job.id)) return null;
  const revision = Number(job.lifecycleRevision || 0);
  const priorRevision = Number(previous?.lifecycleRevision || 0);
  if (priorRevision > revision) return null;
  const phase = Object.hasOwn(EXECUTION_PHASES, job.phase) ? job.phase : "unknown";
  // Native presence owns acceptance, after a live Herdr inventory check. A
  // delayed router receipt must neither accept nor resurrect the graph task.
  if (phase === "closed" && job.sessionClosed) return null;
  const patch = { waiting: executionNeedsAttention(phase), executionPhase: phase, status: "normal" };
  if (!node.user?.executionRoute || recoveredAutoRoute) {
    patch.executionRoute = "agent";
    if (job.id) patch.executionReceiptId = job.id;
  }
  return Object.entries(patch).some(([key, value]) =>
    (key === "waiting" ? Boolean(node.user?.[key]) : node.user?.[key]) !== value) ? patch : null;
}
