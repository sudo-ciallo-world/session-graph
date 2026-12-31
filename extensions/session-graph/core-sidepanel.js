import { agentKindOf, agentMark, agentName } from "./agent-mark.js";
import { coreClient, subscribeCore, OUTBOX_PREFIX } from "./core-client.js";
import { liveConversationId } from "./tab-presence.js";
import { reminderLabel, reminderTime } from "./waiting-reminder-time.js";

// 2026-11-20 sidebar v5 (approved demo sg-sidebar-v5.html): honey-halo 待处理 cards tinted by task priority,
// old-panel dashed 等待中 cards with a round 「不等了」 button, one notice shape, flat 仅供了解.
const client = coreClient();
const $ = selector => document.querySelector(selector);
const call = (type, payload) => chrome.runtime.sendMessage({ type, payload }).then(result => {
  if (!result?.ok) throw Error(result?.error || "核心服务没连上");
  return result;
});
const make = (name, cls, text) => {
  const el = document.createElement(name);
  if (cls) el.className = cls;
  if (text) el.textContent = text;
  return el;
};
const selected = () => chrome.tabs.query({ active: true, lastFocusedWindow: true }).then(tabs => liveConversationId(tabs[0]));
const state = { online: null, count: 0, rows: new Map(), waiting: new Map() };

// Toast: the old panel only set the text and never showed it.
const toastBox = $("#toast");
let toastTimer = 0;
function toast(text, error = false) {
  clearTimeout(toastTimer);
  toastBox.textContent = text;
  toastBox.classList.toggle("error", error);
  toastBox.classList.add("show");
  toastTimer = setTimeout(() => toastBox.classList.remove("show"), 2600);
}
const fail = error => toast(error?.message || "没有成功，请重试", true);

function ago(at) {
  const minutes = Math.floor((Date.now() - at) / 60_000);
  if (!(minutes >= 0)) return "";
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${minutes} 分钟前`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} 小时前`;
  return `${Math.floor(minutes / 1440)} 天前`;
}

// ---------- icons (same set as the v5 demo) ----------
const ICON = {
  desk: '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><rect x="2" y="2.5" width="12" height="11" rx="2" stroke="currentColor" stroke-width="1.4"/><path d="M2 6h12" stroke="currentColor" stroke-width="1.4"/><circle cx="4.3" cy="4.25" r=".7" fill="currentColor"/></svg>',
  merge: '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M4 2v4c0 2 1.5 3 4 3s4 1 4 3v2M12 2v2" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
  undo: '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M5 4L2 7l3 3" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/><path d="M2.5 7H10a3.5 3.5 0 010 7H7" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
  warn: '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M8 4v5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><circle cx="8" cy="12" r="1.2" fill="currentColor"/></svg>',
  x: '<svg viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="M3 3l6 6M9 3l-6 6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
  web: '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="8" cy="8" r="6" stroke="currentColor" stroke-width="1.5"/><path d="M2 8h12M8 2c2 2 2 10 0 12M8 2c-2 2-2 10 0 12" stroke="currentColor" stroke-width="1.3"/></svg>',
  star: '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M8 1.5v13M1.5 8h13M3.4 3.4l9.2 9.2M12.6 3.4l-9.2 9.2" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
  term: '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><rect x="1.5" y="2.5" width="13" height="11" rx="2" stroke="currentColor" stroke-width="1.4"/><path d="M4.5 6.5l2 1.5-2 1.5M8.5 10h3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  inbox: '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M2 9l2-6h8l2 6v4H2V9z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M2 9h3.5l1 1.5h3l1-1.5H14" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>',
};
function iconButton(cls, icon, label, text) {
  const button = make("button", cls);
  button.type = "button";
  button.innerHTML = ICON[icon];
  if (text) button.append(text);
  else { button.title = label; button.setAttribute("aria-label", label); }
  return button;
}

