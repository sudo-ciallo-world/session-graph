import { effectiveType, effectiveTitle, effectiveParentId, effectiveMessageRefs, effectiveStatus,
  effectiveUserPriority, isNodeHidden } from "./graph-core.js";
import { conversationWaiting, conversationTaskIndex } from "./task-lifecycle.js";
import { openSourceConversationIds, agentResultCompleted } from "./conversation-presence.js";
import { focusedConversationId } from "./tab-presence.js";
import { pendingSource, pendingSourceFields } from "./pending-source.js";
import { decoratePendingSource, sourceLogo } from "./pending-source-ui.js";
import { sessionFocusTarget } from "./agent-focus.js";
import { createAgentFocusButton } from "./agent-focus-ui.js";
import { conversationWebFocus } from "./web-focus.js";
import { createWebFocusButton } from "./web-focus-ui.js";
import { desktopTaskRows } from "./desktop-task-queue.js";

const REPLY_PRIORITY_LABELS = { extreme: "极高优先级", high: "高优先级", medium: "中优先级", low: "低优先级" };

export function sidebarReplyBadge(row) {
  if (row.status === "desktop_task") return "待验收";
  if (row.status === "web_seen") return "已查看";
  return row.agentState ? ({ blocked: "等你回答", done: "已完成", working: "执行中", idle: "空闲" }[row.agentState] || "") :
    REPLY_PRIORITY_LABELS[row.priorityTier] || "待评估";
}

export function sidebarQueueSections(rows) {
  return {
    attention: rows.filter(row => row.section !== "informational"),
    informational: rows.filter(row => row.section === "informational"),
  };
}

export function sidebarNext(rows) {
  return sidebarQueueSections(rows).attention[0] || null;
}

function priorityTier(graph, node) {
  const item = graph?.priority?.items?.[node?.id] || {};
  const value = node && (effectiveUserPriority(node) || item.importanceTier || item.aiImportanceTier);
  return Object.hasOwn(REPLY_PRIORITY_LABELS, value) ? value : "";
}

function replyCheckRecord(graph, evidence, message, now) {
  const conversationId = evidence.source.conversationId;
  const old = evidence.messages[message.id];
  const messageOrder = message.locator?.ordinal ?? old?.source?.locator?.ordinal ?? old?.auto?.order;
  return {
    ...pendingSourceFields(graph.agentSessions?.[conversationId]
      ? { sourceKind: "agent", agent: graph.agentSessions[conversationId].agent }
      : { ...evidence.source, conversationId }),
    conversationId, messageId: message.id, completedAt: now,
    ...(Number.isFinite(messageOrder) ? { messageOrder } : {}),
    conversationTitle: evidence.source.title || evidence.auto?.title || "",
    conversationUrl: evidence.source.url || "",
    preview: String(message.text).replace(/\s+/g, " ").trim().slice(0, 160),
    taskId: graph.bindings?.[conversationId]?.taskId || graph.bindings?.[conversationId]?.projectId ||
      graph.replyChecks?.[conversationId]?.taskId || null,
    dismissed: false, generating: false,
  };
}

// Keep the wake-up barrier even when the sleeping conversation has no reply yet.
// This hides reminders without accepting their tasks or writing review receipts.
export function suspendReplyChecks(graph, dormantIds) {
  let changed = 0;
  for (const conversationId of dormantIds) {
    const row = graph.replyChecks?.[conversationId];
    if (row?.dismissed && row.awaitingBaseline) continue;
    graph.replyChecks ||= {};
    graph.replyChecks[conversationId] = {
      ...row, conversationId, dismissed: true, awaitingBaseline: true,
    };
    changed++;
  }
  return changed;
}

