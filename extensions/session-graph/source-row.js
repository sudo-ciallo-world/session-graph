// The 来源 row at the bottom of a card. One chip per kind of source, however many chats feed the card:
// "GPT 网页 4" opens the list of those four. A solid chip means this card has such a chat itself,
// a dashed one means only the cards below it do.
import { agentKindOf, agentMark, agentName } from "./agent-mark.js";
import { pendingSource } from "./pending-source.js";
import { sourceLogo } from "./pending-source-ui.js";

export const WEB_KINDS = ["gpt_web", "claude_web", "gemini_web"];
const ORIGINS = {
  "收件箱": { kind: "inbox", icon: "src-inbox", label: "Inbox", hint: "从 Inbox（含手机极简待办）收进来的任务" },
  "悬浮窗": { kind: "desk", icon: "src-desk", label: "悬浮窗", hint: "在悬浮窗里新建的任务" },
  "手动创建": { kind: "manual", icon: "src-manual", label: "手动", hint: "在主面板手动新建的任务" },
};
const ORDER = [...WEB_KINDS, "agent:claude", "agent:codex", "agent:agy", "agent:omp"];
const rank = kind => { const at = ORDER.indexOf(kind); return at < 0 ? ORDER.length : at; };

export const originKind = provenance => ORIGINS[provenance]?.kind || "";
export const agentSourceKind = agent => { const kind = agentKindOf(agent); return kind ? `agent:${kind}` : "agent"; };
export function sourceKindLabel(kind) {
  if (WEB_KINDS.includes(kind)) return pendingSource({ sourceKind: kind }).label;
  if (kind.startsWith("agent")) return kind === "agent" ? "Agent" : agentName(kind.slice(6));
  return Object.values(ORIGINS).find(origin => origin.kind === kind)?.label || kind;
}

// own / below: [{ id, kind }]. Returns the chips to draw, in reading order: where the card was made,
// its own chats, then what only lives below it. A chat listed twice counts once.
export function groupSources({ provenance = "", own = [], below = [] }) {
  const groups = new Map(), seen = new Set();
  const add = (item, side) => {
    if (item.id && seen.has(item.id)) return;
    if (item.id) seen.add(item.id);
    if (!groups.has(item.kind)) groups.set(item.kind, { kind: item.kind, own: [], below: [] });
    groups.get(item.kind)[side].push(item);
  };
  const origin = originKind(provenance);
  if (origin) add({ id: "", kind: origin }, "own");
  for (const item of own) add(item, "own");
  for (const item of below) add(item, "below");
  const isOrigin = group => Object.values(ORIGINS).some(item => item.kind === group.kind);
  return [...groups.values()].sort((a, b) =>
    (a.own.length ? 0 : 1) - (b.own.length ? 0 : 1) ||
    (a.own.length ? isOrigin(b) - isOrigin(a) : isOrigin(a) - isOrigin(b)) ||
    rank(a.kind) - rank(b.kind));
}

const make = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
};

function chipMark(kind, icon) {
  if (WEB_KINDS.includes(kind)) {
    const logo = sourceLogo(pendingSource({ sourceKind: kind }));
    if (!logo) return icon("src-web", "source-chip-icon");
    const mark = make("span", "source-chip-icon"); mark.append(logo); return mark;
  }
  if (kind.startsWith("agent:")) { const mark = make("span", "source-chip-icon"); mark.append(agentMark(kind.slice(6))); return mark; }
  return icon(kind === "agent" ? "src-agent" : Object.values(ORIGINS).find(origin => origin.kind === kind).icon, "source-chip-icon");
}

// open(item) jumps to one chat; describe(item) gives its title for the list and says whether it can be opened.
export function createSourceRow(groups, { icon, describe, open }) {
  if (!groups.length) return null;
  const row = make("span", "node-source");
  for (const group of groups) row.append(createChip(group, { icon, describe, open }));
  return row;
}

