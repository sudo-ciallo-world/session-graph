import { effectiveType, effectiveParentId } from "./graph-core.js";
import { FOCUSFLOW_KEY, FOCUSFLOW_RUNTIME_KEY, mergeFocusFlowConfig } from "./focusflow-config.js";

export function selectedTaskId(state) {
  let node = state?.graph?.nodes?.[state.selectedNodeId || state.graph.view?.userFocusNodeId || state.graph.now?.activeTaskId];
  const seen = new Set();
  while (node && !seen.has(node.id)) {
    if (["Task", "Project"].includes(effectiveType(node))) return node.id;
    seen.add(node.id);
    node = state.graph.nodes[effectiveParentId(node)];
  }
  return null;
}

export function firstPending(task) {
  return (task?.plan?.materials || []).flatMap(g => g.actions || []).find(s => !s.completed);
}

export function nextAction(task, execution = {}) {
  const actions = (task?.plan?.materials || []).flatMap(group => group.actions || []);
  return (execution.task_id === task?.id &&
    actions.find(step => step.id === execution.step_id && !step.completed)) || firstPending(task);
}

export function installGraphExecution(getState, container, options = {}) {
  if (!container) return;
  if (!document.querySelector('link[data-ff-execution]')) {
    const css = document.createElement("link");
    css.rel = "stylesheet"; css.href = options.cssURL || chrome.runtime.getURL("focusflow-execution.css");
    css.dataset.ffExecution = "1"; document.head.append(css);
  }
  const panel = document.createElement("section");
  panel.className = "sg-execution"; panel.hidden = true;
  panel.setAttribute("aria-label", "当前任务的小步执行");
  document.body.append(panel);
  let data = { connected: false, state: { tasks: [] } };
  let busy = false, selected = "", pickedStep = "", currentSignature = "", pinnedTask = "";
  let notice = "";
  const inputValues = {};
  const send = options.send || (message => chrome.runtime.sendMessage(message));
  function updateBadges() {
    if (document.hidden || options.resolveTaskId) return;
    for (const node of document.querySelectorAll(".mind-node[data-node-id], .semantic-node[data-node-id]")) {
      const task = data.state?.tasks?.find(t => t.node_id === node.dataset.nodeId);
      if (!task?.plan?.materials?.length || task.completed || task.project_view) {
        node.querySelector(".sg-progress-badge")?.remove();
        node.querySelector(".sg-next-step")?.remove();
        continue;
      }
      let badge = node.querySelector(".sg-progress-badge");
      if (!badge) {
        badge = document.createElement("button"); badge.type = "button"; badge.className = "sg-progress-badge";
        badge.addEventListener("pointerdown", event => event.stopPropagation());
        badge.addEventListener("click", event => {
          event.stopPropagation(); pinnedTask = node.dataset.nodeId; panel.hidden = false; render(true);
        });
        (node.querySelector(".node-details") || node).append(badge);
      }
      const actions = task.plan.materials.flatMap(g => g.actions || []);
      const progress = `${actions.filter(s => s.completed).length}/${actions.length} 小步`;
      if (badge.textContent !== progress) badge.textContent = progress;
      const next = nextAction(task, data.state?.execution);
      badge.title = next?.question || next?.action || "小步已全部完成";
      if (node.matches(".semantic-node")) {
        let preview = node.querySelector(".sg-next-step");
        if (!preview) {
          preview = el("button", "", "sg-next-step"); preview.type = "button";
          preview.addEventListener("click", event => {
            event.stopPropagation(); pinnedTask = node.dataset.nodeId; panel.hidden = false; render(true);
          });
          node.insertBefore(preview, node.querySelector(".node-detail"));
        }
        const text = next ? `下一步：${next.question || next.action}` : "小步已全部完成";
        if (preview.textContent !== text) preview.textContent = text;
        preview.title = text;
      }
    }
  }
  const el = (tag, text, cls) => {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  };
  const button = (text, action, primary = false) => {
    const b = el("button", text, primary ? "sg-primary" : "");
    b.type = "button"; b.disabled = busy; b.addEventListener("click", action); return b;
  };
  function link(ref) {
    const a = el("a", "打开资料入口");
    try {
      const url = new URL(ref);
      if (!["http:", "https:", "file:"].includes(url.protocol)) return null;
      a.href = url.href; a.target = "_blank"; a.rel = "noopener noreferrer"; return a;
    } catch { return null; }
  }
  async function perform(type, payload = {}) {
    if (busy) return;
    busy = true; notice = ""; render(true);
    try {
      if (type === "SG_FF_CONNECT" && !options.send) {
        const allowed = await chrome.permissions.request({ origins: ["http://127.0.0.1/*"] });
        if (!allowed) throw new Error("尚未允许访问本机执行后台");
      }
      const version = data.state?.tasks?.find(task => task.node_id === selected)?.version;
      const result = await send({ type, nodeId: selected, ...payload,
        ...(type === "SG_FF_ACTION" && Number.isInteger(version)
          ? { payload: { ...payload.payload, expectedVersion: version } } : {}) });
      if (!result?.ok) throw new Error(result?.error || "后台没有回应");
      data = result;
      if (result.error) notice = result.error;
    } catch (error) { notice = error.message; }
    finally { busy = false; render(true); }
  }
  function render(force = false) {
    if (document.hidden) return;
    updateBadges();
    if (panel.hidden) return;
    const nodeId = pinnedTask || (options.resolveTaskId ? options.resolveTaskId(getState()) : selectedTaskId(getState()));
    if (selected !== nodeId) { pickedStep = ""; selected = nodeId; }
    const task = data.state?.tasks?.find(t => t.node_id === selected);
    const execution = data.state?.execution || {};
    const signature = JSON.stringify([selected, task, execution, busy, notice, pickedStep, data.pending,
      task?.plan_status === "planning" ? Math.floor(Date.now() / 5000) : 0,
      execution.timer_seconds ? Math.floor(Date.now() / 60000) : 0]);
    if (!force && signature === currentSignature) return;
    if (!force && panel.contains(document.activeElement) &&
        ["TEXTAREA", "INPUT", "SELECT"].includes(document.activeElement.tagName)) return;
    currentSignature = signature;
    panel.replaceChildren();
    const header = el("header");
    header.append(el("h2", "小步"), button("收起", () => { panel.hidden = true; }));
    panel.append(header);
    if (notice || data.error) panel.append(el("p", notice || data.error, "sg-error"));
    if (!data.connected) {
      panel.append(el("p", "后台未连接"),
        button("连接执行后台", () => perform("SG_FF_CONNECT"), true));
      return;
    }
    if (!task) {
      panel.append(el("p", "选择一个 Task 节点或它下面的结论，再同步任务。"),
        button("同步任务", () => perform("SG_FF_SYNC")));
      for (const available of data.state?.tasks || []) {
        if (available.hidden || available.completed) continue;
        panel.append(button(available.title, () => {
          pinnedTask = available.node_id; render(true);
        }));
      }
      return;
    }
    panel.append(el("h3", task.title));
    if (task.project_view) {
      for (const material of task.project_view.materials || []) {
        const group = el("section", "", "sg-material");
        group.append(el("h4", `${material.source_task_title} · ${material.name}`));
        for (const step of material.actions || []) {
          group.append(el("p", step.question || step.action, step.completed ? "sg-done" : ""));
        }
        group.append(button("打开来源子任务", () => {
          pinnedTask = data.state.tasks.find(t => t.id === material.source_task_id)?.node_id || "";
          render(true);
        }));
        panel.append(group);
      }
      if (!task.project_view.materials?.length) panel.append(el("p", "子任务尚无已同步步骤", "sg-muted"));
      return;
    }
    // Only what the user acts on is shown: the current step and the unfinished list.
    // Model explanations (scope, basis, criteria, interpretation) stay out of the panel.
    const items = (task.plan?.materials || []).flatMap(g => g.actions || []);
    const doneCount = items.filter(s => s.completed).length;
    panel.append(el("p", task.completed ? "整项已完成" : `${doneCount} / ${items.length} 步`, "sg-muted"));
    if (data.pending?.some(p => p.nodeId === selected && p.conflict)) {
      const conflict = el("div", "", "sg-conflict");
      conflict.append(el("p", "两端同时修改了状态，已保留你的操作。"),
        button("采用后台状态", () => perform("SG_FF_CONFLICT", { keep: "server" })),
        button("采用我的操作", () => perform("SG_FF_CONFLICT", { keep: "local" })));
      panel.append(conflict);
    } else if (data.pending?.length) {
      panel.append(el("p", `${data.pending.length} 项待同步`, "sg-muted"));
    }
    if (execution.phase === "running" && execution.task_id !== task.id) {
      panel.append(el("p", `正在做：${execution.task_title}`, "sg-muted"));
    }
    const current = items.find(s => s.id === pickedStep && !s.completed) ||
      (execution.task_id === task.id && items.find(s => s.id === execution.step_id && !s.completed)) ||
      firstPending(task);
    const currentGroup = task.plan?.materials?.find(g => g.actions.some(s => s.id === current?.id));
    const planning = task.plan_status === "planning";
    if (planning) {
      const elapsed = task.job_started_at ? Math.max(0, Math.floor(Date.now() / 1000 - task.job_started_at)) : null;
      panel.append(el("p", elapsed === null ? "正在细拆…" : `正在细拆… ${elapsed} 秒`, "sg-muted"));
    }
    if (task.plan_error) panel.append(el("p", task.plan_error, "sg-error"));
    const act = (action, extra = {}) => perform("SG_FF_ACTION", {
      payload: { action, step_id: current?.id || "", ...extra },
    });
    if (!task.completed) {
      const now = el("div", "", "sg-current");
      now.append(el("h3", current?.question || current?.action || "开始做这件事"));
      const entry = link(currentGroup?.url);
      if (entry) now.append(entry);
      const controls = el("div", "", "sg-actions");
      if (execution.task_id === task.id && execution.phase === "running") {
        controls.append(button("暂停", () => act("pause")), button("结束", () => act("end")));
        if (execution.timer_seconds > 0) {
          const elapsed = Number(execution.elapsed_seconds || execution.active_seconds || 0) +
            Math.max(0, (Date.now() - Date.parse(execution.server_time || new Date().toISOString())) / 1000);
          const remaining = Math.max(0, execution.timer_seconds - Math.floor(elapsed));
          now.append(el("p", remaining ? `还剩 ${Math.ceil(remaining / 60)} 分钟` : "时间到", "sg-timer"));
        }
      } else controls.append(button(execution.task_id === task.id && ["paused", "pending_resume"].includes(execution.phase) ?
        "继续" : "开始", () => act("start"), true));
      if (current) {
        controls.append(button("完成", () => act("step_complete")),
          button("太难，拆小", () => perform("SG_FF_PLAN", { payload: { mode: "shrink", step_id: current.id } })));
      }
      now.append(controls);
      panel.append(now);
    }
    const stepRow = step => {
      const row = el("div", "", "sg-step");
      const box = el("input"); box.type = "checkbox"; box.checked = !!step.completed;
      box.setAttribute("aria-label", `完成：${step.action}`); box.disabled = busy;
      box.addEventListener("change", () => perform("SG_FF_ACTION", { payload: {
        action: box.checked ? "step_complete" : "step_reopen", step_id: step.id,
      } }));
      const label = button(step.question || step.action, () => { pickedStep = step.id; render(true); });
      if (step.id === current?.id) label.classList.add("sg-picked");
      row.append(box, label, el("span", `${step.minutes || 5} 分`, "sg-minutes"));
      row.addEventListener("contextmenu", event => {
        if (step.completed) return;
        event.preventDefault();
        pickedStep = step.id; render(true);
        const editor = panel.querySelector(".sg-edit");
        if (editor) { editor.closest(".sg-more").open = true; editor.open = true; editor.querySelector("textarea")?.focus(); }
      });
      return row;
    };
    for (const material of task.plan?.materials || []) {
      const pending = material.actions.filter(s => !s.completed);
      if (!pending.length) continue;
      const group = el("section", "", "sg-material");
      group.append(el("h4", material.name));
      for (const step of pending) group.append(stepRow(step));
      panel.append(group);
    }
    if (doneCount) {
      const finished = el("details", "", "sg-finished");
      finished.append(el("summary", `已完成 ${doneCount} 步`));
      for (const step of items.filter(s => s.completed)) finished.append(stepRow(step));
      panel.append(finished);
    }
    const more = el("details", "", "sg-more");
    more.append(el("summary", "更多"));
    if (current && !task.completed) {
      const edit = el("details", "", "sg-edit");
      edit.append(el("summary", "改当前这步"));
      const editKey = `${task.id}:${current.id}:edit`;
      const minutesKey = `${editKey}:minutes`;
      const field = el("textarea"); field.value = inputValues[editKey] ?? current.action;
      field.addEventListener("input", () => { inputValues[editKey] = field.value; });
      field.setAttribute("aria-label", "当前小步内容");
      field.maxLength = 1500;
      const durationLabel = el("label", "分钟");
      const duration = el("input");
      duration.type = "number"; duration.min = "1"; duration.max = "600";
      duration.value = inputValues[minutesKey] ?? String(current.minutes || 5);
      duration.addEventListener("input", () => { inputValues[minutesKey] = duration.value; });
      durationLabel.append(duration);
      edit.append(field, durationLabel, button("保存", async () => {
        if (!duration.reportValidity()) return;
        await act("step_edit", { text: field.value, minutes: Number(duration.value) });
        if (!notice && !data.error && !data.pending?.length) {
          delete inputValues[editKey]; delete inputValues[minutesKey]; render(true);
        }
      }));
      const timers = el("div", "", "sg-actions");
      timers.append(button("计时 2 分钟开始", () => act("start", { timer_seconds: 120 })),
        button("计时 25 分钟开始", () => act("start", { timer_seconds: 1500 })));
      more.append(edit, timers);
    }
    const revision = el("div", "", "sg-revision");
    const revisionLabel = el("label", "让 AI 重新拆");
    const direction = el("textarea");
    direction.rows = 2; direction.maxLength = 4000;
    direction.setAttribute("aria-label", "修改拆解方向");
    direction.placeholder = "想怎么改（可不填）";
    const draftKey = `${task.id}:revision`;
    direction.value = inputValues[draftKey] || "";
    direction.addEventListener("input", () => { inputValues[draftKey] = direction.value; });
    revisionLabel.append(direction);
    const revise = button(planning ? "正在拆…" : items.length ? "重新拆未完成部分" : "开始拆解", async () => {
      const instructions = direction.value.trim();
      await perform("SG_FF_PLAN", { payload: { mode: "plan", ...(instructions ? { instructions } : {}) } });
      if (instructions && !notice && !data.error && (inputValues[draftKey] || "").trim() === instructions) {
        inputValues[draftKey] = ""; render(true);
      }
    });
    revise.disabled = busy || planning;
    revision.append(revisionLabel, revise);
    if (planning) revision.append(button("刷新状态", () => perform("SG_FF_SYNC")));
    more.append(revision);
    for (const question of task.plan?.questions || []) {
      const label = el("label", question.question, "sg-question");
      const answer = el("textarea");
      answer.rows = 2; answer.value = inputValues[`${task.id}:${question.id}`] || task.answers?.[question.id] || "";
      answer.addEventListener("input", () => { inputValues[`${task.id}:${question.id}`] = answer.value; });
      label.append(answer); more.append(label);
    }
    if (task.plan?.questions?.length) more.append(button("用回答继续拆", () => {
      const answers = Object.fromEntries(task.plan.questions.map(q =>
        [q.id, inputValues[`${task.id}:${q.id}`] || task.answers?.[q.id] || "按合理默认；不确定的标待确认"]));
      return perform("SG_FF_PLAN", { payload: { answers } });
    }));
    const refs = el("details");
    refs.append(el("summary", "来源原文"));
    for (const node of task.nodes || []) for (const source of node.source_messages || []) {
      const detail = el("details");
      detail.append(el("summary", `${source.role === "assistant" ? "GPT 原回答" : "对话原文"}${source.truncated ? "（已截断）" : ""}`),
        el("p", source.text || "未包含正文"));
      refs.append(detail);
    }
    more.append(refs, button(task.completed ? "重新打开整项任务" : "整项任务已完成",
      () => perform("SG_FF_ACTION", { payload: { action: task.completed ? "reopen" : "complete" } })));
    panel.append(more);
  }
  const open = () => {
    panel.hidden = false;
    perform("SG_FF_SYNC");
  };
  document.addEventListener("sg-execution-open", event => {
    pinnedTask = event.detail?.nodeId || "";
    panel.hidden = false;
    void perform("SG_FF_SYNC").then(() => {
      const task = data.state?.tasks?.find(t => t.node_id === pinnedTask);
      if (event.detail?.plan && task && !task.project_view && !task.completed && task.plan_status !== "planning" &&
          !task.plan?.materials?.length) void perform("SG_FF_PLAN", { payload: { mode: "plan" } });
    });
  });
  // No countdown loop or model calls while idle. Poll only the visible surface.
  let lastPoll = 0;
  async function refreshStatus(force = false) {
    const cardsVisible = !!document.querySelector(".semantic-node[data-node-id], .mind-node[data-node-id]");
    if ((panel.hidden && !cardsVisible) || busy || document.hidden || document.visibilityState === "hidden") return;
    const planning = data.state?.tasks?.some(task => task.plan_status === "planning");
    if (!force && Date.now() - lastPoll < (planning ? 5000 : 15000)) return;
    lastPoll = Date.now();
    try {
      const result = await send({ type: "SG_FF_STATUS" });
      if (result?.ok) { data = result; render(); }
    } catch { /* Cached plan remains usable; retry next interval. */ }
  }
  setInterval(() => refreshStatus(), 5000);
  document.addEventListener("visibilitychange", () => { render(); void refreshStatus(true); });
  window.addEventListener("focus", () => refreshStatus(true));
  setInterval(() => { if (!document.hidden && !panel.hidden && !busy) render(); }, 1500);
  if (!options.send) {
    let cold, runtime, coldRevision = 0, runtimeRevision = 0;
    const accept = () => {
      const cfg = mergeFocusFlowConfig(cold, runtime);
      if (cfg?.state) {
        data = { connected: !!cfg.token, state: cfg.state, pending: cfg.pending, error: cfg.error };
        if (!document.hidden) updateBadges();
        if (!document.hidden && !panel.hidden && !busy) render();
      }
    };
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "local" || (!changes[FOCUSFLOW_KEY] && !changes[FOCUSFLOW_RUNTIME_KEY])) return;
      if (changes[FOCUSFLOW_KEY]) { coldRevision++; cold = changes[FOCUSFLOW_KEY].newValue; }
      if (changes[FOCUSFLOW_RUNTIME_KEY]) { runtimeRevision++; runtime = changes[FOCUSFLOW_RUNTIME_KEY].newValue; }
      accept();
    });
    const initialColdRevision = coldRevision, initialRuntimeRevision = runtimeRevision;
    chrome.storage.local.get([FOCUSFLOW_KEY, FOCUSFLOW_RUNTIME_KEY]).then(values => {
      if (coldRevision === initialColdRevision) cold = values[FOCUSFLOW_KEY];
      if (runtimeRevision === initialRuntimeRevision) runtime = values[FOCUSFLOW_RUNTIME_KEY];
      accept();
    });
  }
  new MutationObserver(changes => {
    if (changes.some(change => [...change.addedNodes].some(node => node.nodeType === 1 &&
        (node.matches?.(".semantic-node, .mind-node") || node.querySelector?.(".semantic-node, .mind-node"))))) {
      updateBadges();
    }
  }).observe(document.body, { childList: true, subtree: true });
  return { open, close: () => { panel.hidden = true; } };
}