// Recover the latest completed reply in an open conversation as well as live
// completions. An explicit acknowledgement survives unchanged page snapshots.
export function recordReplyChecks(graph, evidence, messages, isSnapshot, now = Date.now()) {
  const conversationId = evidence.source.conversationId;
  let changed = false;
  const latestCompleted = messages.findLast(message =>
    message.role === "assistant" && message.id && !message.streaming &&
    String(message.text || "").trim());
  if (graph.replyChecks?.[conversationId]?.awaitingBaseline) {
    // Metadata/empty boot snapshots must not consume the barrier. A streaming
    // first capture becomes evidence, so its later completion can alert.
    if (!messages.some(message => message.id &&
        (message.streaming || String(message.text || "").trim()))) return false;
    const baseline = latestCompleted || messages.findLast(message =>
      message.role === "assistant" && message.id && message.streaming);
    graph.replyChecks[conversationId] = baseline
      ? { ...replyCheckRecord(graph, evidence, baseline, now),
          dismissed: true, generating: Boolean(baseline.streaming) }
      : { ...graph.replyChecks[conversationId], awaitingBaseline: false };
    return true;
  }
  for (const message of messages) {
    if (message.role !== "assistant" || !message.id) continue;
    if (isSnapshot && message !== latestCompleted) continue;
    const old = evidence.messages[message.id];
    const current = graph.replyChecks?.[conversationId];
    // Keep the last completed reply visible until a newer reply completes,
    // including regeneration that reuses the same message id.
    if (message.streaming) continue;
    if (!String(message.text || "").trim()) continue;
    // A completed reply may predate extension injection or be missed while the
    // document is reloading. Restore only the latest, never every old reply.
    const completed = old?.auto?.streaming ||
      (isSnapshot && (!current || current.messageId !== message.id ||
        (old && old.source?.text !== String(message.text || "")))) ||
      (!isSnapshot && (!old || old.source?.text !== String(message.text || "")));
    if (!completed) continue;
    const messageOrder = message.locator?.ordinal ?? old?.source?.locator?.ordinal ?? old?.auto?.order;
    const currentMessage = evidence.messages[current?.messageId];
    const currentOrder = current?.messageOrder ?? currentMessage?.source?.locator?.ordinal ??
      currentMessage?.auto?.order;
    if (Number.isFinite(messageOrder) && Number.isFinite(currentOrder) &&
        messageOrder < currentOrder) continue;
    graph.replyChecks ||= {};
    graph.replyChecks[conversationId] = replyCheckRecord(graph, evidence, message, now);
    changed = true;
  }
  return changed;
}
// Completing a reminder does not accept or resolve its linked task.
export function dismissReplyCheck(graph, conversationId, completedBefore = Infinity, now = Date.now()) {
  const row = graph.replyChecks?.[conversationId];
  if (!row || row.dismissed || row.completedAt > completedBefore) return false;
  row.dismissed = true;
  row.reviewedAt = now;
  graph.consoleReviewReceipts ||= {};
  graph.consoleReviewReceipts[`reply:${conversationId}`] =
    JSON.stringify([conversationId, row.messageId, row.completedAt]);
  return true;
}
export function dismissVisitedWebReply(graph, tab, window, visitedAt) {
  const id = focusedConversationId(tab, window);
  if (!id || id.startsWith("herdr:") || graph.agentSessions?.[id]) return false;
  if (!dismissReplyCheck(graph, id, visitedAt, visitedAt)) return false;
  graph.replyChecks[id].visitedAt = visitedAt;
  return true;
}
export function openReplyConversationIds(graph) {
  return openSourceConversationIds(graph);
}
export function pruneClosedReplyChecks(graph, openIds) {
  let completed = 0, index = null;
  for (const id of Object.keys(graph.replyChecks || {})) {
    if (openIds.has(id) || graph.replyChecks[id]?.dismissed) continue;
    index ||= conversationTaskIndex(graph);
    if (!conversationWaiting(graph, id, index) && dismissReplyCheck(graph, id)) completed++;
  }
  return completed;
}

const AGENT_PENDING_STATE_ORDER = { blocked: 0, done: 1, working: 2, idle: 3 };

