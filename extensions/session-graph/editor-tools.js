import { effectiveTitle, effectiveParentId, effectiveType, taskDependencyIds, isNodeHidden, createRelationCandidateValidator } from "./graph-core.js";
import { createTaskRelations } from "./task-relations.js";
import { normalizeReminder } from "./waiting-reminder-time.js";
import { createEditorSelector, containSelect } from "./editor-selector.js";
import { changedEditorFields, editorSnapshot, sameEditValue } from "./editor-contract.js";

export function createReminderField(value) {
  const element = document.createElement("div");
  element.className = "editor-reminder";
  const dateLabel = document.createElement("label"), timeLabel = document.createElement("label");
  const date = document.createElement("input"), time = document.createElement("input");
  date.type = "date"; date.ariaLabel = "提醒日期";
  time.type = "time"; time.ariaLabel = "提醒时间"; time.step = "60";
  dateLabel.append("提醒日期", date); timeLabel.append("本地时间", time);
  const clear = document.createElement("button");
  clear.type = "button"; clear.className = "reminder-clear"; clear.textContent = "×";
  clear.title = "清除提醒"; clear.ariaLabel = "清除提醒";
  const changed = () => { time.disabled = !date.value; if (!time.value) time.value = "09:00"; };
  const restore = value => {
    let normalized;
    try { normalized = normalizeReminder(value); } catch { normalized = null; }
    date.value = normalized?.slice(0, 10) || ""; time.value = normalized?.slice(11) || "09:00";
    changed();
  };
  clear.onclick = () => restore(null);
  date.onchange = changed;
  element.append(dateLabel, timeLabel, clear);
  restore(value);
  return { element, restore, value: () => date.value ? normalizeReminder(`${date.value}T${time.value || "09:00"}`) : null };
}

export function createLazyRelations(graph, node, parent, populateParents, options) {
  const element = document.createElement("div");
  element.className = "editor-relations";
  const current = effectiveParentId(node);
  if (current) {
    const option = document.createElement("option");
    option.value = current; option.textContent = graph.nodes[current] ? effectiveTitle(graph.nodes[current]) : current;
    parent.append(option); parent.value = current;
  }
  const getGraph = options.getGraph || (() => graph);
  const restoreParent = id => {
    if (id && ![...parent.options].some(option => option.value === id)) {
      const option = document.createElement("option");
      option.value = id; option.textContent = getGraph().nodes[id] ? effectiveTitle(getGraph().nodes[id]) : id;
      parent.append(option);
    }
    parent.value = id || "";
  };
  const picker = createEditorSelector({ label: "父节点", value: current || "",
    emptyLabel: "无父节点 / 根节点",
    selectedItem: id => {
      const target = getGraph().nodes[id];
      return { label: id ? target ? effectiveTitle(target) : id : "无父节点 / 根节点",
        disabled: id && (!target || isNodeHidden(target)) ? "已失效，可重新选择" : "" };
    },
    disabled: () => parent.disabled ? "此草稿不能选择父节点" : "",
    candidates: () => {
      const graph = getGraph(), draft = { type: options.type?.() || effectiveType(node), dependsOn: relations.value() };
      const reason = createRelationCandidateValidator(graph, node.id, draft, "parent");
      return [{ id: "", label: "无父节点 / 根节点",
        disabled: reason("") },
      ...Object.values(graph.nodes).filter(target => target.id !== node.id && !isNodeHidden(target)).map(target => ({
        id: target.id, label: effectiveTitle(target),
        detail: `${effectiveType(target)}${effectiveParentId(target) ? " · " + effectiveTitle(graph.nodes[effectiveParentId(target)]) : ""}`,
        disabled: reason(target.id),
      }))];
    },
    onChange: id => { restoreParent(id); parent.dispatchEvent(new Event("change", { bubbles: true })); },
  });
  parent.hidden = true; parent.tabIndex = -1;
  const relations = createTaskRelations(graph, node, { ...options, parent: () => parent.value });
  element.append(parent, picker.element, relations.element);
  return {
    element, value: relations.value,
    restoreParent(id) { restoreParent(id); picker.restore(id); },
    restore: relations.restore,
    refresh() { picker.refresh(); relations.refresh(); },
  };
}

