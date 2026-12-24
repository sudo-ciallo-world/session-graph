// 2026-11-19 phase 2: main panel "节点组" view (demo v4). Since 2026-12-23 the 任务树 canvas is the default view.
// Reads sg-core /tasks + /groups and listens to the groups stream only while this view is on screen.
import { coreClient } from "./core-client.js";

const client = coreClient();
const VIEW_KEY = "sg-main-view", TASK_KEY = "sg-groups-task", NEXT_KEY = "sg-groups-next-only";
const read = (key, fallback) => { try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; } };
const write = (key, value) => { try { localStorage.setItem(key, value); } catch { /* per-viewer only */ } };
const el = (name, cls, text) => {
  const node = document.createElement(name);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
};
const button = (cls, text, onclick) => {
  const node = el("button", cls, text);
  node.type = "button";
  node.onclick = onclick;
  return node;
};
const TONES = 4;
const tone = name => { let h = 0; for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return h % TONES; };

const PRIORITY = { extreme: -1, high: 0, medium: 1, low: 2 };
const state = {
  view: read(VIEW_KEY, "tree"), nextOnly: read(NEXT_KEY, "1") !== "0", taskId: read(TASK_KEY, ""), auto: null,
  tasks: [], groups: null, seq: 0, error: "", open: new Set(), source: null, retry: 0, refetch: 0, tasksTimer: 0, run: 0,
};
let column, viewport, root, taskRow, body, toggle, nextSwitch;

function install() {
  column = document.querySelector(".canvas-column");
  viewport = document.querySelector("#viewport");
  const actions = document.querySelector(".right-actions");
  if (!column || !viewport || !actions) return;
  toggle = el("div", "gv-switch");
  toggle.setAttribute("role", "group");
  toggle.setAttribute("aria-label", "主面板视图");
  toggle.append(button("", "任务树", () => setView("tree")), button("", "节点组", () => setView("groups")));
  toggle.children[0].dataset.view = "tree";
  toggle.children[1].dataset.view = "groups";
  actions.prepend(toggle);

  root = el("section", "gv-root");
  root.setAttribute("aria-label", "节点组");
  const head = el("header", "gv-head");
  taskRow = el("div", "gv-tasks");
  const label = el("label", "gv-next-only");
  nextSwitch = el("input");
  nextSwitch.type = "checkbox";
  nextSwitch.checked = state.nextOnly;
  nextSwitch.onchange = () => {
    state.nextOnly = nextSwitch.checked;
    write(NEXT_KEY, state.nextOnly ? "1" : "0");
    void loadGroups();
  };
  label.append(nextSwitch, el("span", "", "只看下一步"));
  head.append(taskRow, label);
  body = el("div", "gv-body");
  root.append(head, body);
  viewport.after(root);
  setView(state.view === "groups" ? "groups" : "tree");
  document.addEventListener("visibilitychange", () => {
    if (state.view !== "groups") return;
    document.hidden ? disconnect() : void start();
  });
  window.addEventListener("sg-task-scope", () => {
    if (state.view === "groups" && !document.hidden) { clearTimeout(state.tasksTimer); state.tasksTimer = setTimeout(loadTasks, 300); }
  });
  window.addEventListener("pagehide", disconnect, { once: true });
}

function setView(view) {
  state.view = view;
  write(VIEW_KEY, view);
  column.dataset.mainView = view;
  document.body.dataset.mainView = view;
  for (const item of toggle.children) item.setAttribute("aria-pressed", String(item.dataset.view === view));
  if (view === "groups") void start();
  else {
    disconnect();
    // The canvas measured itself while hidden; let it re-fit.
    requestAnimationFrame(() => window.dispatchEvent(new Event("resize")));
  }
}

async function start() {
  if (document.hidden) return;
  await loadTasks();
  await loadGroups();
  connect();
}

async function loadTasks() {
  try {
    const result = await client.request("/tasks");
    state.seq = result.seq;
    // Same tasks as the tree (open chats, active agents, nothing settled). /tasks also lists every root
    // card whose chat closed long ago, so it only fills in until the tree has loaded.
    const scope = window.sgTaskScope?.() || [];
    const rank = row => (row.urgent ? 0 : 10) + (PRIORITY[row.priority] ?? 4)
      + (row.data?.status === "waiting" ? 20 : 0) + (!row.data?.title || row.data.title === "未命名节点" ? 40 : 0);
    state.tasks = (scope.length ? scope : result.tasks || [])
      .filter(row => row.data?.status !== "completed" && row.data?.visible !== false)
      .map((row, index) => ({ row, index, rank: rank(row) }))
      .sort((a, b) => a.rank - b.rank || a.index - b.index)
      .map(item => item.row);
    state.error = "";
    if (!state.tasks.some(row => row.id === state.taskId)) {
      state.taskId = state.tasks[0]?.id || "";
      state.auto = 0;
    }
  } catch (error) {
    state.error = error.status === 401 ? "还没和核心服务配对" : "核心服务没连上";
  }
  renderTasks();
}