function agentPendingIdentity(session, fallbackId = "") {
  const agent = String(session.agent || "").trim().toLowerCase();
  if (session.sessionId) return `session\u001f${agent}\u001f${session.sessionId}`;
  if (session.paneId && session.terminalId)
    return `pane\u001f${agent}\u001f${session.paneId}\u001f${session.terminalId}`;
  return `row\u001f${session.id || fallbackId}`;
}

function preferAgentPendingRow(candidate, current) {
  const candidateState = AGENT_PENDING_STATE_ORDER[candidate.agentState] ?? Infinity;
  const currentState = AGENT_PENDING_STATE_ORDER[current.agentState] ?? Infinity;
  if (candidateState !== currentState) return candidateState < currentState ? candidate : current;
  const candidateRank = Number.isFinite(candidate.rank) ? candidate.rank : Infinity;
  const currentRank = Number.isFinite(current.rank) ? current.rank : Infinity;
  if (candidateRank !== currentRank) return candidateRank < currentRank ? candidate : current;
  if (candidate.completedAt !== current.completedAt)
    return candidate.completedAt > current.completedAt ? candidate : current;
  return candidate.conversationId.localeCompare(current.conversationId) < 0 ? candidate : current;
}

// seen: replies the user switched over to view (not accepted, not asleep) instead of new ones.
export function replyCheckRows(graph, openIds, now = Date.now(), { seen = false } = {}) {
  const active = Object.values(graph?.replyChecks || {}).filter(r =>
    (seen ? r.dismissed && r.visitedAt && !r.awaitingBaseline : !r.dismissed) && !r.generating && (!openIds || openIds.has(r.conversationId)) &&
    (!graph.agentSessions?.[r.conversationId] ||
      (agentResultCompleted(graph.agentSessions[r.conversationId], now) &&
        graph.agentSessions[r.conversationId].lastAnswerId === r.messageId)));
  if (!active.length) return [];
  const nodeTable = graph?.nodes || {};
  const ranks = new Map((graph?.priority?.orderedTaskIds || []).map((id, i) => [id, i]));
  const workAncestor = node => {
    const seen = new Set();
    while (node && !seen.has(node.id)) {
      if (["Task", "Project"].includes(effectiveType(node))) return node;
      seen.add(node.id); node = nodeTable[effectiveParentId(node)];
    }
    return null;
  };
  const wanted = new Set(active.map(row => `${row.conversationId}\u001f${row.messageId}`));
  const wantedConversations = new Set(active.map(row => row.conversationId));
  const linkedByReply = new Map();
  // Same result as scanning effectiveMessageRefs(node), without allocating a
  // deduplicated ref list for every node: only refs of wanted conversations
  // build a key, and a node is linked once per key.
  const link = (node, conversationId, messageId) => {
    if (!conversationId || !messageId || !wantedConversations.has(conversationId)) return;
    const key = `${conversationId}\u001f${messageId}`;
    if (!wanted.has(key)) return;
    const list = linkedByReply.get(key);
    if (!list) linkedByReply.set(key, [node]);
    else if (list.at(-1) !== node) list.push(node);
  };
  for (const node of Object.values(nodeTable)) {
    if (isNodeHidden(node)) continue;
    for (const ref of node?.auto?.messageRefs || []) link(node, ref?.conversationId, ref?.messageId);
    for (const ref of node?.user?.messageRefs || []) link(node, ref?.conversationId, ref?.messageId);
    if (node?.source?.createdBy === "inbox" && node.source.inboxId) link(node, "ctg-inbox", node.source.inboxId);
  }
  const rows = active.map(row => {
    const linked = linkedByReply.get(`${row.conversationId}\u001f${row.messageId}`) || [];
    const candidates = linked.map(workAncestor).filter(Boolean);
    const binding = graph?.bindings?.[row.conversationId] || {};
    const currentIds = [binding.taskId, binding.projectId, row.taskId].filter(Boolean);
    const node = currentIds.map(id => candidates.find(n => n.id === id)).find(Boolean) ||
      currentIds.map(id => nodeTable[id]).find(Boolean) ||
      candidates.filter(n => effectiveType(n) === "Task").sort((a,b)=>(ranks.get(a.id)??Infinity)-(ranks.get(b.id)??Infinity))[0] ||
      candidates[0] || nodeTable[row.taskId] ||
      nodeTable[binding.taskId] || nodeTable[binding.projectId];
    const source = pendingSourceFields(graph.agentSessions?.[row.conversationId]
      ? { sourceKind: "agent", agent: graph.agentSessions[row.conversationId].agent } : row);
    return { ...row, ...source, nodeId: node?.id, title: node ? effectiveTitle(node) :
      row.conversationTitle || `${pendingSource(source).label}已回复（待归属任务）`,
      rank: ranks.get(node?.id) ?? Infinity,
      priorityTier: priorityTier(graph, node),
    };
  }).sort((a, b) => a.rank - b.rank || b.completedAt - a.completedAt);
  return rows.map((row, index) => ({ ...row, queueRank: index + 1 }));
}
export function highestPriorityNodeId(graph, visibleIds) {
  return (graph?.priority?.orderedTaskIds || []).find(id => {
    const n = graph?.nodes?.[id];
    return n && (!visibleIds || visibleIds.has(id)) && !isNodeHidden(n) &&
      !n.user?.accepted && effectiveStatus(n) !== "resolved" &&
      !graph.priority.excludedTaskIds?.includes(id) && graph.priority.items?.[id]?.decision !== "exclude";
  }) || null;
}