export function enhanceEditor({ form, node, state, relations, read, restore, cancel, edits, waitingDraft }) {
  const baseline = structuredClone(state.editOriginal);
  const menus = [...form.querySelectorAll("select")].filter(select => !select.hidden).map(containSelect);
  for (const name of ["节点标题", "节点摘要"]) {
    const input = form.querySelector(`[aria-label="${name}"]`);
    const label = document.createElement("label"); label.className = "editor-text-field";
    const caption = document.createElement("span"); caption.textContent = name; caption.className = "editor-field-label";
    input.before(label); label.append(caption, input);
  }
  const actions = form.querySelector(".editor-actions");
  const save = actions.querySelector('[type="submit"]');
  const mergeRetry = document.createElement("button"); mergeRetry.type = "button";
  mergeRetry.className = "editor-merge-retry"; mergeRetry.hidden = true; save.before(mergeRetry);
  const body = document.createElement("div"); body.className = "editor-body";
  for (const child of [...form.children]) if (child !== actions) body.append(child);
  form.prepend(body);
  const error = document.createElement("p"); error.className = "editor-error"; error.setAttribute("role", "status");
  const conflictActions = document.createElement("div"); conflictActions.className = "editor-conflicts"; conflictActions.hidden = true;
  const discard = document.createElement("div"); discard.className = "editor-discard"; discard.hidden = true;
  const message = document.createElement("p"); message.textContent = "放弃未保存的修改？";
  const keep = document.createElement("button"); keep.type = "button"; keep.textContent = "继续编辑";
  const drop = document.createElement("button"); drop.type = "button"; drop.textContent = "放弃修改";
  keep.onclick = () => { discard.hidden = true; };
  drop.onclick = () => { form.dataset.discard = "true"; edits.discard?.(node.id); cancel(); };
  discard.append(message, keep, drop); body.append(discard);
  actions.before(error, conflictActions);
  let mergeBusy = false, statusKind = "";
  const syncSave = () => { save.disabled = mergeBusy || Boolean(form.dataset.sourceUnavailable) || statusKind === "pending"; };
  const dirty = () => {
    try { return Object.keys(changedEditorFields(read(), baseline)).length > 0; }
    catch { return true; }
  };
  form.sgDirty = dirty;
  form.sgCanCancel = () => {
    if (form.dataset.discard === "true") return true;
    if (mergeBusy) return false;
    const waitingOperation = form.sgWaitingOperation;
    if (edits.busy?.(node.id) || waitingOperation?.busy ||
        (waitingOperation?.unknown && !waitingOperation.result)) {
      error.textContent = "操作结果尚未确认，请先核对结果"; return false;
    }
    if (waitingOperation?.result) return true;
    if (!dirty()) return true;
    discard.hidden = false; discard.scrollIntoView({ block: "nearest" }); keep.focus({ preventScroll: true }); return false;
  };
  form.sgSetMergeBusy = value => {
    mergeBusy = value; form.dataset.mergeBusy = String(value);
    syncSave();
    if (value) conflictActions.hidden = true;
    else { mergeRetry.hidden = true; form.sgRefresh(); }
    for (const control of body.querySelectorAll("input,textarea,select,button,.priority-picker,.editor-selector"))
      if (!control.closest(".task-merge-section")) control.inert = value;
  };
  form.sgSetMergeStatus = (message, { kind = "error", retryLabel = "", retry = null } = {}) => {
    error.textContent = message; error.dataset.kind = statusKind = kind;
    mergeRetry.textContent = retryLabel; mergeRetry.hidden = !retry; mergeRetry.onclick = retry;
    syncSave();
  };
  form.sgDiscardDraftForMerge = () => {
    restore?.(baseline); edits.discard?.(node.id); discard.hidden = true;
    form.sgRefresh();
  };
  form.sgSetStatus = (message, kind = "error") => {
    error.textContent = message; error.dataset.kind = statusKind = kind;
    body.inert = ["pending", "unknown", "created"].includes(kind);
    syncSave();
    save.textContent = kind === "unknown" ? "核对保存结果" : kind === "created" ? "重试刷新" : "保存";
  };
  form.sgRefresh = () => {
    if (mergeBusy) return;
    menus.forEach(menu => menu.refresh()); relations.refresh();
    const latest = state.graph.nodes[node.id];
    if (!latest || isNodeHidden(latest)) {
      if (!waitingDraft) {
        form.dataset.sourceUnavailable = "true";
        error.textContent = "节点已删除或合并；草稿保留供查看，不能保存。";
        syncSave();
      }
      return;
    }
    if (waitingDraft) return;
    let current;
    try { current = read(); } catch { return; }
    const values = editorSnapshot(state.graph, latest);
    const conflicts = Object.keys(changedEditorFields(current, baseline)).filter(key =>
      !sameEditValue(values[key], baseline[key]) && !sameEditValue(values[key], current[key]));
    conflictActions.hidden = !conflicts.length;
    if (conflicts.length) {
      error.textContent = "其他页面修改了同一字段：" + conflicts.map(key =>
        `${key}（最新：${String(values[key] ?? "空").slice(0, 100)}）`).join("；");
      conflictActions.replaceChildren();
      const resolve = useLatest => {
        const next = { ...read() };
        for (const key of conflicts) {
          baseline[key] = structuredClone(values[key]); state.editOriginal[key] = structuredClone(values[key]);
          if (useLatest) next[key] = structuredClone(values[key]);
        }
        if (useLatest) restore?.(next);
        conflictActions.hidden = true; error.textContent = "";
      };
      const keepMine = document.createElement("button"); keepMine.type = "button"; keepMine.textContent = "保留我的字段值"; keepMine.onclick = () => resolve(false);
      const useLatest = document.createElement("button"); useLatest.type = "button"; useLatest.textContent = "使用最新字段值"; useLatest.onclick = () => resolve(true);
      conflictActions.append(keepMine, useLatest);
    }
  };
  form.addEventListener("change", () => { menus.forEach(menu => menu.refresh()); relations.refresh(); });
  form.addEventListener("submit", event => {
    if (form.dataset.sourceUnavailable || mergeBusy) {
      event.preventDefault(); event.stopImmediatePropagation();
      if (!mergeBusy) error.textContent = "节点已删除或合并，不能保存";
    }
  }, { capture: true });
  return form;
}

