// 2026-12-30: 「更多 → 完成历史」。主面板手里的图只有没做完的卡，完成的由核心服务的 /cards/finished 按时间翻页给。
import { coreClient } from "./core-client.js";
import { restoreAccepted } from "./core-graph-data.js";
import { pendingSource } from "./pending-source.js";
import { sourceLogo } from "./pending-source-ui.js";

const client = coreClient();
const SVG = "http://www.w3.org/2000/svg";
const TYPES = { Question: "问题", Conclusion: "结论", NextAction: "下一步", Decision: "决定", Branch: "分支", Hypothesis: "猜想", Parked: "搁置" };
const el = (name, cls, text) => {
  const node = document.createElement(name);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
};
function lineIcon(...paths) {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 24 24"); svg.setAttribute("aria-hidden", "true");
  for (const d of paths) { const path = document.createElementNS(SVG, "path"); path.setAttribute("d", d); svg.append(path); }
  return svg;
}
export function emptyNote(title, text, ...paths) {
  const box = el("div", "sg-history-empty");
  box.append(lineIcon(...paths), el("strong", "", title), el("p", "", text));
  return box;
}
const GLASS = ["M17 11a6 6 0 1 1-12 0 6 6 0 0 1 12 0z", "m19.5 19.5-4.2-4.2"];

export function dayLabel(when, now = Date.now()) {
  if (!when) return "时间不明";
  const midnight = new Date(now); midnight.setHours(0, 0, 0, 0);
  if (when >= midnight.getTime()) return "今天";
  const date = new Date(when), day = new Date(when); day.setHours(0, 0, 0, 0);
  if (Math.round((midnight - day) / 86_400_000) === 1) return "昨天";
  const text = `${date.getMonth() + 1}月${date.getDate()}日`;
  return date.getFullYear() === midnight.getFullYear() ? text : `${date.getFullYear()}年${text}`;
}

// 这张卡是从哪来的：开着的对话看编号，悬浮窗和手动建的看建卡人。
export function cardSource(card) {
  if (card.conversationId) return pendingSource({ conversationId: card.conversationId, agent: card.agent || /^herdr:([a-z]+):/i.exec(card.conversationId)?.[1] });
  if (card.createdBy === "desktop") return pendingSource({ sourceKind: "desktop" });
  if (card.createdBy === "inbox") return pendingSource({ sourceKind: "inbox" });
  return null;
}

function sourceChip(card) {
  const source = cardSource(card);
  if (!source) return null;
  const chip = el("span", "sg-history-src"), logo = sourceLogo(source), mark = el("span", logo ? "source-chip-icon" : "sg-history-dot");
  if (logo) { logo.style.fill = source.color; mark.append(logo); } else mark.style.background = source.color;
  const name = card.conversationTitle && card.conversationTitle !== card.title ? card.conversationTitle : source.label;
  chip.title = (card.completedBy === "session-close" ? "关掉对话时自动收的。" : "") + (card.conversationTitle ? `${source.label}：${card.conversationTitle}` : source.label);
  chip.append(mark, el("span", "", name));
  return chip;
}