function createChip({ kind, own, below }, { icon, describe, open }) {
  const total = own.length + below.length, chats = WEB_KINDS.includes(kind) || kind.startsWith("agent");
  const label = sourceKindLabel(kind), onlyBelow = !own.length;
  const chip = make(chats ? "a" : "span", `source-chip${onlyBelow ? " source-sum" : ""}`);
  chip.dataset.source = WEB_KINDS.includes(kind) ? "web" : chats ? "agent" : kind;
  if (WEB_KINDS.includes(kind)) {
    chip.dataset.brand = kind;
    chip.style.setProperty("--brand", pendingSource({ sourceKind: kind }).color);
  } else if (chats) chip.dataset.agent = kind.slice(6) || "agent";
  chip.append(chipMark(kind, icon), document.createTextNode(label));
  // Where a card was made is a fact about that card; only chats (and cards below) are worth counting.
  if (chats ? total > 1 || onlyBelow : onlyBelow) chip.append(make("b", "source-sum-count", String(total)));
  if (!chats) {
    const hint = Object.values(ORIGINS).find(origin => origin.kind === kind).hint;
    chip.title = onlyBelow ? `下面有 ${total} 个：${hint}` : below.length ? `${hint}，下面还有 ${below.length} 个` : hint;
    return chip;
  }
  const items = [...own, ...below];
  const split = own.length && below.length ? `（这张卡 ${own.length} 个，下面 ${below.length} 个）` : onlyBelow ? "，都在下面的卡里" : "";
  const first = total === 1 ? describe(items[0]) : null;
  chip.title = first ? `${first.title ? `${first.title}\n` : ""}${first.enabled ? "点一下跳到这个对话" : first.reason || "这个对话暂时打不开"}${onlyBelow ? "（在下面的卡里）" : ""}`
    : `${total} 个 ${label}对话${split}，点开选一个`;
  chip.setAttribute("role", "button");
  chip.tabIndex = 0;
  if (first?.url) chip.href = first.url;
  const group = make("span", "web-focus-group source-jump");
  group.append(chip);
  const jump = async item => {
    chip.setAttribute("aria-busy", "true");
    try { await open(item); } finally { chip.removeAttribute("aria-busy"); }
  };
  if (total > 1) chip.setAttribute("aria-haspopup", "menu");
  const activate = event => {
    event.preventDefault(); event.stopPropagation();
    if (total === 1) void jump(items[0]);
    else toggleMenu(group, items, describe, jump);
  };
  chip.addEventListener("click", activate);
  chip.addEventListener("keydown", event => { if (["Enter", " "].includes(event.key)) activate(event); });
  // The card itself listens for drags and double clicks.
  for (const type of ["pointerdown", "dblclick"]) group.addEventListener(type, event => event.stopPropagation());
  return group;
}

// Built when it is opened: a big tree draws hundreds of chips and opens almost none of them.
function toggleMenu(group, items, describe, jump) {
  const old = group.querySelector(".web-focus-menu");
  if (old) { old.close(); return; }
  const menu = make("span", "web-focus-menu source-menu");
  menu.setAttribute("role", "menu");
  for (const item of items) {
    const { title, enabled, reason, fallback } = describe(item);
    const option = make("button", "", title || fallback || "没有标题的对话");
    option.type = "button"; option.setAttribute("role", "menuitem");
    option.disabled = !enabled; option.title = enabled ? title || "" : reason || "";
    option.onclick = event => { event.stopPropagation(); menu.close(); void jump(item); };
    menu.append(option);
  }
  const outside = event => { if (event.type === "keydown" ? event.key === "Escape" : !group.contains(event.target)) menu.close(); };
  menu.close = () => {
    menu.remove(); group.closest(".mind-node")?.classList.remove("source-open");
    document.removeEventListener("pointerdown", outside, true); document.removeEventListener("keydown", outside, true);
  };
  document.addEventListener("pointerdown", outside, true); document.addEventListener("keydown", outside, true);
  // Neighbouring cards are drawn later, so the open card has to come up above them.
  group.closest(".mind-node")?.classList.add("source-open");
  group.append(menu);
  menu.querySelector("button:not(:disabled)")?.focus({ preventScroll: true });
}