// ---------- notices: one shape — round icon · one line · one action ----------
const retry = $("#core-outage");
const noticeBox = $("#core-notices");
const noticeEls = new Map(), noticeTimers = new Map();
// × on a notice is remembered per viewer until something new happens (a new failure, a new archive run).
const DISMISS_KEY = "sg:sidebar-dismissed-notices";
function dismissed() {
  try { return JSON.parse(localStorage.getItem(DISMISS_KEY) || "{}") || {}; } catch { return {}; }
}
function dismiss(id, signature) {
  try {
    const all = { ...dismissed(), [id]: signature };
    localStorage.setItem(DISMISS_KEY, JSON.stringify(Object.fromEntries(Object.entries(all).slice(-40))));
  } catch { /* per-viewer convenience only */ }
}
function putNotice(id, element, expiresAt = 0) {
  clearTimeout(noticeTimers.get(id));
  noticeTimers.delete(id);
  const old = noticeEls.get(id);
  if (!element) { old?.remove(); noticeEls.delete(id); return; }
  if (old) old.replaceWith(element);
  else if (id === "round") noticeBox.prepend(element);
  else noticeBox.append(element);
  noticeEls.set(id, element);
  if (expiresAt) noticeTimers.set(id, setTimeout(() => putNotice(id, null), Math.max(0, expiresAt - Date.now())));
}
function noticeBar(kind, icon, parts, action) {
  const bar = make("div", `notice ${kind}`);
  const ic = make("span", "ic");
  ic.innerHTML = ICON[icon];
  const text = make("span", "txt");
  text.append(...parts);
  bar.append(ic, text, action);
  return bar;
}
let lastRound = null;
function showRound(round) {
  lastRound = round;
  const expiresAt = round?.at + 86_400_000;
  if (!(expiresAt > Date.now() && round.groupId && round.applied)) { putNotice("round", null); return; }
  const undo = iconButton("n-btn", "undo", "撤销", "撤销");
  undo.onclick = async () => {
    undo.disabled = true;
    try {
      const result = await client.request("/undo", { method: "POST", data: { groupId: round.groupId } });
      const conflicts = (result.results || []).filter(row => !row.ok).length;
      toast(conflicts ? `已撤销；保留 ${conflicts} 条较新的改动` : "已撤销整理");
      showRound(null);
    } catch { undo.disabled = false; toast("没有撤销成功，请重试", true); }
  };
  putNotice("round", noticeBar("round", "merge", [make("b", "", "刚整理了"),
    ` 合并 ${round.merged || 0} · 移动 ${round.moved || 0} · `, make("span", "q", ago(round.at))], undo), expiresAt);
}
const MODEL_WINDOW = 2 * 3_600_000;
function modelName(model) {
  const match = /^gpt-(\d+(?:\.\d+)*)-([a-z]+)$/i.exec(model);
  return match ? `${match[2].charAt(0).toUpperCase()}${match[2].slice(1)} ${match[1]}` : model;
}
function showNotice(id, data) {
  if (!data) { putNotice(id, null); return; }
  if (data.kind === "web-capture") {
    putNotice(id, data.text ? noticeBar("model", "warn", [make("b", "", data.text)], "") : null);
    return;
  }
  let kind = "round", icon = "merge", parts, signature, expiresAt = 0;
  if (id.startsWith("notice:model:")) {
    // Only real, recent trouble: the core keeps old failure stamps until the next failure, so check the age here.
    const times = Object.values(data.recent ?? {}).filter(Number.isFinite);
    const lastAt = data.lastAt ?? (times.length ? Math.max(...times) : 0);
    const count = data.count ?? times.length;
    if (!(Date.now() - lastAt < MODEL_WINDOW)) { putNotice(id, null); return; }
    kind = "model"; icon = "warn"; signature = String(lastAt); expiresAt = lastAt + MODEL_WINDOW;
    parts = [make("b", "", `${modelName(id.slice("notice:model:".length))} 连续出错`), ` ${count} 个任务稍后自动重试`];
  } else if (id === "notice:cold-archive" && data.archived) {
    signature = String(data.archived);
    parts = [make("b", "", "已归档"), ` ${data.archived} 张早期验收卡`];
  } else if (data.title) {
    kind = "model"; icon = "warn"; signature = String(data.sentAt ?? data.title);
    parts = [make("b", "", data.title)];
  } else { putNotice(id, null); return; }
  if (dismissed()[id] === signature) { putNotice(id, null); return; }
  const close = iconButton("n-x", "x", "知道了");
  close.onclick = () => { dismiss(id, signature); putNotice(id, null); };
  putNotice(id, noticeBar(kind, icon, parts, close), expiresAt);
}
function outage() {
  retry.hidden = state.online !== false && !state.count;
  retry.textContent = state.count ? `核心服务没连上 · 已暂存 ${state.count} 条，点一下重连` : "核心服务没连上 · 点一下重连";
}
let batchStats = false;
function stats() {
  if (batchStats) return;
  // Same count as the overlay's 「要我处理 · N（另有 M 条冻结）」: frozen cards are listed last but not counted.
  const frozen = [...state.rows.values()].filter(entry => entry.data.frozen).length;
  for (const [selector, size] of [["#pending-count", state.rows.size - frozen], ["#waiting-list-count", state.waiting.size]]) {
    const el = $(selector);
    el.textContent = size;
    el.toggleAttribute("data-zero", !size);
  }
  const note = $("#pending-frozen");
  note.textContent = frozen ? `另有 ${frozen} 条冻结` : "";
  note.hidden = !frozen;
}
async function updateCount() {
  state.count = (await chrome.storage.local.getKeys()).filter(key => key.startsWith(OUTBOX_PREFIX)).length;
  outage();
}

