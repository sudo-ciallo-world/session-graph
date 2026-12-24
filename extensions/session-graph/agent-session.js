import { sessionFocusTarget } from "./agent-focus.js";
import { createAgentFocusButton } from "./agent-focus-ui.js";
import { coreClient, subscribeCore } from "./core-client.js";
const core = coreClient();

const params = new URLSearchParams(location.search);
let selected = params.get("conversation") || "", wanted = params.get("message") || "";
let snapshot = {}, input = {}, busy = false, loadVersion = 0, sending = false;
const messageElements = new Map();
const $ = id => document.getElementById(id);
const drafts = new Map(), draftWrites = new Map();
const draftKey = id => `ctg:agent-draft:${id}`;
const attemptKey = id => `ctg:agent-send:${id}`;
const attempts = new Map();
const make = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
};
async function request(type, payload) {
  if (type === "SG_AGENT_STATE") return core.request(`/agent-ui?id=${encodeURIComponent(payload?.conversationId || "")}`);
  const response = await chrome.runtime.sendMessage({ type, payload });
  if (!response?.ok) throw Error(response?.error || "SessionGraph 未响应");
  return response;
}
function notice(text = "") { $("notice").textContent = text; $("notice").hidden = !text; }
const stateLabel = session => session.open === false ? "会话已关闭" : session.dormant ? "已休眠" :
  session.observedAt && Date.now() - session.observedAt > 90000 ? "状态未确认" :
  ({ working: "正在执行", blocked: "等你回答", done: "本轮已结束", idle: "本轮已结束" }[session.state] || "状态待核对");
