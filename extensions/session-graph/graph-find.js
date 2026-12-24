// 2026-12-23: 整个页面只留这一个搜索框。
// 默认只搜当前视图里的任务：任务树视图 = 当前筛选下整棵树（含折叠起来没画出来的），节点组视图 = 页面上的条目。
// 勾上「也搜已完成和不活跃的」后，再去核心库搜全部卡（对话关掉的、休眠的、已验收的），已验收的可以在结果里拉回。
// 边打字边列出命中，点一条或回车就展开它的上级、选中并居中；回车/Shift+回车跳下一个/上一个，Esc 清空，按 / 聚焦。
import { coreClient } from "./core-client.js";
import { restoreAccepted } from "./core-graph-data.js";

const client = coreClient();
const STATUS = { unfinished: "不活跃", waiting: "等待中", completed: "已完成" };
const TYPES = { Project: "项目", Task: "任务", Question: "问题", Conclusion: "结论", NextAction: "下一步" };
const LIST_LIMIT = 50;
const el = (name, cls, text) => {
  const node = document.createElement(name);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
};

// hits：节点组视图里是 DOM 元素；任务树视图里是 {id, title}。
let input, count, panel, body, allToggle, hits = [], index = -1, observer = null, timer = 0, allTimer = 0, entered = false, allRequest = 0;

function view() {
  return document.body.dataset.mainView === "tree" ? "tree" : "groups";
}

function terms() {
  return input.value.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
}

const matches = (text, words) => {
  const lower = (text || "").toLocaleLowerCase();
  return words.every(word => lower.includes(word));
};

function treeNode(id) {
  return document.querySelector(`.mind-node[data-node-id="${CSS.escape(id)}"]`);
}

function clearMarks() {
  for (const node of document.querySelectorAll(".sg-find-hit, .sg-find-current")) {
    node.classList.remove("sg-find-hit", "sg-find-current");
  }
}

function keyOf(hit) {
  return hit?.id ?? hit;
}

function search({ keepIndex = false } = {}) {
  const words = terms();
  const previous = keyOf(hits[index]);
  const listOpen = !panel.hidden;
  clearMarks();
  if (!keepIndex) entered = false;
  if (!words.length) {
    hits = []; index = -1;
    allRequest++;
    document.body.classList.remove("sg-finding");
    count.textContent = "";
    body.replaceChildren();
    watch(false);
    return;
  }
  document.body.classList.add("sg-finding");
  if (view() === "tree") {
    const scope = typeof window.sgFindScope === "function" ? window.sgFindScope() : [];
    // 任务在前，问题/结论/下一步在后。
    const level = hit => ["Task", "Project"].includes(hit.type) ? 0 : 1;
    hits = scope.filter(node => matches(node.title, words)).sort((a, b) => level(a) - level(b));
    for (const hit of hits) treeNode(hit.id)?.classList.add("sg-find-hit");
  } else {
    const root = document.querySelector(".gv-root");
    const nodes = root ? root.querySelectorAll(".gv-task, .gv-card:not(.gv-empty), .gv-foldbar, .gv-done-list li") : [];
    hits = [...nodes].filter(node => matches(node.textContent, words));
    for (const node of hits) node.classList.add("sg-find-hit");
  }
  const kept = keepIndex && previous != null ? hits.findIndex(hit => keyOf(hit) === previous) : -1;
  index = kept >= 0 ? kept : (hits.length ? 0 : -1);
  if (hits.length) paint(false); else count.textContent = "0";
  if (!keepIndex || listOpen) showResults(!keepIndex);
  watch(true);
}