// ---------- source chips ----------
const AGENT_NAME = { dsh: "DSH", agent: "Agent" };
const SITE = {
  gpt: ["web", "GPT 网页", "web"], claude: ["cweb", "Claude 网页", "star"], gemini: ["gem", "Gemini 网页", "web"],
  aistudio: ["web", "AI Studio", "web"], grok: ["web", "Grok 网页", "web"], deepseek: ["web", "DeepSeek 网页", "web"],
  // Same rule as the main panel: a chat that is not on claude.ai (or another known site) counts as GPT.
  web: ["web", "GPT 网页", "web"],
};
// 11-20 v5c: where the card came from is its own chip, next to the linked chat — like the main panel's 「Inbox」「GPT 网页」.
const ORIGIN = {
  inbox: ["inbox", "Inbox", "inbox", "从 Inbox（含手机极简待办）收进来的"],
  desktop: ["desk", "悬浮窗", "desk", "在悬浮窗里新建的"],
  manual: ["", "手动创建", "inbox", "在主面板手动新建的"],
};
function originChip(origin) {
  const spec = ORIGIN[origin];
  if (!spec) return null;
  const [cls, label, icon, hint] = spec;
  const chip = make("span", `chip schip${cls ? ` ${cls}` : ""}`);
  chip.title = hint;
  chip.innerHTML = ICON[icon];
  chip.append(make("span", "", label));
  return chip;
}
// Chips for one card: origin first (when known), then the linked web chat / agent.
function sourceChips(row) {
  const linked = row.sourceKind === "agent" || row.sourceKind === "web";
  const origin = originChip(row.origin ?? (linked ? null : row.sourceKind));
  return [origin, linked ? sourceChip(row) : null].filter(Boolean);
}
function sourceChip(row) {
  const chip = make("span", "chip schip");
  let label, icon;
  if (row.sourceKind === "agent") {
    const agent = String(row.agent || "agent").toLowerCase();
    const kind = agentKindOf(agent);
    chip.dataset.agent = kind || agent;
    chip.append(agentMark(kind), make("span", "", kind ? agentName(kind) : AGENT_NAME[agent] || agent.charAt(0).toUpperCase() + agent.slice(1)));
    return chip;
  } else if (row.sourceKind === "web") {
    const [cls, name, glyph] = SITE[row.site] || SITE.web;
    chip.classList.add(cls);
    label = name; icon = glyph;
  } else return originChip(row.sourceKind);
  if (chip.classList.contains("gem")) chip.append(agentMark("gemini")); else chip.innerHTML = ICON[icon];
  chip.append(make("span", "", label));
  return chip;
}

// ---------- cards ----------
const ASK = { web_reply: "新回复", done: "做完了", blocked: "卡住了" };
const PRIORITY = { extreme: "extreme", high: "high", medium: "medium", low: "low", 高: "high", 中: "medium", 低: "low" };
const FRESH = 10 * 60_000;
function pendingText(data) {
  const when = ago(data.completedAt);
  return when && data.sourceKind === "web" ? `${when}回复` : when;
}
function waitingText(data) {
  const when = data.waitingAt ? ago(data.waitingAt) : "";
  if (!when) return "等待中";
  return when === "刚刚" ? "刚开始等" : `等了 ${when.replace("前", "")}`;
}
function iceCap(text) {
  const cap = make("span", "ice-cap", text);
  cap.prepend(make("span", "flake", "❄"));
  return cap;
}
const urgentChip = data => data.urgent ? make("span", "chip urg", "紧急") : null;
// 待处理 = the overlay's 要我处理: your own tasks, a web reply you have not opened, an agent that finished
// and you have not looked at in Herdr, or an agent stuck waiting for an answer.
const needsMe = (id, data) => data?.section === "attention"
  && (data.sourceKind !== "agent" || ["done", "blocked"].includes(data.status));
const isMine = data => data?.status === "desktop_task";
// Relative times go stale; refresh the little meta texts once a minute (≤ a few dozen cards).
setInterval(() => {
  for (const [table, text] of [[state.rows, pendingText], [state.waiting, waitingText]]) {
    for (const { element, data } of table.values()) {
      const t = element.querySelector(".c-meta .t");
      if (t) t.textContent = text(data);
    }
  }
  if (lastRound) showRound(lastRound);
}, 60_000);