async function saveDraft(id, value) {
  drafts.set(id, value);
  const before = draftWrites.get(id) || Promise.resolve();
  const next = before.catch(() => {}).then(() => chrome.storage.local.set({ [draftKey(id)]: value }));
  draftWrites.set(id, next);
  try { await next; } catch (error) { notice("草稿保存失败：" + error.message); }
}
function renderSessions() {
  const query = $("search").value.trim().toLowerCase();
  const sessions = (snapshot.sessions || []).filter(s => `${s.title} ${s.agent}`.toLowerCase().includes(query));
  $("sessions").replaceChildren();
  for (const session of sessions) {
    const row = make("button", "", "session-row");
    row.type = "button"; row.dataset.conversation = session.id;
    row.setAttribute("aria-current", String(session.id === selected));
    row.append(make("strong", session.title || session.agent), make("small", `${session.agent} · ${stateLabel(session)}`));
    row.onclick = () => void select(session.id);
    $("sessions").append(row);
  }
  $("empty-sessions").hidden = sessions.length !== 0;
}
function render() {
  renderSessions();
  const session = snapshot.session;
  $("title").textContent = session?.title || "选择会话";
  document.title = `${session?.title || "Herdr 会话"} · SessionGraph`;
  $("status").textContent = session ? `${session.agent} · ${stateLabel(session)} · ${session.paneId}` : "";
  document.querySelector('[data-action="agent-focus"]')?.remove();
  if (session) {
    const jump = createAgentFocusButton(sessionFocusTarget(session), request, notice);
    $("status").after(jump);
  }
  if (session && snapshot.content) {
    const content = snapshot.content;
    $("status").textContent += content.error ? ` · 正文整理失败：${content.error}` :
      !content.messages ? " · 尚无可读取正文" :
      content.complete ? ` · 正文已整理 ${content.processed} 条` :
      ` · 正文整理 ${content.processed}/${content.messages}`;
  }
  $("waiting").textContent = snapshot.waiting ? "取消等待" : "设为等待中";
  $("waiting").disabled = busy || !snapshot.taskId;
  $("waiting").setAttribute("aria-pressed", String(Boolean(snapshot.waiting)));
  $("ack").disabled = busy || !snapshot.reply?.messageId || snapshot.reply.dismissed;
  $("accept").textContent = snapshot.task?.user?.accepted ? "撤销验收" : snapshot.review?.reviewable ? "验收" : "验收并关闭会话";
  $("accept").disabled = busy || !snapshot.taskId ||
    (!snapshot.task?.user?.accepted && !snapshot.review?.reviewable && !snapshot.nativeAcceptance?.reviewable);
  const messages = Object.values(snapshot.evidence?.messages || {}).sort((a,b) =>
    (a.source?.locator?.ordinal ?? a.auto?.order ?? 0) - (b.source?.locator?.ordinal ?? b.auto?.order ?? 0));
  const messageList = $("messages"), ids = new Set(messages.map(message => message.id));
  for (const [id, entry] of messageElements) if (!ids.has(id)) { entry.article.remove(); messageElements.delete(id); }
  let nextArticle = messageList.firstElementChild;
  for (const message of messages) {
    let entry = messageElements.get(message.id);
    if (entry?.message !== message || entry?.agent !== session?.agent) {
      const article = make("article", "", "message"); article.dataset.role = message.source.role;
      article.id = "message-" + message.id; article.dataset.message = message.id;
      const header = make("header");
      header.append(make("span", message.source.role === "user" ? "你" : session?.agent || "Agent"));
      if (message.auto?.streaming) header.append(make("span", "本轮尚未结束"));
      else if (message.source.capturedAt) header.append(make("time", new Date(message.source.capturedAt).toLocaleString()));
      article.append(header, make("pre", message.source.text));
      if (entry?.article === nextArticle) nextArticle = nextArticle.nextElementSibling;
      entry?.article.remove();
      entry = { message, article, agent: session?.agent };
      messageElements.set(message.id, entry);
    }
    if (entry.article !== nextArticle) messageList.insertBefore(entry.article, nextArticle);
    nextArticle = entry.article.nextElementSibling;
  }
  $("empty-messages").hidden = messages.length !== 0;
  $("empty-messages").textContent = session?.sourceError || "此会话尚无消息";
  const allowed = session?.open !== false && !session?.dormant && ["empty", "question"].includes(input.state);
  $("reply").disabled = !session || session.open === false || session.dormant || sending;
  $("send").disabled = busy || sending || attempts.has(selected) || !allowed || !$("reply").value.trim();
  $("resolve-send").hidden = !attempts.has(selected) || sending;
  $("send").textContent = sending ? "正在提交" : input.state === "question" ? "提交回答" : "发送回复";
  $("input-status").textContent = sending ? "等待原会话确认" : input.reason ||
    (input.state === "question" ? "等你回答" : input.state === "empty" ? "草稿自动保存" : "正在核对输入状态");
  $("questions").replaceChildren();
  for (const question of snapshot.evidence?.auto?.agentQuestions || []) {
    const section = make("section", "", "question");
    section.append(make("p", question.question || question.title));
    const options = make("div", "", "question-options");
    for (const option of question.options || []) {
      const label = typeof option === "string" ? option : option.label;
      const button = make("button", label); button.type = "button";
      button.title = option.description || label;
      button.onclick = () => {
        $("reply").value = label; void saveDraft(selected, label); render();
      };
      options.append(button);
    }
    section.append(options); $("questions").append(section);
  }
  if (wanted) {
    const target = [...$("messages").children].find(m => m.dataset.message === wanted);
    if (target) { target.scrollIntoView({ block: "center" }); wanted = ""; }
  }
  if (session?.sourceError) notice(session.sourceError);
}
async function refreshInput(id, version) {
  try {
    const current = await request("SG_AGENT_INPUT", { conversationId: id });
    if (version === loadVersion && id === selected) input = current;
  } catch (error) {
    if (version === loadVersion && id === selected) input = { state: "unknown", reason: error.message };
  }
  if (version === loadVersion && id === selected) render();
}