function showResults(fresh = true) {
  // 视图重画时只换「当前视图」这一段，核心库的结果留着不闪。
  const section = body.querySelector(".sg-find-here") || el("div", "sg-find-here");
  section.replaceChildren();
  if (view() === "tree" && hits.length) {
    const list = el("ul", "sg-find-list");
    hits.slice(0, LIST_LIMIT).forEach((hit, i) => {
      const row = el("li", "sg-find-row is-jumpable");
      row.append(el("span", "sg-find-badge", TYPES[hit.type] || "卡片"), el("span", "sg-find-title", hit.title || "未命名"));
      row.onclick = () => { index = i; entered = true; panel.hidden = true; paint(true); };
      list.append(row);
    });
    section.append(list);
    if (hits.length > LIST_LIMIT) section.append(el("div", "sg-find-note", `还有 ${hits.length - LIST_LIMIT} 张，多打几个词缩小范围`));
  } else if (!hits.length) section.append(el("div", "sg-find-note", "当前视图里没有"));
  if (fresh || !section.isConnected) body.replaceChildren(section);
  panel.hidden = false;
  if (fresh && allToggle.checked) { clearTimeout(allTimer); allTimer = setTimeout(() => void searchAll(), 250); }
}

function paint(jump = true) {
  for (const node of document.querySelectorAll(".sg-find-current")) node.classList.remove("sg-find-current");
  const hit = hits[index];
  count.textContent = hits.length ? `${index + 1}/${hits.length}` : "";
  if (!hit) return;
  if (view() === "tree") {
    if (jump) window.dispatchEvent(new CustomEvent("sg-find-reveal", { detail: { nodeId: hit.id, keepFilter: true } }));
    treeNode(hit.id)?.classList.add("sg-find-current");
  } else {
    hit.classList.add("sg-find-current");
    if (jump) hit.scrollIntoView({ block: "center", inline: "center", behavior: "smooth" });
  }
}

function step(delta) {
  if (!hits.length) return;
  index = (index + delta + hits.length) % hits.length;
  paint(true);
}

async function searchAll() {
  const q = input.value.trim(), request = ++allRequest;
  body.querySelector(".sg-find-all")?.remove();
  if (!q) return;
  const section = el("div", "sg-find-all");
  section.append(el("div", "sg-find-heading", "已完成和不活跃"), el("div", "sg-find-note", "正在找…"));
  body.append(section);
  try {
    const { cards } = await client.request(`/cards/find?q=${encodeURIComponent(q)}&accepted=1`);
    if (request !== allRequest) return;
    const here = new Set(hits.map(hit => hit.id));
    const rest = cards.filter(card => !here.has(card.id));
    section.lastChild.remove();
    if (!rest.length) { section.append(el("div", "sg-find-note", "也没有")); return; }
    const list = el("ul", "sg-find-list");
    for (const card of rest) {
      const row = el("li", "sg-find-row is-jumpable");
      const frozen = card.nodeStatus === "frozen";
      const badge = el("span", "sg-find-badge", frozen ? "冻结" : (STATUS[card.status] || "不活跃"));
      badge.dataset.status = frozen ? "frozen" : (card.status || "");
      row.append(badge, el("span", "sg-find-title", card.title || "未命名"));
      row.title = card.summary || card.title || "";
      row.onclick = () => jumpTo(card, row);
      if (card.status === "completed") row.append(restoreButton(card, row));
      list.append(row);
    }
    section.append(list);
    if (cards.length >= LIST_LIMIT) section.append(el("div", "sg-find-note", "只列最近 50 张，多打几个词缩小范围"));
  } catch (error) {
    if (request === allRequest) section.lastChild.textContent = error.status === 401 ? "还没和核心服务配对" : "核心服务没连上，稍后再试";
  }
}

function restoreButton(card, row) {
  const button = el("button", "sg-find-restore", "拉回");
  button.type = "button";
  button.title = "取消已完成，放回任务树";
  button.onclick = async event => {
    event.stopPropagation();
    button.disabled = true;
    row.querySelector(".sg-find-why")?.remove();
    try {
      await restoreAccepted(card, document.querySelector(".mind-node.selected")?.dataset.nodeId);
      button.textContent = "已拉回";
    } catch (error) {
      button.disabled = false;
      row.append(el("span", "sg-find-why", error.message));
    }
  };
  return button;
}