function replyVersion(data) {
  if (!data?.messageId || !Number.isFinite(data.completedAt) || data.kind === "reminder" ||
      isMine(data) || !(data.sourceKind === "web" || (data.sourceKind === "agent" && data.status === "done"))) return null;
  return JSON.stringify([data.messageId, data.completedAt]);
}
const seenSent = new Map();
const seenInFlight = new Map();
async function markSeen(id, data) {
  const version = replyVersion(data);
  if (!version || seenSent.get(id) === version) return;
  const key = JSON.stringify([id, version]);
  if (seenInFlight.has(key)) return seenInFlight.get(key);
  const work = call("SG_MARK_REPLY_SEEN", { conversationId: id, messageId: data.messageId, completedAt: data.completedAt })
    .then(() => {
      const entry = state.rows.get(id);
      if (replyVersion(entry?.data) !== version) return;
      seenSent.set(id, version);
      entry.element.classList.add("leaving");
    }).finally(() => seenInFlight.delete(key));
  seenInFlight.set(key, work);
  return work;
}
// Where a 待处理 card goes when clicked: an agent → its Herdr pane (through 8767), a web reply → the chat,
// your own task → its linked chat / agent, else the main panel at that task. Never the agent log page.
function jumpOf(id, data) {
  // A due waiting reminder opens the task itself in the main panel (change the time or stop waiting there).
  if (data.kind === "reminder") return { kind: "graph", label: "等待提醒到了：在主面板里打开这个任务，可改提醒时间或取消等待" };
  const mine = isMine(data);
  if (mine ? data.linkKind === "agent" : data.sourceKind === "agent") return { kind: "agent", label: "跳到 Herdr 里的这个会话" };
  if (mine && data.linkKind === "web") return { kind: "web", conversationId: data.linkId, label: "打开关联的网页会话" };
  if (mine) return { kind: "graph", label: "在主面板里打开这个任务" };
  return { kind: "web", conversationId: id, messageId: data.messageId, label: "打开原会话" };
}
const jumping = new Set();
async function openCard(id, data, item) {
  const where = jumpOf(id, data);
  if (where.kind === "graph") {
    void chrome.tabs.create({ url: chrome.runtime.getURL(`graph.html#node=${encodeURIComponent(data.nodeId ?? "")}`) });
    return;
  }
  if (where.kind === "web") {
    try {
      await call("SG_OPEN_EVIDENCE", { conversationId: where.conversationId, ...(where.messageId && { messageId: where.messageId }) });
      // Opening the conversation is enough even when the page cannot scroll to the exact message.
      await markSeen(id, data);
    } catch (error) { fail(error); }
    return;
  }
  // The core hands over the pane / session identity; without it say why instead of opening anything else.
  const target = data.focus?.target;
  if (!target) {
    toast(data.focus?.reason || "还没拿到这个 Agent 在 Herdr 里的位置，稍后再点", true);
    if (!("focus" in data)) scheduleEnrich();
    return;
  }
  const key = JSON.stringify([id, replyVersion(data) || data.status]);
  if (jumping.has(key)) return;
  jumping.add(key); item.classList.add("jumping");
  try {
    await call("SG_FF_AGENT_FOCUS", target);
    toast("已跳到 Herdr");
    await markSeen(id, data);
  }
  catch (error) { fail(error); }
  finally {
    jumping.delete(key);
    const entry = state.rows.get(id);
    if (entry && JSON.stringify([id, replyVersion(entry.data) || entry.data.status]) === key)
      entry.element.classList.remove("jumping");
  }
}
function node(section, table, id, data) {
  const old = table.get(id);
  if (!data) {
    old?.element.remove(); table.delete(id);
    if (section === "pending") {
      seenSent.delete(id);
      if (id === page.id) watchSeen();
    }
    stats(); return;
  }
  const pending = section === "pending";
  const repeatDays = pending && data.kind === "reminder" && Number(data.repeatDays) > 0 ? Number(data.repeatDays) : 0;
  const repeatMonths = pending && data.kind === "reminder" && Number(data.repeatMonths) > 0 ? Number(data.repeatMonths) : 0;
  const repeatText = repeatMonths ? (repeatMonths === 12 ? "每年" : repeatMonths === 1 ? "每月" : `每${repeatMonths}个月`) :
    repeatDays ? (repeatDays === 7 ? "每周" : repeatDays === 1 ? "每天" : `每${repeatDays}天`) : "";
  const tag = pending && !repeatText ? "button" : "div";
  const item = old?.element?.tagName.toLowerCase() === tag ? old.element : make(tag, "card");
  if (old?.element && old.element !== item) old.element.replaceWith(item);
  const frozen = !!data.frozen;
  const wasFresh = item.classList.contains("fresh");
  const version = replyVersion(data);
  if (pending && seenSent.get(id) !== version) seenSent.delete(id);
  item.className = pending ? `card ${frozen ? "frost" : "ready"}${version && seenSent.get(id) === version ? " leaving" : ""}` : "card wait";
  if (pending && jumping.has(JSON.stringify([id, version || data.status]))) item.classList.add("jumping");
  item.dataset.p = PRIORITY[data.priority] || "none";
  const title = make("span", "c-title", data.title || "未命名会话");
  const meta = make("span", "c-meta");
  if (item.dataset.p === "extreme") meta.append(make("span", "chip urg", "极高"));
  item.replaceChildren(title, meta);
  if (pending) {
    const mine = isMine(data);
    if (mine && data.queueRank != null) title.prepend(make("span", "rank", `#${data.queueRank}`));
    if (tag === "button") item.type = "button";
    else item.style.cursor = "pointer";
    const label = jumpOf(id, data).label;
    item.title = data.preview ? `${label}\n\n${data.preview}` : label;
    item.onclick = () => { void openCard(id, data, item); };
    // Your own task shows where it was made (悬浮窗 / Inbox) plus the chat / agent it is linked to; no ask pill.
    const chipRow = mine ? { ...data, sourceKind: data.linkId ? data.linkKind : null, origin: data.origin || "desktop" } : data;
    // 11-20: a waiting task whose reminder time has come — 「⏰ 提醒到了 01-05 13:15」 before everything else.
    const remind = data.kind === "reminder" ? reminderLabel(data.reminderAt) : "";
    const remindChip = remind ? make("span", "remind due", `提醒到了 ${remind.slice(5)}${repeatText ? ` · ${repeatText}` : ""}`) : null;
    if (remindChip) remindChip.title = repeatText ? `循环等待提醒：${remind}（${repeatText}循环）` : `等待提醒：${remind}`;
    let completeBtn = null;
    if (repeatText) {
      completeBtn = make("button", "n-btn", "完成本轮");
      completeBtn.type = "button";
      completeBtn.style.marginLeft = "auto";
      completeBtn.title = `完成本轮并按${repeatText}周期继续提醒`;
      completeBtn.onclick = async event => {
        event.stopPropagation();
        completeBtn.disabled = true;
        try {
          const result = await client.request("/interaction", {
            method: "POST",
            data: {
              type: "SG_COMPLETE_WAITING_REMINDER",
              id: crypto.randomUUID(),
              payload: { nodeId: data.nodeId, expectedReminderAt: data.reminderAt },
            },
          });
          if (!result?.ok) throw Error("完成本轮失败");
          const nextLabel = reminderLabel(result.nextReminderAt);
          toast(nextLabel ? `已完成本轮，下次提醒：${nextLabel}` : "已完成本轮提醒");
        } catch (error) {
          completeBtn.disabled = false;
          fail(error);
        }
      };
    }
    meta.append(...[remindChip, ...sourceChips(chipRow), urgentChip(data), remind ? null : make("span", "t", pendingText(data)),
      completeBtn,
      frozen ? iceCap("已冻结") : mine ? null
        : make("span", data.status === "blocked" ? "ask stuck" : "ask", ASK[data.status] || "要你看")]
      .filter(Boolean));
    // A reply younger than 10 min breathes its halo 3 times — once per new reply, not on every re-render.
    const recent = !frozen && Date.now() - data.completedAt < FRESH;
    if (recent && old?.data.completedAt !== data.completedAt) { void item.offsetWidth; item.classList.add("fresh"); }
    else if (recent && wasFresh) item.classList.add("fresh");
  } else {
    // 11-20: the reminder time the user set comes back (「提醒 01-05 13:15」, red once it is due).
    const remind = reminderLabel(data.waitingReminder);
    const repeat = Number(data.waitingReminderRepeatDays) > 0 ? Number(data.waitingReminderRepeatDays) : 0;
    const months = Number(data.waitingReminderRepeatMonths) > 0 ? Number(data.waitingReminderRepeatMonths) : 0;
    const cycle = months ? (months === 12 ? "每年" : months === 1 ? "每月" : `每${months}个月`) :
      repeat ? (repeat === 7 ? "每周" : repeat === 1 ? "每天" : `每${repeat}天`) : "";
    const due = remind && reminderTime(data.waitingReminder) <= Date.now();
    const remindChip = remind ? make("span", `remind${due ? " due" : ""}`, `${due ? "提醒已到" : "提醒"} ${remind.slice(5)}${cycle ? ` · ${cycle}` : ""}`) : null;
    if (remindChip) remindChip.title = cycle ? `循环等待提醒：${remind}（${cycle}循环）` : `等待提醒：${remind}`;
    meta.append(...[...sourceChips(data), urgentChip(data), remindChip, make("span", "t", waitingText(data))].filter(Boolean));
    const stop = iconButton("chev", "x", "不等了");
    stop.onclick = () => {
      stop.disabled = true;
      item.classList.add("leaving");
      call("SG_PATCH_NODE", { nodeId: id, expectedVersion: data.version, patch: { waiting: false } })
        .catch(error => { stop.disabled = false; item.classList.remove("leaving"); fail(error); });
    };
    item.append(stop);
  }
  table.set(id, { element: item, data });
  const container = $(`#${section}-list-items`);
  const after = batchStats ? undefined : [...table.entries()].find(([key, entry]) => key !== id &&
    (Number(!!entry.data.frozen) > Number(!!data.frozen) ||
      (!!entry.data.frozen === !!data.frozen && (entry.data.queueRank ?? -1) > (data.queueRank ?? -1))));
  const before = after?.[1].element ?? null;
  // Moving an element restarts its CSS animation, so only move it when its place really changed.
  if (!batchStats && (item.parentNode !== container || item.nextElementSibling !== before)) container.insertBefore(item, before);
  stats();
  if (pending && id === page.id) watchSeen();
  // A card that arrived over the stream has no task priority / source yet → one batched /sidebar read fills it in.
  if (!("priority" in data)) scheduleEnrich();
}
const setPending = (id, data) => node("pending", state.rows, id, needsMe(id, data) ? data : null);
const DETAIL_KEYS = ["priority", "urgent", "sourceKind", "agent", "site", "origin"];
function setWaiting(id, row) {
  const d = row.data;
  if (!(d?.status === "waiting" && d.visible !== false && !d.user?.frozen && !d.user?.deleted)) { node("waiting", state.waiting, id, null); return; }
  // Stream rows are bare nodes; keep the priority/source the last /sidebar read gave us.
  const prior = state.waiting.get(id)?.data ?? {};
  const details = Object.fromEntries(DETAIL_KEYS.filter(key => key in row || key in prior)
    .map(key => [key, key in row ? row[key] : prior[key]]));
  if (!details.sourceKind && d.source?.createdBy === "inbox") details.sourceKind = "inbox";
  if (d.user?.priority && "priority" in details) details.priority = d.user.priority;
  node("waiting", state.waiting, id, { title: d.title, version: row.version, waitingAt: d.user?.waitingAt, waitingReminder: d.user?.waitingReminder || null, waitingReminderRepeatDays: d.user?.waitingReminderRepeatDays || null, waitingReminderRepeatMonths: d.user?.waitingReminderRepeatMonths || null, ...details });
}
let enrichTimer = 0;
function scheduleEnrich() {
  if (enrichTimer) return;
  enrichTimer = setTimeout(async () => {
    const before = new Map(state.rows), priorWaiting = new Map(state.waiting);
    let again = false;
    try {
      const { pending, waiting, info } = await client.request("/sidebar");
      again = [[state.rows, before], [state.waiting, priorWaiting]].some(([table, prior]) =>
        [...table].some(([id, entry]) => entry !== prior.get(id) && !("priority" in entry.data)));
      for (const row of pending) {
        const entry = state.rows.get(row.conversationId);
        if (entry && entry === before.get(row.conversationId) && !("priority" in entry.data))
          setPending(row.conversationId, { ...entry.data, ...row, priority: row.priority ?? null });
      }
      for (const row of waiting) {
        const entry = state.waiting.get(row.id);
        if (entry && entry === priorWaiting.get(row.id) && !("priority" in entry.data))
          setWaiting(row.id, { ...row, priority: row.priority ?? null });
      }
      // Whatever the core did not list stays untinted instead of asking again on every change.
      for (const table of [before, priorWaiting]) for (const entry of table.values()) if (!("priority" in entry.data)) entry.data.priority = null;
      showInfo(info);
    } catch { /* the outage bar already says so; the next snapshot fills it in */ }
    finally {
      enrichTimer = 0;
      if (again) scheduleEnrich();
    }
  }, 4000);
}
// A reminder marker changed (came due / was cleared): re-read only the reminder rows of /sidebar.
let reminderTimer = 0, reminderGeneration = 0;
function invalidateReminders() {
  clearTimeout(reminderTimer);
  return ++reminderGeneration;
}
function scheduleReminders(delay = 300) {
  const generation = invalidateReminders();
  reminderTimer = setTimeout(async () => {
    try {
      const { pending } = await client.request("/sidebar");
      if (generation !== reminderGeneration) return;
      const rows = pending.filter(row => row.kind === "reminder"), ids = new Set(rows.map(row => row.conversationId));
      for (const [id, entry] of [...state.rows]) if (entry.data.kind === "reminder" && !ids.has(id)) setPending(id, null);
      for (const row of rows) setPending(row.conversationId, row);
    } catch {
      if (generation === reminderGeneration) scheduleReminders(Math.min(30000, Math.max(1000, delay * 2)));
    }
  }, delay);
}
const changed = (changes, area) => {
  if (area === "local" && Object.keys(changes).some(key => key.startsWith(OUTBOX_PREFIX))) void updateCount();
};
chrome.storage.onChanged.addListener(changed);
void updateCount();
retry.onclick = () => { void call("SG_CORE_RETRY").catch(() => {}); };