async function load() {
  const version = ++loadVersion, id = selected;
  try {
    const result = await request("SG_AGENT_STATE", { conversationId: id });
    if (version !== loadVersion || id !== selected) return;
    if (snapshot.session?.id !== id || (result.seq ?? -1) >= (snapshot.seq ?? -1)) snapshot = result;
    render();
    if (!id && result.sessions?.length) { await select(result.sessions.find(s => s.open !== false)?.id || result.sessions[0].id); return; }
    if (id && result.session && result.session.open !== false && !result.session.dormant) await refreshInput(id, version);
  } catch (error) { if (version === loadVersion) { input = {}; notice(error.message); render(); } }
}
async function select(id) {
  if (sending) return;
  selected = id; wanted = ""; input = {}; notice();
  history.replaceState(null, "", "?conversation=" + encodeURIComponent(id));
  if (!drafts.has(id)) drafts.set(id, (await chrome.storage.local.get(draftKey(id)))[draftKey(id)] || "");
  const storedAttempt = (await chrome.storage.local.get(attemptKey(id)))[attemptKey(id)];
  if (storedAttempt) attempts.set(id, storedAttempt);
  $("reply").value = drafts.get(id);
  await load();
}
async function perform(action) {
  if (busy) return;
  busy = true; notice(); render();
  try { await action(); await load(); } catch (error) { notice(error.message); }
  finally { busy = false; render(); }
}
$("search").oninput = renderSessions;
$("reply").oninput = () => { void saveDraft(selected, $("reply").value); render(); };
$("refresh").onclick = () => perform(load);
$("waiting").onclick = () => perform(() => request("SG_PATCH_NODE", {
  nodeId: snapshot.taskId, patch: { waiting: !snapshot.waiting },
}));
$("ack").onclick = () => perform(() => request("SG_ACK_REPLY", {
  conversationId: selected, messageId: snapshot.reply.messageId, completedAt: snapshot.reply.completedAt,
}));
$("accept").onclick = () => perform(() => snapshot.task.user?.accepted
  ? request("SG_SET_ACCEPTANCE", { nodeIds: [snapshot.taskId], accepted: false })
  : snapshot.review?.reviewable
    ? request("SG_CONSOLE_REVIEW", { id: snapshot.review.id, revision: snapshot.review.revision })
    : request("SG_SET_ACCEPTANCE", { nodeIds: [snapshot.taskId], accepted: true,
      nativeAcceptance: snapshot.nativeAcceptance }));
