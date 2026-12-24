import { effectiveType, effectiveTitle, effectiveSummary, effectiveParentId, effectiveStatus,
  effectiveMessageRefs, isNodeHidden, isNodeInWaitingScope, waitingTaskNodes,
  inboxConversationNodeIds } from "./graph-core.js";
import { inboxNodeState } from "./inbox-task.js";
import { EXECUTION_PHASES } from "./task-routing-core.js";
import { replyCheckRows } from "./reply-checks.js";
import { manualWaiting, conversationTasks, conversationWaiting, conversationTaskIndex } from "./task-lifecycle.js";
import { openSourceConversationIds, agentResultCompleted } from "./conversation-presence.js";
import { pendingSourceFields } from "./pending-source.js";
import { aiExcludedTaskIds } from "./decision-queue.js";

export const CONSOLE_KEYS = ["ctg:graph:v2", "ctg:focusflow:v1", "ctg:taskquay:v1", "ctg:web-tasks:v1"];
const time = value => Number(value) || Date.parse(value) || 0;
const text = value => typeof value === "string" ? value : value ? JSON.stringify(value) : "";

export function nativeReviewRevision(graph, conversationId) {
  const source = graph.agentSessions?.[conversationId];
  const taskId = graph.bindings?.[conversationId]?.taskId;
  const node = graph.nodes?.[taskId];
  if (!source || !node) return "";
  const peers = Object.values(graph.agentSessions || {}).filter(s => s.id !== conversationId &&
    graph.bindings?.[s.id]?.taskId === taskId).map(s =>
    [s.id, s.sessionId, s.terminalId, s.lastUserId, s.lastAnswerId, s.state, s.open, s.dormant]);
  return JSON.stringify([taskId, source.sessionId, source.terminalId, source.lastUserId, source.lastAnswerId,
    effectiveTitle(node), effectiveSummary(node), node.auto?.summary || "",
    effectiveParentId(node), Boolean(node.user?.accepted), manualWaiting(graph, node), peers]);
}