// ---------- current page card ----------
const page = { id: null, run: 0, timer: 0, seen: 0 };
const waitButton = $("#page-branch-wait"), prioritizeButton = $("#page-prioritize"), pageTitle = $("#page-card-title");
// Looking at a pending web reply for 3 s (with this panel open) also counts as seen.
// 2026-11-27: only while this Brave window is the focused window for the whole 3 s. A side panel
// stays "visible" when Brave sits unfocused on another screen, which swallowed new replies.
const windowFocused = () => chrome.windows.getCurrent().then(win => !!win?.focused).catch(() => false);
function watchSeen() {
  const id = page.id;
  const data = state.rows.get(id)?.data;
  const version = data?.sourceKind === "web" && replyVersion(data);
  const key = version && document.visibilityState === "visible" ? JSON.stringify([id, version]) : null;
  if (page.seenKey === key) return;
  page.seenKey = key;
  clearTimeout(page.seen);
  if (!key) return;
  page.seen = setTimeout(() => {
    const entry = state.rows.get(id);
    if (page.id === id && replyVersion(entry?.data) === version && document.visibilityState === "visible") {
      void Promise.all([selected(), windowFocused()]).then(([activeId, focused]) => {
        if (!focused) { if (page.seenKey === key) page.seenKey = null; return; }  // Re-armed by onFocusChanged.
        if (activeId === id && page.seenKey === key && replyVersion(state.rows.get(id)?.data) === version &&
            document.visibilityState === "visible") return markSeen(id, data);
      }).catch(error => { if (page.seenKey === key) page.seenKey = null; fail(error); });
    }
  }, 3000);
}
document.addEventListener("visibilitychange", watchSeen);
// Any focus change restarts the 3 s, so a reply is only "seen" after 3 focused seconds.
chrome.windows.onFocusChanged.addListener(() => { page.seenKey = null; watchSeen(); });
async function refreshPage() {
  const run = ++page.run;
  const id = await selected().catch(() => null);
  if (run !== page.run) return;
  page.id = id;
  watchSeen();
  waitButton.disabled = prioritizeButton.disabled = true;
  if (!id) { pageTitle.textContent = "这个页面不是 AI 会话"; pageTitle.dataset.empty = "1"; return; }
  waitButton.disabled = false;
  try {
    const task = await client.request(`/conversation-task?conversationId=${encodeURIComponent(id)}`);
    if (run !== page.run) return;
    // 2026-11-26: a task the core still names after its URL shows the tab's own title instead.
    let title = task.title || "";
    if (!title || /^(?:https?:\/\/)?[\w-]+(?:\.[\w-]+)+\/\S*$/.test(title.trim())) {
      const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true }).catch(() => []);
      if (run !== page.run) return;
      const own = String(tab?.title || "").replace(/^\s*💤\s*/u, "").trim();
      if (own && !/^(?:https?:\/\/)?[\w-]+(?:\.[\w-]+)+\/\S*$/.test(own) && own !== "ChatGPT") title = own;
    }
    pageTitle.textContent = title || "未命名任务";
    pageTitle.title = title;
    delete pageTitle.dataset.empty;
    prioritizeButton.disabled = false;
  } catch (error) {
    if (run !== page.run) return;
    pageTitle.textContent = error.status === 404 ? "这个会话还没归到任务" : "核心服务没连上";
    pageTitle.dataset.empty = "1";
  }
}
const schedulePage = () => { clearTimeout(page.timer); page.timer = setTimeout(refreshPage, 250); };
const onTabUpdated = (_id, change, tab) => { if (tab.active && (change.url || change.title || change.status === "complete")) schedulePage(); };
chrome.tabs.onActivated.addListener(schedulePage);
chrome.tabs.onUpdated.addListener(onTabUpdated);
chrome.windows.onFocusChanged.addListener(schedulePage);
waitButton.onclick = async () => {
  const conversationId = page.id;
  if (!conversationId) return;
  waitButton.disabled = true;
  await call("SG_WAIT_CURRENT", { conversationId }).then(() => toast("已设为等待中"))
    .catch(fail).finally(() => { waitButton.disabled = !page.id; });
};
prioritizeButton.onclick = async () => {
  const conversationId = page.id;
  if (!conversationId) return;
  prioritizeButton.disabled = true;
  try {
    const result = await client.request("/prioritize", { method: "POST", data: { conversationId } });
    toast(result.enqueued ? "已插队，马上开始整理" : "这个任务已经在整理了");
  } catch (error) {
    toast(error.status === 404 ? "这个会话还没归到任务" : "没有插队成功，请重试", true);
  } finally { prioritizeButton.disabled = !page.id; }
};
void refreshPage();