$("resolve-send").onclick = () => perform(async () => {
  const attempt = attempts.get(selected);
  if (!attempt) return;
  await request("SG_AGENT_REPLY_RESOLVE", { conversationId: selected, opId: attempt.opId, checkedOriginal: true });
  await chrome.storage.local.remove(attemptKey(selected)); attempts.delete(selected);
});
$("composer").onsubmit = event => {
  event.preventDefault();
  if ($("send").disabled) return;
  const id = selected, text = $("reply").value, session = snapshot.session;
  void perform(async () => {
    sending = true; render();
    try {
      const attempt = { opId: crypto.randomUUID(), text };
      attempts.set(id, attempt);
      await chrome.storage.local.set({ [attemptKey(id)]: attempt });
      const result = await request("SG_AGENT_REPLY", { conversationId: id,
        paneId: session.paneId, terminalId: session.terminalId, sessionId: session.sessionId,
        text, opId: attempt.opId, ...(input.state === "question" ? { questionIdentity: input.questionIdentity } : {}) });
      await chrome.storage.local.remove(attemptKey(id)); attempts.delete(id);
      if (result.ok && id === selected && $("reply").value === text) {
        $("reply").value = ""; await saveDraft(id, "");
      }
      notice("已提交到原会话");
      input = { state: "working", reason: "已提交，等待原会话处理" };
      await load();
    } finally { sending = false; }
  });
};
for (const [id, field] of [["auto-sync", "enabled"], ["auto-semantic", "semanticNew"]]) {
  $(id).onchange = () => perform(() => request("SG_AGENT_SETTINGS", {
    enabled: $("auto-sync").checked, semanticNew: $("auto-semantic").checked,
  }));
}
let pendingFrame = 0, checkInput = false, reviewRevision = 0, reviewDirty = false, reviewing = false;
async function refreshReview() {
  if (reviewing || document.hidden || !selected) return;
  reviewing = true;
  try {
    while (reviewDirty && !document.hidden) {
      reviewDirty = false;
      const revision = reviewRevision, id = selected;
      const state = await core.request(`/agent-review?id=${encodeURIComponent(id)}`);
      if (id === selected && revision === reviewRevision) {
        Object.assign(snapshot, state);
        render();
      }
    }
  } catch (error) { notice(error.message); }
  finally { reviewing = false; }
}
function invalidateReview() {
  snapshot.nativeAcceptance = null;
  reviewRevision++;
  reviewDirty = true;
}
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && reviewDirty) void refreshReview();
});
const stopStream = subscribeCore({ client: core, stream: "agent", async snapshot(signal) {
  const id = selected;
  const view = await core.request(`/agent-ui?id=${encodeURIComponent(selected)}`, { signal });
  if (id === selected && (snapshot.session?.id !== id || view.seq >= (snapshot.seq ?? -1))) { snapshot = view; render(); }
  return view.seq;
}, row(change) {
  if (change.seq <= (snapshot.seq ?? -1)) return;
  snapshot.seq = change.seq;
  const { entity, id, data } = change;
  if (entity === "sessions" && (data?.source === "herdr" || snapshot.sessions?.some(row => row.id === id))) {
    const session = data ? { ...data, id, open: data.state !== "closed", dormant: data.state === "dormant" } : null;
    const previous = snapshot.sessions?.find(row => row.id === id);
    snapshot.sessions = (snapshot.sessions || []).filter(row => row.id !== id);
    if (session?.open) snapshot.sessions.push(session);
    if (selected === id) {
      checkInput ||= session?.state !== snapshot.session?.state;
      snapshot.session = session;
      if (snapshot.taskId !== session?.nodeId) {
        snapshot.taskId = session?.nodeId;
        snapshot.task = null;
        snapshot.waiting = false;
      }
      invalidateReview();
    } else if (snapshot.taskId && [previous?.nodeId, session?.nodeId].includes(snapshot.taskId)) {
      invalidateReview();
    }
  } else if (entity === "nodes" && id === snapshot.taskId) {
    snapshot.task = data;
    snapshot.waiting = data?.status === "waiting";
    invalidateReview();
  } else if (entity === "meta" && id === `reply:${selected}`) {
    snapshot.reply = data?.value;
  } else if (entity === "messages" && data?.sourceId === selected) {
    snapshot.evidence ??= { messages: {}, auto: {} };
    snapshot.evidence.messages[data.originalId] = data.source ? data
      : { id: data.originalId, source: data, auto: { order: data.position } };
  } else return;
  if (!pendingFrame) pendingFrame = requestAnimationFrame(() => {
    pendingFrame = 0;
    render();
    if (reviewDirty) void refreshReview();
    if (checkInput && !document.hidden && !busy) {
      checkInput = false;
      if (snapshot.session?.open && !snapshot.session.dormant) void refreshInput(selected, ++loadVersion);
    }
  });
} });
window.addEventListener("pagehide", stopStream, { once: true });
const settings = await request("SG_AGENT_SETTINGS").catch(() => null);
if (settings) { $("auto-sync").checked = settings.settings.enabled; $("auto-semantic").checked = settings.settings.semanticNew; }
if (selected) {
  drafts.set(selected, (await chrome.storage.local.get(draftKey(selected)))[draftKey(selected)] || "");
  $("reply").value = drafts.get(selected);
  const attempt = (await chrome.storage.local.get(attemptKey(selected)))[attemptKey(selected)];
  if (attempt) attempts.set(selected, attempt);
}
await load();