async function loadGroups() {
  const run = ++state.run, taskId = state.taskId;
  if (!taskId) { state.groups = null; renderBody(); return; }
  try {
    const query = new URLSearchParams({ task: taskId });
    if (state.nextOnly) query.set("nextOnly", "1");
    const groups = await client.request(`/groups?${query}`);
    if (run !== state.run) return;
    // Auto-picked task has nothing to show: try the next one (user picks are never overridden).
    const empty = !groups.active?.length && !groups.frozen?.length;
    if (empty && state.auto != null && state.auto < 12) {
      const next = state.tasks[state.tasks.findIndex(row => row.id === taskId) + 1];
      if (next) { state.auto++; state.taskId = next.id; renderTasks(); return loadGroups(); }
    }
    state.groups = groups;
    state.error = "";
  } catch (error) {
    if (run !== state.run) return;
    state.groups = null;
    state.error = error.status === 404 ? "这个任务已经不在了" : "核心服务没连上";
  }
  renderBody();
}

function connect() {
  disconnect();
  if (state.view !== "groups" || document.hidden) return;
  const stamp = state.run;
  client.request("/stream-ticket", { method: "POST" }).then(({ ticket }) => {
    if (state.view !== "groups" || document.hidden || state.source) return;
    const source = new EventSource(`${client.url}/changes?since=${state.seq}&ticket=${encodeURIComponent(ticket)}&view=groups`);
    state.source = source;
    source.addEventListener("groups", event => {
      const { taskId } = JSON.parse(event.data);
      if (taskId === state.taskId) { clearTimeout(state.refetch); state.refetch = setTimeout(loadGroups, 400); }
      clearTimeout(state.tasksTimer);
      state.tasksTimer = setTimeout(loadTasks, 5000);
    });
    source.addEventListener("cursor", event => { state.seq = Math.max(state.seq, Number(event.lastEventId) || 0); });
    const again = () => { disconnect(); state.retry = setTimeout(start, 3000); };
    source.addEventListener("reset", again);
    source.onerror = again;
  }).catch(() => { if (stamp === state.run) state.retry = setTimeout(start, 5000); });
}

function disconnect() {
  state.source?.close();
  state.source = null;
  clearTimeout(state.retry); clearTimeout(state.refetch); clearTimeout(state.tasksTimer);
}

function renderTasks() {
  taskRow.replaceChildren(...state.tasks.map(row => {
    const chip = button("gv-task", "", () => {
      if (state.taskId === row.id) return;
      state.taskId = row.id;
      state.auto = null;
      write(TASK_KEY, row.id);
      state.open.clear();
      renderTasks();
      void loadGroups();
    });
    chip.setAttribute("aria-pressed", String(row.id === state.taskId));
    chip.dataset.nodeId = row.id;
    chip.title = row.data?.title || "";
    if (row.urgent) chip.append(el("span", "gv-urgent", "紧急"));
    chip.append(el("span", "gv-task-title", row.data?.title || "未命名任务"));
    return chip;
  }));
}

function card(type, tag, item, extra) {
  const node = el("article", "gv-card");
  node.dataset.type = type;
  if (item.status) node.dataset.status = item.status;
  const kicker = el("div", "gv-kicker");
  kicker.append(el("span", "gv-tag", tag));
  if (extra) kicker.append(extra);
  node.append(kicker, el("div", "gv-title", item.title || "未命名"));
  if (item.summary) node.append(el("div", "gv-summary", item.summary));
  if (item.sourceLabel) node.append(el("span", "gv-src", item.sourceLabel));
  return node;
}
const arrow = () => el("div", "gv-arrow");