// ---------- 仅供了解: idle agents + replies you have seen, one flat list (folded by default) ----------
const infoBox = $("#info-list");
let infoTimer = 0, infoKeys = null;
function showInfo(info) {
  const rows = (Array.isArray(info) ? info : []).filter(row => row.category === "idle" || row.category === "seen");
  $("#info-count").textContent = rows.length;
  const known = infoKeys;
  infoKeys = new Set();
  const parts = rows.map(row => {
    const key = `${row.sourceKind}:${row.conversationId ?? row.id ?? row.title}`;
    infoKeys.add(key);
    const web = row.sourceKind === "web" && row.conversationId;
    const herdr = row.sourceKind === "agent" && row.focus?.target;
    const item = make(web || herdr ? "button" : "div", known && !known.has(key) ? "quiet arrive" : "quiet");
    if (web) {
      item.type = "button";
      item.title = "打开原会话";
      item.onclick = () => call("SG_OPEN_EVIDENCE", { conversationId: row.conversationId }).catch(fail);
    } else if (herdr) {
      item.type = "button";
      item.title = "跳到 Herdr 里的这个会话";
      item.onclick = () => call("SG_FF_AGENT_FOCUS", row.focus.target).then(() => toast("已跳到 Herdr"), fail);
    }
    item.append(...[sourceChip(row), make("span", "qt", row.title || "未命名")].filter(Boolean));
    return item;
  });
  if (!parts.length) parts.push(make("p", "info-empty", "没有别的了"));
  $("#info-list-items").replaceChildren(...parts);
}
async function refreshInfo() {
  try { showInfo((await client.request("/sidebar")).info); } catch { /* the outage bar already says so */ }
}
// Only refetch while someone is looking at it, and at most once per 3 s of changes.
const scheduleInfo = () => { if (infoBox.open) { clearTimeout(infoTimer); infoTimer = setTimeout(refreshInfo, 3000); } };
infoBox.addEventListener("toggle", () => { if (infoBox.open) void refreshInfo(); });
$("#open-full-graph").onclick = () => chrome.runtime.openOptionsPage();