// A projection, not a second scheduler: no focus, priority or timer mutations.
export function consoleSnapshot(graph, { focusflow = {}, taskquay = {}, web = {} } = {}, now = Date.now()) {
  const nodeTable = graph?.nodes || {};
  const nodes = Object.values(nodeTable).filter(n => !isNodeHidden(n));
  const ranks = new Map((graph.priority?.orderedTaskIds || []).map((id, i) => [id, i]));
  const tasks = focusflow.state?.tasks || [];
  const execution = focusflow.state?.execution || {};
  const waitingExecution = focusflow.state?.waiting_ai?.execution || {};
  // Newer FocusFlow sends checkpoints beside the task list; older ones inline them.
  const resumes = focusflow.state?.console_resume || {};
  const jobs = [...(taskquay.herdrSubmissions || []), ...(taskquay.jobs || []), ...Object.values(web)];
  // Per-node lookups below run for every Task/Project; group once, keeping source order.
  const group = (items, keyOf) => { const map = new Map(); for (const item of items) { const key = keyOf(item); const list = map.get(key); if (list) list.push(item); else map.set(key, [item]); } return map; };
  const jobsByNode = group(jobs, j => j.nodeId || j.input?.nodeId);
  const taskByNode = new Map(); for (const t of tasks) if (!taskByNode.has(t.node_id)) taskByNode.set(t.node_id, t);
  const sessionsByTask = group(Object.values(graph.agentSessions || {}).filter(s => s.open !== false), s => graph.bindings?.[s.id]?.taskId);
  const openIds = openSourceConversationIds(graph);
  const waitingIds = new Set(waitingTaskNodes(graph).map(node => node.id));
  // One conversation->Task index per snapshot instead of a full node scan per lookup.
  const taskIndex = conversationTaskIndex(graph);
  const openTasks = new Set([...openIds].flatMap(id => conversationTasks(graph, id, taskIndex).map(n => n.id)));
  // Inbox items (phone todo lists included) have no tab to keep open; an open
  // Inbox task is current work until it is accepted, deferred or excluded.
  const inboxIds = inboxConversationNodeIds(graph);
  for (const id of inboxIds) {
    if (effectiveType(nodeTable[id] || {}) === "Task" && inboxNodeState(graph, nodeTable[id]) === "active") openTasks.add(id);
  }
  for (const id of aiExcludedTaskIds(graph)) openTasks.delete(id);
  const boundTo = new Map();
  for (const [id, binding] of Object.entries(graph.bindings || {})) {
    if (binding?.taskId && !boundTo.has(binding.taskId)) boundTo.set(binding.taskId, id);
  }
  // Where the task came from: its Agent, the Inbox, or the web chat it was
  // captured from. Task metadata rarely records this itself.
  const originOf = (node, job) => {
    if (inboxIds.has(node.id)) return { sourceKind: "inbox" };
    const conversations = [...effectiveMessageRefs(node).map(ref => ref.conversationId), boundTo.get(node.id)];
    for (const conversationId of conversations) {
      if (!conversationId || conversationId.startsWith("herdr:")) continue;
      const fields = pendingSourceFields({ conversationId });
      if (fields.sourceKind !== "unknown") return fields;
    }
    return { ...node.source, ...job, source: node.source };
  };
  const children = new Map();
  for (const node of nodes) {
    const parent = effectiveParentId(node);
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(node);
  }
  const descendants = id => {
    const queue = [...(children.get(id) || [])], seen = new Set([id]), result = [];
    for (let i = 0; i < queue.length; i++) {
      const node = queue[i];
      if (seen.has(node.id)) continue;
      seen.add(node.id); result.push(node); queue.push(...(children.get(node.id) || []));
    }
    return result;
  };
  const projectOf = node => {
    const seen = new Set();
    while (node && !seen.has(node.id)) {
      seen.add(node.id);
      if (effectiveType(node) === "Project") return node;
      node = nodeTable[effectiveParentId(node)];
    }
    return null;
  };
  const context = (node, job = {}) => {
    const task = taskByNode.get(node?.id);
    const steps = (task?.plan?.materials || []).flatMap(g => g.actions || []);
    const done = steps.filter(s => s.completed);
    const saved = execution.task_id === task?.id ? execution : waitingExecution.task_id === task?.id ? waitingExecution :
      (task && Object.hasOwn(resumes, task.id) && resumes[task.id]) || task?.console_resume || {};
    const branch = node ? descendants(node.id) : [];
    const project = node && projectOf(node);
    const remaining = steps.filter(s => !s.completed);
    const current = remaining.find(s => s.id === saved.step_id) || remaining[0];
    const ref = effectiveMessageRefs(node || {})[0];
    return {
      goal: node ? effectiveTitle(node) : "",
      done: done.map(s => s.action).join("\n") ||
        branch.filter(n => n.user?.accepted || effectiveStatus(n) === "resolved").map(effectiveTitle).join("\n"),
      next: current?.action || branch.filter(n => effectiveType(n) === "NextAction" &&
        !n.user?.accepted && effectiveStatus(n) !== "resolved").map(effectiveTitle).join("\n"),
      projectNext: project ? (children.get(project.id) || []).filter(n => n.id !== node.id &&
        ["Task", "NextAction"].includes(effectiveType(n)) && !n.user?.accepted &&
        effectiveStatus(n) !== "resolved").map(effectiveTitle).join("\n") : "",
      latest: text(job.result || job.output) || done.at(-1)?.output ||
        branch.filter(n => effectiveType(n) === "Conclusion").map(effectiveSummary).filter(Boolean).at(-1) || "",
      resume: [saved.step_title || current?.action, saved.attempt_id && `attempt: ${saved.attempt_id}`,
        saved.step_id && `step: ${saved.step_id}`,
        saved.attempt_id && `已用 ${Math.floor(saved.active_seconds || 0)} 秒`,
        job.sessionId && `Agent session: ${job.sessionId}`,
        job.paneId && `pane: ${job.paneId}`,
        job.id && `执行回执: ${job.id}`,
        ref && `会话: ${ref.conversationId} / ${ref.messageId}`].filter(Boolean).join("\n"),
      summary: node ? effectiveSummary(node) : "",
      project: project ? effectiveTitle(project) : "",
      projectNodeId: project?.id || "",
    };
  };
  const rows = nodes.filter(n => ["Task", "Project"].includes(effectiveType(n))).map(node => {
    const job = [...(jobsByNode.get(node.id) || [])]
      .sort((a, b) => time(b.createdAt) - time(a.createdAt))[0] || {};
    const reviewed = Boolean(node.user?.accepted || node.user?.status === "resolved");
    const nativeSources = sessionsByTask.get(node.id) || [];
    // A merged task cannot be accepted while one of its sources is still busy.
    const native = nativeSources.find(s => !agentResultCompleted(s, now)) ||
      nativeSources.find(s => agentResultCompleted(s, now)) || nativeSources[0];
    if (!reviewed && native?.dormant && !waitingIds.has(node.id)) return null;
    const nativeUnconfirmed = native && (!native.observedAt || now - native.observedAt > 90000 ||
      native.sourceError);
    const nativePhase = native?.dormant ? "" : nativeUnconfirmed ? "unknown" :
      native?.state === "working" ? "running" : native?.state === "blocked" ? "waiting_input" :
      native && ["done","idle"].includes(native.state) && native.lastAnswerId ? "needs_review" : "";
    const savedPhase = node.user?.executionPhase || job.phase;
    let phase = native ? native.dormant ? "" :
      ["running", "waiting_input", "unknown"].includes(nativePhase) ? nativePhase :
      nativePhase === "needs_review" && !["completed", "closed", "accepted", "failed"].includes(savedPhase)
        ? nativePhase : savedPhase || nativePhase : savedPhase || "";
    // A suppressed native reply must not return as a second task notification.
    if (native && graph.replyChecks?.[native.id]?.dismissed &&
        ["done", "idle"].includes(native.state) && ["completed", "needs_review"].includes(phase)) phase = "";
    const task = taskByNode.get(node.id);
    const completed = native ? agentResultCompleted(native, now) &&
      ["completed", "needs_review", "accepted"].includes(phase) :
      ["completed", "accepted"].includes(phase);
    const state = reviewed ? "reviewed" : completed ? "pending" :
        waitingIds.has(node.id) || (task && waitingExecution.task_id === task.id) ? "waiting" : "active";
    if (state === "active" && isNodeInWaitingScope(graph, node) && !waitingIds.has(node.id)) return null;
    if (state === "active" && !phase && !openTasks.has(node.id) &&
        graph.view?.userFocusNodeId !== node.id && !(task && execution.task_id === task.id)) return null;
    return { id: `task:${node.id}`, kind: "task", nodeId: node.id, state,
      ...pendingSourceFields(native ? { sourceKind: "agent", agent: native.agent } : originOf(node, job)),
      manualWaiting: manualWaiting(graph, node),
      resumable: !reviewed && manualWaiting(graph, node),
      title: effectiveTitle(node), ...context(node, job), phase,
      status: reviewed ? (node.user?.completionReason === "gpt_tab_closed" ? "标签已关闭 · 已完成" : "已验收") :
        native?.dormant ? "Agent 已休眠" : nativeUnconfirmed ? "Agent 状态待核对" :
        phase === "accepted" ? "Agent 已关闭 · 待确认验收" :
        EXECUTION_PHASES[phase] || (state === "waiting" ? "等待中" : "进行中"),
      reviewable: state === "pending",
      receiptId: job.id || "", receiptRevision: job.lifecycleRevision || job.revision || 0,
      receiptResult: job.result || "", receiptSessionId: job.sessionId || "",
      nativeConversationId: native?.id || "",
      revision: JSON.stringify([node.id, phase, Boolean(node.user?.accepted), node.user?.status || "",
        Boolean(manualWaiting(graph, node)), node.user?.waitingAt || 0, job.id || "",
        job.lifecycleRevision || job.revision || 0, job.result || "", job.sessionId || "",
        native?.id || "", native?.state || "", native?.lastUserId || "", native?.lastAnswerId || "",
        native ? nativeReviewRevision(graph, native.id) : ""]),
      updatedAt: time(node.user?.completedAt || node.user?.acceptedAt || job.updatedAt || node.user?.updatedAt || node.auto?.updatedAt),
      rank: ranks.get(node.id) ?? 1000000 };
  }).filter(Boolean);
  // The waiting shelf counts explicit, visible marks, not every descendant or
  // sleeping Agent. Waiting and an unread result are independent user states.
  for (const row of [...rows]) {
    if (row.state !== "pending" || !waitingIds.has(row.nodeId)) continue;
    rows.push({ ...row, id: `waiting:${row.nodeId}`, state: "waiting",
      status: "等待中", reviewable: false });
  }
  // Include reviewed replies in the results section; only the current reply of
  // each conversation owns an acknowledgement, independent of task completion.
  const allReplies = { ...graph, replyChecks: Object.fromEntries(Object.entries(graph.replyChecks || {})
    .map(([id, row]) => [id, { ...row, dismissed: false }])) };
  for (const reply of replyCheckRows(allReplies, undefined, now)) {
    const original = graph.replyChecks[reply.conversationId];
    const reviewed = Boolean(original.dismissed);
    if (!reply.messageId || original.awaitingBaseline ||
        (!reviewed && !openIds.has(reply.conversationId))) continue;
    // Retain the Agent task's revision-checked acceptance/close action, but
    // count the same native result only once.
    const nativeResult = !reviewed && rows.find(row => row.kind === "task" && row.state === "pending" &&
      row.nativeConversationId === reply.conversationId);
    if (nativeResult) {
      nativeResult.latest ||= reply.preview || "";
      nativeResult.resume = [nativeResult.resume,
        `会话: ${reply.conversationId}\n回复: ${reply.messageId}`].filter(Boolean).join("\n");
      nativeResult.updatedAt = reply.completedAt;
      continue;
    }
    const handoff = context(nodeTable[reply.nodeId]);
    rows.push({ id: `reply:${reply.conversationId}`, kind: "reply", nodeId: reply.nodeId || "",
      ...pendingSourceFields(reply),
      title: reply.title, ...handoff, goal: reply.title,
      state: reviewed ? "reviewed" : "pending", status: reviewed ? "回复已处理" : "新答复 · 待处理",
      latest: reply.preview || "", conversationId: reply.conversationId,
      manualWaiting: conversationWaiting(graph, reply.conversationId, taskIndex),
      resumable: !reviewed && conversationWaiting(graph, reply.conversationId, taskIndex),
      messageId: reply.messageId, completedAt: reply.completedAt,
      resume: [handoff.resume, `会话: ${reply.conversationId}\n回复: ${reply.messageId}`].filter(Boolean).join("\n"),
      revision: JSON.stringify([reply.conversationId, reply.messageId, reply.completedAt]),
      updatedAt: reply.completedAt, reviewable: !reviewed, rank: reply.rank ?? 1000000 });
  }
  const pendingReplies = new Set(rows.filter(r => r.kind === "reply" && r.state === "pending").map(r => r.nodeId));
  for (let i = rows.length - 1; i >= 0; i--) {
    if (rows[i].kind === "task" && pendingReplies.has(rows[i].nodeId) &&
        rows[i].state === "active") rows.splice(i, 1);
  }
  rows.sort((a, b) => a.rank - b.rank || b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
  return { version: 1, rows, execution, updatedAt: focusflow.lastSync || 0 };
}

export function assertConsoleReview(snapshot, id, revision) {
  const row = snapshot.rows.find(r => r.id === id);
  if (!row || row.revision !== revision || !row.reviewable || row.state !== "pending")
    throw new Error("任务或回复已变化，请查看最新成果后验收");
  return row;
}