// Presence is independent of task binding and review/acceptance. Herdr owns
// done -> idle; this projection never acknowledges a task or an Agent result.
export function sidebarReplyRows(graph, openIds, now = Date.now(), sources = {}) {
  const rows = replyCheckRows(graph, openIds, now).filter(row => !graph.agentSessions?.[row.conversationId])
    .map(row => ({ ...row, section: "attention", status: "web_reply",
      webFocus: conversationWebFocus(graph, row.conversationId, sources) }));
  // A reply already looked at stays listed for reference while its page is awake.
  for (const row of replyCheckRows(graph, openIds, now, { seen: true })) {
    if (graph.agentSessions?.[row.conversationId]) continue;
    rows.push({ ...row, section: "informational", status: "web_seen", priorityTier: "",
      webFocus: conversationWebFocus(graph, row.conversationId, sources) });
  }
  const ranks = new Map((graph.priority?.orderedTaskIds || []).map((id, i) => [id, i]));
  const online = session => !(session.open === false || session.sessionClosed || session.dormant ||
    session.tokens?.session_parked === "true" ||
    /^(?:parked(?:-|$)|maki$|shell$|terminal$)/i.test(session.agent || "") ||
    !session.observedAt || now - session.observedAt > 90000);
  // A delegated child reports back to its parent agent, so only the parent reminds while it is online.
  const parents = new Set(Object.values(graph.agentSessions || {}).filter(online).map(session => session.sessionId));
  const agentRows = new Map();
  for (const [sessionKey, session] of Object.entries(graph.agentSessions || {})) {
    if (!online(session) || (session.parentSessionId && parents.has(session.parentSessionId)) ||
        !["working", "blocked", "done", "idle"].includes(session.state)) continue;
    const conversationId = session.id || sessionKey;
    const bound = graph.nodes?.[graph.bindings?.[conversationId]?.taskId];
    const node = bound && !isNodeHidden(bound) ? bound : null;
    const informational = ["working", "idle"].includes(session.state);
    const row = { conversationId,
      messageId: (session.state === "done" ? session.lastAnswerId : session.lastUserId) || "",
      completedAt: Number(session.sidebarStateAt || graph.replyChecks?.[conversationId]?.completedAt || session.observedAt),
      ...pendingSourceFields({ sourceKind: "agent", agent: session.agent }),
      nodeId: node?.id, title: node ? effectiveTitle(node) : session.title || `${pendingSource({ sourceKind: "agent", agent: session.agent }).label}会话`,
      preview: "", section: informational ? "informational" : "attention",
      status: session.state, agentState: session.state, rank: ranks.get(node?.id) ?? Infinity,
      priorityTier: priorityTier(graph, node),
      agentFocus: sessionFocusTarget(session) };
    const key = agentPendingIdentity(session, sessionKey);
    const current = agentRows.get(key);
    agentRows.set(key, current ? preferAgentPendingRow(row, current) : row);
  }
  rows.push(...agentRows.values());
  rows.push(...desktopTaskRows(graph));
  const order = { blocked: 0, done: 1, web_reply: 2, desktop_task: 2, working: 3, idle: 4, web_seen: 5 };
  rows.sort((a,b) => Number(a.section === "informational") - Number(b.section === "informational") ||
    a.rank - b.rank || order[a.status] - order[b.status] || b.completedAt - a.completedAt ||
    a.conversationId.localeCompare(b.conversationId));
  const counts = { attention: 0, informational: 0 };
  return rows.map(row => ({ ...row, queueRank: ++counts[row.section] }));
}