const stop = subscribeCore({
  client, stream: "sidebar",
  async snapshot(signal) {
    await call("SG_CORE_MIGRATE");
    const { seq, pending, waiting, round, notices, info } = await client.request("/sidebar", { signal });
    invalidateReminders();
    showInfo(info);
    void refreshPage();
    const pendingIds = new Set(pending.map(row => row.conversationId)), waitingIds = new Set(waiting.map(row => row.id));
    batchStats = true;
    try {
      for (const id of state.rows.keys()) if (!pendingIds.has(id)) setPending(id, null);
      for (const id of state.waiting.keys()) if (!waitingIds.has(id)) setWaiting(id, {});
      for (const row of pending) setPending(row.conversationId, row);
      for (const row of waiting) setWaiting(row.id, row);
    } finally {
      batchStats = false;
      // Reconcile in one pass so refreshing an unchanged list never moves
      // every card through the bottom of the scroll container.
      for (const [section, ids, table] of [["pending", pendingIds, state.rows], ["waiting", waitingIds, state.waiting]]) {
        const container = $(`#${section}-list-items`);
        const entries = [...ids].map(id => table.get(id)).filter(Boolean);
        entries.sort((a, b) => Number(!!a.data.frozen) - Number(!!b.data.frozen) ||
          (a.data.queueRank ?? -1) - (b.data.queueRank ?? -1));
        let next = null;
        for (const { element } of entries.reverse()) {
          if (element.parentNode !== container || element.nextElementSibling !== next) container.insertBefore(element, next);
          next = element;
        }
      }
      stats();
    }
    showRound(round);
    const noticeIds = new Set((notices || []).map(item => item.id));
    for (const id of [...noticeEls.keys()]) if (id !== "round" && !noticeIds.has(id)) putNotice(id, null);
    for (const item of notices || []) showNotice(item.id, item);
    return seq;
  },
  row(change) {
    scheduleInfo();
    if (change.entity === "nodes") {
      setWaiting(change.id, change);
      for (const [id, entry] of state.rows) {
        if (entry.data.nodeId !== change.id) continue;
        const removed = !change.data || change.data.user?.deleted || change.data.status === "completed";
        setPending(id, removed ? null
          : { ...entry.data, title: change.data.title || entry.data.title, frozen: change.data.user?.frozen });
      }
    }
    if (change.entity === "meta" && change.id.startsWith("reply:")) {
      const id = change.id.slice(6), value = change.data?.value;
      // A stream row may predate the core's naming; keep the label (and task priority) the snapshot gave us.
      const prior = state.rows.get(id)?.data;
      setPending(id, value && prior ? { ...prior, ...value, title: value.title && !/^(claude|codex|agent|未命名.*)$/i.test(value.title) ? value.title : prior.title } : value);
    }
    if (change.entity === "meta" && change.id.startsWith("reminder:")) scheduleReminders();
    if (change.entity === "meta" && change.id.startsWith("notice:")) showNotice(change.id, change.data);
    if (change.entity === "meta" && change.id === "round:last") showRound(change.data);
  },
  connection(online) { state.online = online; outage(); },
});
window.addEventListener("pagehide", () => {
  invalidateReminders();
  stop();
  chrome.storage.onChanged.removeListener(changed);
  chrome.tabs.onActivated.removeListener(schedulePage);
  chrome.tabs.onUpdated.removeListener(onTabUpdated);
  chrome.windows.onFocusChanged.removeListener(schedulePage);
  clearTimeout(page.timer); clearTimeout(page.seen); clearTimeout(infoTimer); clearTimeout(toastTimer); clearTimeout(enrichTimer);
  for (const timer of noticeTimers.values()) clearTimeout(timer);
}, { once: true });