export async function saveWaitingDraft(form, request, current, created, node) {
  const operation = node.createOperation ||= { mutationId: crypto.randomUUID(), snapshot: current };
  if (operation.busy) return;
  operation.busy = true;
  form.sgSetStatus?.("正在保存…", "pending");
  try {
    if (!operation.result) {
      const draft = operation.snapshot;
      operation.result = await request("SG_CREATE_NODE", { type: node.type, title: draft.title, parentId: node.user.parentId,
        summary: draft.summary, status: draft.status, priority: draft.priority, locked: draft.locked,
        waitingReminder: draft.waitingReminder, waiting: node.user.waiting, mutationId: operation.mutationId });
    }
    try { await created(operation.result); }
    catch (error) { form.sgSetStatus?.(`任务已创建，刷新失败：${error.message}。再次保存仅重试读取。`, "created"); }
  } catch (error) {
    operation.unknown = error.code === "SG_REQUEST_TIMEOUT" || /disconnect|port closed|message port|context invalidated/i.test(error.message);
    form.sgSetStatus?.(operation.unknown ? "创建结果待确认；再次保存会先核对同一请求。" : `保存失败：${error.message}。草稿保留。`,
      operation.unknown ? "unknown" : "error");
    if (!operation.unknown) delete node.createOperation;
    else error.pendingResponse?.then(async result => {
      operation.result = result;
      try { await created(result); }
      catch (failure) { form.sgSetStatus?.(`任务已创建，刷新失败：${failure.message}`, "created"); }
    }).catch(() => {});
  } finally { operation.busy = false; }
}

// Reuses the existing form and optimistic-save contract without rendering a graph.
export function createQuickEditor({ state, nodeById, createEditor, cancel }) {
  let dialog, owner = null;
  const remove = () => { dialog?.remove(); dialog = null; };
  return {
    owns: id => owner === id,
    open(id) {
      if (state.editingNodeId && state.editingNodeId !== id) return false;
      owner = id; state.selectedNodeId = id; state.editingNodeId = id;
      this.sync();
      return true;
    },
    sync() {
      if (!owner) return false;
      if (state.editingNodeId && state.editingNodeId !== owner) {
        remove(); owner = null; return false;
      }
      if (state.editingNodeId !== owner) { remove(); owner = null; return false; }
      if (dialog?.isConnected) { dialog.querySelector("form")?.sgRefresh?.(); return true; }
      const node = nodeById(owner);
      if (!node) { remove(); owner = null; return false; }
      dialog = document.createElement("dialog");
      dialog.className = "quick-editor-dialog";
      dialog.dataset.nodeId = owner;
      const heading = document.createElement("h2"); heading.textContent = "编辑任务";
      const close = document.createElement("button"); close.type = "button";
      close.className = "quick-editor-close"; close.textContent = "×"; close.ariaLabel = "取消编辑"; close.title = "取消编辑";
      close.onclick = cancel;
      dialog.addEventListener("cancel", event => { event.preventDefault(); cancel(); });
      dialog.append(heading, close, createEditor(node));
      document.body.append(dialog); dialog.showModal();
      return true;
    },
    cancel() { const owned = Boolean(owner); remove(); owner = null; return owned; },
    reset() { remove(); owner = null; },
  };
}