function group(item) {
  const key = item.id ?? "other";
  const box = el("div", "gv-group");
  if (item.status === "frozen") box.dataset.frozen = "1";
  const showQC = !state.nextOnly || state.open.has(key);
  const flip = () => { state.open.has(key) ? state.open.delete(key) : state.open.add(key); renderBody(); };
  if (showQC) {
    if (state.nextOnly) box.append(button("gv-refold", "收起问题和结论", flip));
    if (item.question) box.append(card("q", "? 问题", item.question), arrow());
    if (item.conclusions.length) for (const c of item.conclusions) box.append(card("c", "= 结论", c));
    else box.append(el("div", "gv-card gv-empty", "还没有结论"));
  } else {
    const bar = button("gv-foldbar", "", flip);
    bar.title = "点开看问题和结论";
    const line = (mark, type, text) => {
      const row = el("span", "gv-fl");
      const b = el("b", "", mark);
      b.dataset.type = type;
      row.append(b, el("span", "", text));
      return row;
    };
    bar.append(item.question ? line("?", "q", item.question.title) : el("span", "gv-fl", "没挂在问题下的下一步"));
    if (item.conclusions[0]) bar.append(line("=", "c", item.conclusions[0].title));
    if (item.conclusions.length > 1) bar.append(el("span", "gv-more", `还有 ${item.conclusions.length - 1} 条结论`));
    box.append(bar);
  }
  box.append(arrow());
  const done = item.counts?.completedNext || 0;
  const open = item.next.filter(step => step.status !== "completed");
  const closed = item.next.filter(step => step.status === "completed");
  if (state.nextOnly && done) box.append(el("div", "gv-mini", `··· 已完成 ${done} 步`));
  for (const step of open) box.append(card("n", "→ 下一步", step));
  for (const step of closed) box.append(card("n", "✓ 已完成", step));
  if (!item.next.length) box.append(el("div", "gv-card gv-empty", done ? "下一步都做完了" : "还没有下一步"));
  return box;
}

function categories(active, completed) {
  const map = new Map();
  const at = row => {
    const key = (row.optional ? "1" : "0") + row.category;
    if (!map.has(key)) map.set(key, { key, name: row.category || "其他", optional: !!row.optional, active: [], completed: [] });
    return map.get(key);
  };
  for (const row of active) at(row).active.push(row);
  for (const row of completed) at(row).completed.push(row);
  return [...map.values()].sort((a, b) => Number(a.optional) - Number(b.optional));
}

function completedFold(rows, key) {
  const shown = state.open.has(key);
  const wrap = el("div", "gv-done");
  wrap.append(button("gv-fold", `${shown ? "收起 · " : "··· "}已完成 ${rows.length} 组`, () => {
    shown ? state.open.delete(key) : state.open.add(key);
    renderBody();
  }));
  if (shown) {
    const list = el("ul", "gv-done-list");
    for (const row of rows) list.append(el("li", "", row.title));
    wrap.append(list);
  }
  return wrap;
}

function renderBody() {
  if (!body) return;
  const data = state.groups;
  if (state.error) { body.replaceChildren(el("p", "gv-note", state.error)); return; }
  if (!state.taskId) { body.replaceChildren(el("p", "gv-note", "还没有没做完的任务")); return; }
  if (!data) { body.replaceChildren(el("p", "gv-note", "读取中…")); return; }
  if (!data.active.length && !data.completed.length && !data.frozen.length) {
    body.replaceChildren(el("p", "gv-note", "这个任务下面还没有问题和下一步")); return;
  }
  const parts = [];
  for (const cat of categories(data.active, data.completed)) {
    const section = el("section", "gv-cat");
    const content = () => {
      const grid = el("div", "gv-groups");
      grid.append(...cat.active.map(group));
      section.append(grid);
      if (cat.completed.length) section.append(completedFold(cat.completed, "done:" + cat.key));
    };
    if (cat.optional) {
      const key = "cat:" + cat.key, shown = state.open.has(key);
      section.append(button("gv-fold", `${shown ? "收起 · " : "··· "}${cat.name}（可选）· ${cat.active.length} 组`, () => {
        shown ? state.open.delete(key) : state.open.add(key);
        renderBody();
      }));
      if (shown) content();
    } else {
      const head = el("header", "gv-cat-head");
      const chip = el("span", "gv-chip", cat.name);
      chip.dataset.tone = String(tone(cat.name));
      chip.title = cat.name;
      head.append(chip, el("span", "gv-cat-sub", cat.active.length ? `${cat.active.length} 组没做完` : "都做完了"));
      section.append(head);
      content();
    }
    parts.push(section);
  }
  if (data.frozen.length) {
    const key = "frozen", shown = state.open.has(key);
    const section = el("section", "gv-cat gv-frozen-cat");
    section.append(button("gv-fold gv-fold-frozen", `${shown ? "收起 · " : "❄ "}冻结 ${data.frozen.length} 组`, () => {
      shown ? state.open.delete(key) : state.open.add(key);
      renderBody();
    }));
    if (shown) {
      const grid = el("div", "gv-groups");
      grid.append(...data.frozen.map(group));
      section.append(grid);
    }
    parts.push(section);
  }
  body.replaceChildren(...parts);
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", install, { once: true });
else install();