export function installReplyChecks(getState, request, toast, visible = () => !document.hidden) {
  // Keep the full reply identity hidden across stale refreshes, even after ACK.
  const hidden = new Set();
  let infoOpen = false;
  let lastRendered = "";
  const identity = row => JSON.stringify([row.conversationId, row.messageId, row.completedAt]);
  const section = document.createElement("section");
  section.id = "reply-check-list"; section.className = "waiting-list"; section.hidden = true;
  section.setAttribute("aria-label", "新回复，待检查验收"); section.setAttribute("aria-live", "polite");
  document.querySelector("#waiting-list").before(section);
  const make = (tag, text, cls) => {
    const n = document.createElement(tag); n.textContent = text; if (cls) n.className = cls; return n;
  };
  async function complete(row) {
    const key = identity(row);
    if (hidden.has(key)) return;
    hidden.add(key); render();
    try { await request("SG_ACK_REPLY", { conversationId: row.conversationId, messageId: row.messageId, completedAt: row.completedAt }); }
    catch(e) { hidden.delete(key); render(); toast(`完成标记未保存，提醒已恢复：${e.message}`, true); }
  }
  function render() {
    if (!visible()) return;
    const graph = getState().graph;
    if (!graph) return;
    const rows = sidebarReplyRows(graph, openReplyConversationIds(graph), Date.now(), getState().conversations)
      .filter(row => !hidden.has(identity(row)));
    const nextRendered = JSON.stringify(rows.map(row => [
      identity(row), row.nodeId, row.title, row.preview, row.rank, row.queueRank, row.priorityTier, row.agentState,
      row.sourceKind, row.agentKind, row.agentFocus, row.webFocus, row.section,
    ]));
    if (nextRendered === lastRendered) return;
    lastRendered = nextRendered;
    section.hidden = false;
    section.replaceChildren();
    const groups = sidebarQueueSections(rows), next = sidebarNext(rows);
    const header = make("header", "", "waiting-list-head");
    const nextButton = make("button", "处理下一个", "waiting-item-cancel");
    nextButton.type = "button"; nextButton.dataset.action = "pending-next";
    nextButton.disabled = !next || !(next.agentFocus || next.webFocus)?.enabled;
    nextButton.title = next ? `下一个：${next.title}` : "没有要处理的";
    if (!next) nextButton.textContent = "没有要处理的";
    header.append(make("span", "待处理", "waiting-list-title"),
      make("span", String(groups.attention.length), "waiting-list-count"), nextButton);
    const attentionTitle = make("h3", "要我处理", "reply-section-title");
    const list = make("div", "", "waiting-list-items");
    const details = document.createElement("details");
    details.className = "reply-informational"; details.open = infoOpen;
    details.ontoggle = () => { infoOpen = details.open; };
    details.append(make("summary", `仅供了解 · ${groups.informational.length}`, "reply-section-title"));
    const infoList = make("div", "", "waiting-list-items");
    details.append(infoList);
    for (const row of rows) {
      const item = make("article", "", "waiting-item"); item.dataset.conversationId = row.conversationId;
      const source = decoratePendingSource(item, row);
      item.dataset.messageId = row.messageId;
      if (row.agentState) item.dataset.agentState = row.agentState;
      item.dataset.section = row.section;
      const open = make("button", "", "waiting-item-title reply-item-title");
      const titleLine = make("span", "", "reply-title-line");
      titleLine.append(make("span", `#${row.queueRank}`, "reply-sequence"));
      const logo = sourceLogo(source);
      if (logo) titleLine.append(logo);
      titleLine.append(make("span", row.title, "reply-conversation-title"));
      if (row.agentState) {
        titleLine.append(make("span", sidebarReplyBadge(row),
          `reply-agent-state ${row.agentState}`));
      }
      if (row.priorityTier) {
        titleLine.append(make(
          "span",
          REPLY_PRIORITY_LABELS[row.priorityTier],
          `reply-priority ${row.priorityTier}`
        ));
      } else if (!row.agentState) {
        titleLine.append(make("span", sidebarReplyBadge(row), "reply-priority unreviewed"));
      }
      open.append(titleLine, make("span", source.label, "pending-source-label"));
      if (row.preview) open.append(make("span", row.preview, "reply-preview"));
      open.type = "button"; open.title = row.sourceKind === "desktop" ? "查看悬浮窗任务" :
        row.agentState ? `查看 ${source.label}会话` : `查看最新 ${source.label}回复`;
      open.onclick = async () => {
        open.disabled = true;
        try {
          if (row.sourceKind === "desktop") {
            await request("SG_SET_FOCUS", { nodeId: row.nodeId });
            return;
          }
          const result = await request("SG_OPEN_EVIDENCE", { conversationId: row.conversationId, messageId: row.messageId });
          if (!result.found) toast("已打开会话，但未定位到具体回复", true);
        } catch (error) { toast(`查看回复失败：${error.message}`, true); }
        finally { open.disabled = false; }
      };
      const done = make("button", "验收", "waiting-item-cancel"); done.type = "button";
      done.title = row.sourceKind === "desktop" ? "人工验收此悬浮窗任务" : "验收整个任务（与 Graph 里验收相同）";
      done.onclick = () => complete(row);
      item.append(open);
      const focus = createAgentFocusButton(row.agentFocus, request, toast, "waiting-item-cancel");
      if (focus) item.append(focus);
      const webFocus = createWebFocusButton(row.webFocus, request, toast, "waiting-item-cancel");
      if (webFocus) item.append(webFocus);
      // Every row bound to a task can be accepted, including 仅供了解 and Agent rows.
      if (!row.agentState || row.nodeId) item.append(done);
      (row.section === "informational" ? infoList : list).append(item);
    }
    nextButton.onclick = () => {
      const first = [...list.children].find(item => item.dataset.conversationId === next?.conversationId);
      first?.querySelector('[data-action="agent-focus"], [data-action="web-focus"]')?.click();
    };
    section.append(header, attentionTitle, list);
    if (!groups.attention.length) list.append(make("p", "没有要处理的", "reply-preview"));
    if (groups.informational.length) section.append(details);
  }
  let timer = null;
  function refreshVisibility() {
    clearInterval(timer);
    timer = null;
    if (!visible()) return;
    render();
    timer = setInterval(render, 4000);
    timer.unref?.();
  }
  render.refreshVisibility = refreshVisibility;
  render.dispose = () => {
    clearInterval(timer);
    document.removeEventListener("visibilitychange", refreshVisibility);
  };
  document.addEventListener("visibilitychange", refreshVisibility);
  window.addEventListener("pagehide", render.dispose, { once: true });
  refreshVisibility();
  return render;
}