export function installHistoryView({ host, notify, selectedId, onRestored }) {
  let input, results, tail, next = null, run = 0, timer = 0, group = null, groupLabel = "", lead = null;

  async function restore(card, button) {
    button.disabled = true; button.textContent = "正在放回…";
    try {
      await restoreAccepted(card, selectedId());
      notify(`「${card.title || "未命名"}」回到树上了`);
      host.close();
      await onRestored(card.id);
    } catch (error) {
      button.disabled = false; button.textContent = "放回树上";
      notify(error.message, true);
    }
  }

  function append(cards) {
    for (const card of cards) {
      const label = card.archived ? "更早归档的" : dayLabel(card.acceptedAt);
      if (label !== groupLabel) {
        groupLabel = label; group = el("div", "sg-history-group");
        results.append(el("h3", "sg-history-day", label), group);
      }
      const row = el("article", "sg-recovery-row"), meta = el("p"), facts = [];
      row.dataset.recoverNodeId = card.id;
      if (card.acceptedAt && !card.archived) facts.push(new Date(card.acceptedAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false }));
      if (TYPES[card.type]) facts.push(TYPES[card.type]);
      if (facts.length) meta.append(el("span", "", facts.join(" · ")));
      const chip = sourceChip(card);
      if (chip) meta.append(chip);
      if (card.parentTitle && card.parentTitle !== card.conversationTitle) meta.append(el("span", "sg-history-parent", `在「${card.parentTitle}」下面`));
      const heading = el("h3", "", card.title || "未命名任务"); heading.title = card.summary || card.title || "";
      const button = el("button", "", "放回树上"); button.type = "button"; button.title = "撤销验收，放回任务树并定位过去";
      button.addEventListener("click", () => void restore(card, button));
      row.append(heading, meta, button); group.append(row);
    }
  }

  async function load(fresh) {
    const query = input.value.trim(), mine = ++run;
    if (fresh) { next = null; }
    else if (!next) return;
    tail.disabled = true;
    try {
      const params = new URLSearchParams({ q: query, before: fresh ? "" : next.join(":") });
      const page = await client.request(`/cards/finished?${params}`, { timeout: 8000 });
      if (mine !== run) return;
      if (fresh) { results.replaceChildren(); group = null; groupLabel = ""; host.root.closest(".more-body").scrollTop = 0; }
      if (fresh && !page.cards.length) results.append(query
        ? emptyNote("没找到", "换个词试试。任务标题、摘要和对话名称都能搜。", ...GLASS)
        : emptyNote("还没有做完的任务", "在卡片上点「验收」，任务就会收进这里，随时能放回树上。", "M4 5v4h4", "M4.6 9A8 8 0 1 1 4 12.8", "M12 8v4.2l2.8 1.7"));
      append(page.cards);
      next = page.next;
      lead.textContent = query && page.cards.length >= 60 ? "只列最近的 60 条，多打几个词会更准" : "";
    } catch (error) {
      if (mine !== run) return;
      if (fresh) results.replaceChildren(emptyNote("没读到完成历史", error.status === 401 ? "扩展还没和核心服务配对。" : "核心服务没连上，稍后再打开这一页。", "M12 3 21 20H3z", "M12 9v5M12 17h.01"));
      else notify("没读到更早的，再点一次", true);
    }
    tail.hidden = !next; tail.disabled = false;
  }

  function build() {
    const panel = el("section", "sg-recovery-panel"), bar = el("div", "sg-history-bar"), label = el("label", "more-search");
    panel.setAttribute("aria-label", "找回已验收节点");
    input = el("input"); input.type = "search"; input.placeholder = "搜任务、结论或对话名称";
    input.setAttribute("aria-label", "搜索做完的任务");
    label.append(lineIcon(...GLASS), input); bar.append(label);
    lead = el("p", "sg-history-lead"); lead.setAttribute("role", "status");
    results = el("div", "sg-recovery-results");
    tail = el("button", "toolbar-button sg-history-more", "再往前看"); tail.type = "button"; tail.hidden = true;
    tail.addEventListener("click", () => void load(false));
    panel.append(bar, lead, results, tail); host.root.append(panel);
    const later = () => { clearTimeout(timer); timer = setTimeout(() => void load(true), 200); };
    input.addEventListener("input", event => { if (!event.isComposing) later(); });
    input.addEventListener("compositionend", later);
  }

  host.onShow(() => {
    if (!input) build();
    input.value = "";
    results.replaceChildren(el("p", "usage-empty", "正在读取…"));
    void load(true); input.focus({ preventScroll: true });
  });
  host.onHide(() => { run++; clearTimeout(timer); results?.replaceChildren(); if (tail) tail.hidden = true; });
}