// 全部卡里的结果：切到任务树，展开上级并选中居中；当前筛选看不到时退到「全部」只开这一枝。
function jumpTo(card, row) {
  if (view() !== "tree") document.querySelector('.gv-switch [data-view="tree"]')?.click();
  const detail = { nodeId: card.id, completed: card.status === "completed" };
  window.dispatchEvent(new CustomEvent("sg-find-reveal", { detail }));
  if (detail.result === "ok") { panel.hidden = true; return; }
  const why = detail.result === "hidden" ? "这张卡已隐藏，树上不显示" : "这张卡已完成归档，不在图上；点「拉回」放回来";
  row.querySelector(".sg-find-why")?.remove();
  row.append(el("span", "sg-find-why", why));
}

// 视图重画（核心推送、展开收起、跳转）后按原词重新标，不打字时不监听。
function watch(on) {
  if (!on) { observer?.disconnect(); observer = null; return; }
  if (observer) return;
  observer = new MutationObserver(records => {
    if (records.every(r => r.target.closest?.(".sg-find"))) return;
    clearTimeout(timer);
    timer = setTimeout(() => search({ keepIndex: true }), 200);
  });
  for (const root of [document.querySelector(".gv-root"), document.querySelector("#graph-layer")]) {
    if (root) observer.observe(root, { childList: true, subtree: true });
  }
}

function install() {
  const actions = document.querySelector(".right-actions");
  if (!actions) return;
  const box = el("div", "sg-find");
  box.setAttribute("role", "search");
  input = el("input", "sg-find-input");
  input.type = "search";
  input.placeholder = "搜索任务  /";
  input.setAttribute("aria-label", "搜索任务，默认只搜当前视图");
  count = el("span", "sg-find-count");
  count.setAttribute("aria-live", "polite");
  panel = el("div", "sg-find-panel");
  panel.hidden = true;
  const option = el("label", "sg-find-option");
  allToggle = el("input");
  allToggle.type = "checkbox";
  option.append(allToggle, "也搜已完成和不活跃的");
  body = el("div", "sg-find-body");
  panel.append(option, body);
  allToggle.addEventListener("change", () => {
    if (allToggle.checked) void searchAll();
    else { allRequest++; body.querySelector(".sg-find-all")?.remove(); }
    input.focus();
  });
  box.append(input, count, panel);
  const toggle = actions.querySelector(".gv-switch");
  toggle ? toggle.after(box) : actions.prepend(box);

  input.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(() => search(), 150); });
  input.addEventListener("focus", () => { panel.hidden = false; });
  // 用 Tab 走开时也收起；点结果里的按钮不算走开。
  box.addEventListener("focusout", event => { if (event.relatedTarget && !box.contains(event.relatedTarget)) panel.hidden = true; });
  input.addEventListener("keydown", event => {
    if (event.key === "Enter") {
      event.preventDefault();
      if (!hits.length) {
        if (terms().length && !allToggle.checked) { allToggle.checked = true; void searchAll(); }
        return;
      }
      panel.hidden = true;
      if (event.shiftKey) step(-1);
      else if (!entered) { entered = true; paint(true); }   // 第一次回车先去第 1 个
      else step(1);
    } else if (event.key === "Escape") {
      input.value = "";
      search();
      panel.hidden = true;
      input.blur();
    }
  });
  document.addEventListener("keydown", event => {
    if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey) return;
    const active = document.activeElement;
    if (active && (active.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName))) return;
    event.preventDefault();
    input.focus();
    input.select();
  });
  document.addEventListener("pointerdown", event => {
    if (!panel.hidden && !event.target.closest?.(".sg-find")) panel.hidden = true;
  }, true);
  // 切换节点组/任务树后，按新视图重新找。
  new MutationObserver(() => { if (terms().length) search(); })
    .observe(document.body, { attributes: true, attributeFilter: ["data-main-view"] });
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", install, { once: true });
else install();
