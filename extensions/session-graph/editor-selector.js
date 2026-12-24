export const SELECTOR_BATCH = 50;
let selectorSequence = 0;

export function filterCandidates(candidates, query) {
  const needle = String(query || "").trim().toLocaleLowerCase();
  return needle ? candidates.filter(item =>
    `${item.label} ${item.detail || ""} ${item.id}`.toLocaleLowerCase().includes(needle)) : candidates;
}

export function createEditorSelector({ label, multiple = false, searchable = true,
  candidates, value = multiple ? [] : "", onChange = () => {}, disabled = () => "",
  selectedItem = id => ({ label: id }), emptyLabel = "选择" }) {
  const element = document.createElement("div"); element.className = "editor-selector";
  const caption = document.createElement("span"); caption.className = "editor-field-label"; caption.textContent = label;
  const trigger = document.createElement("button"); trigger.type = "button"; trigger.className = "selector-trigger";
  trigger.ariaLabel = label; trigger.setAttribute("aria-expanded", "false");
  const panel = document.createElement("div"); panel.className = "selector-panel"; panel.hidden = true;
  const selectedRows = document.createElement("div"); selectedRows.className = "selector-selected";
  const search = document.createElement("input"); search.type = "search"; search.ariaLabel = `搜索${label}`; search.placeholder = "搜索";
  const status = document.createElement("p"); status.className = "selector-status"; status.setAttribute("role", "status");
  const list = document.createElement("div"); list.className = "selector-list"; list.setAttribute("role", "listbox");
  list.id = `sg-editor-selector-${++selectorSequence}`;
  trigger.setAttribute("aria-controls", list.id); trigger.setAttribute("aria-haspopup", "listbox");
  search.setAttribute("aria-controls", list.id);
  list.ariaLabel = label + "候选"; if (multiple) list.setAttribute("aria-multiselectable", "true");
  const more = document.createElement("button"); more.type = "button"; more.textContent = "加载更多"; more.className = "selector-more";
  const retry = document.createElement("button"); retry.type = "button"; retry.textContent = "重试加载"; retry.hidden = true;
  if (searchable) panel.append(search);
  panel.append(status, retry, list, more); element.append(caption, trigger, selectedRows, panel);
  let selected = new Set(multiple ? value : [value]), all = null, filtered = [], limit = SELECTOR_BATCH;
  let generation = 0, loading = false, error = "", active = 0;
  const values = () => multiple ? [...selected] : [...selected][0] || "";
  function summary() {
    const names = [...selected].map(id => {
      const item = selectedItem(id) || all?.find(item => item.id === id);
      return `${item?.label || id || emptyLabel}${!multiple && item?.disabled ? " · " + item.disabled : ""}`;
    });
    trigger.textContent = multiple ? `已选 ${selected.size} 项` : names[0] || emptyLabel;
    selectedRows.replaceChildren();
    if (multiple) for (const id of [...selected].slice(0, 20)) {
      const item = all?.find(item => item.id === id) || selectedItem(id);
      const row = document.createElement("div"); row.className = "selector-selected-row";
      const text = document.createElement("span"); text.textContent = `${item?.label || id}${item?.disabled ? " · " + item.disabled : ""}`;
      const remove = document.createElement("button"); remove.type = "button"; remove.textContent = "×";
      remove.ariaLabel = `移除前置任务 ${item?.label || id}`; remove.title = remove.ariaLabel;
      remove.onclick = () => { selected.delete(id); onChange(values()); summary(); render(); trigger.focus({ preventScroll: true }); };
      row.append(text, remove); selectedRows.append(row);
    }
    const reason = disabled();
    trigger.disabled = Boolean(reason); trigger.title = reason || label;
    element.dataset.disabledReason = reason;
  }
  function choose(item) {
    if (item.disabled && !selected.has(item.id)) return;
    if (multiple) {
      if (selected.has(item.id)) selected.delete(item.id); else selected.add(item.id);
    } else { selected = new Set([item.id]); close(); }
    onChange(values()); summary(); render();
  }
  function render() {
    if (!all) { summary(); return; }
    filtered = filterCandidates(all, search.value); list.replaceChildren();
    const visible = filtered.slice(0, limit);
    visible.forEach((item, index) => {
      const row = document.createElement("button"); row.type = "button"; row.className = "selector-option";
      row.setAttribute("role", "option"); row.setAttribute("aria-selected", String(selected.has(item.id)));
      row.dataset.value = item.id; row.tabIndex = index === active ? 0 : -1;
      row.setAttribute("aria-disabled", String(Boolean(item.disabled && !selected.has(item.id))));
      const name = document.createElement("span"); name.textContent = item.label;
      const detail = document.createElement("small"); detail.textContent = item.disabled || item.detail || "";
      row.append(name, detail); row.onclick = () => { active = index; choose(item); };
      list.append(row);
    });
    more.hidden = limit >= filtered.length;
    status.textContent = error || (loading ? "加载中…" :
      !all.length ? "暂无可选项" : !filtered.length ? "没有匹配项" : `${filtered.length} 个候选`);
    summary();
  }
  async function refresh() {
    summary();
    if (panel.hidden) { all = null; return; }
    const revision = ++generation;
    loading = true; error = ""; retry.hidden = true; status.textContent = "加载中…";
    try {
      const items = await candidates();
      if (revision !== generation) return;
      all = [...items];
      for (const id of selected) if (!all.some(item => item.id === id))
        all.unshift({ id, label: id || "无父节点 / 根节点", disabled: "已选关系已失效；可移除" });
    } catch (failure) {
      if (revision !== generation) return;
      error = `候选加载失败：${failure.message}`; all = []; retry.hidden = false;
    } finally { if (revision === generation) { loading = false; render(); } }
  }
  function revealPanel() {
    const body = element.closest(".editor-body");
    if (!body) return;
    const top = body.getBoundingClientRect().top + body.clientTop;
    const bottom = top + body.clientHeight, bounds = panel.getBoundingClientRect();
    // Scroll only the form body, never an outer dialog or document.
    const delta = bounds.top < top || bounds.height > body.clientHeight ?
      bounds.top - top : Math.max(0, bounds.bottom - bottom);
    if (delta) body.scrollTop += delta;
  }
  function close() { panel.hidden = true; trigger.setAttribute("aria-expanded", "false"); }
  trigger.onclick = async () => {
    if (!panel.hidden) { close(); return; }
    panel.hidden = false; trigger.setAttribute("aria-expanded", "true"); limit = SELECTOR_BATCH;
    await refresh();
    if (panel.hidden) return;
    revealPanel();
    (searchable ? search : list.firstElementChild)?.focus({ preventScroll: true });
  };
  search.oninput = () => { active = 0; limit = SELECTOR_BATCH; render(); };
  retry.onclick = refresh;
  more.onclick = () => { limit += SELECTOR_BATCH; render(); };
  list.addEventListener("scroll", () => {
    if (list.scrollTop + list.clientHeight >= list.scrollHeight - 24 && limit < filtered.length) {
      limit += SELECTOR_BATCH; render();
    }
  });
  panel.addEventListener("keydown", event => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape") {
      event.preventDefault(); event.stopPropagation(); close(); trigger.focus({ preventScroll: true }); return;
    }
    if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
      event.preventDefault(); event.stopPropagation();
      active = event.key === "Home" ? 0 : event.key === "End" ? filtered.length - 1 :
        Math.max(0, Math.min(filtered.length - 1, active + (event.key === "ArrowDown" ? 1 : -1)));
      limit = Math.max(limit, Math.ceil((active + 1) / SELECTOR_BATCH) * SELECTOR_BATCH);
      render(); list.children[active]?.focus({ preventScroll: false });
    } else if (event.key === "Enter" && event.target === search) {
      event.preventDefault(); event.stopPropagation(); if (filtered[active]) choose(filtered[active]);
    } else if (event.key === " " && event.target.closest(".selector-option")) {
      event.preventDefault(); event.stopPropagation(); if (filtered[active]) choose(filtered[active]);
    }
  });
  summary();
  return { element, value: values, refresh, close,
    restore(next) { selected = new Set(multiple ? next || [] : [next || ""]); summary(); render(); },
    isOpen: () => !panel.hidden };
}

// Preserve select value/change callers without exposing a platform popup.
export function containSelect(select) {
  const selector = createEditorSelector({ label: select.ariaLabel || "选择",
    searchable: false, value: select.value, disabled: () => select.disabled ? "此字段不可更改" : "",
    selectedItem: id => ({ label: [...select.options].find(option => option.value === id)?.textContent || id }),
    candidates: () => [...select.options].map(option => ({ id: option.value, label: option.textContent, disabled: option.disabled ? "不可选" : "" })),
    onChange: value => { select.value = value; select.dispatchEvent(new Event("change", { bubbles: true })); },
  });
  select.hidden = true; select.tabIndex = -1; select.after(selector.element);
  select.addEventListener("change", () => selector.restore(select.value));
  return { ...selector, refresh() { selector.restore(select.value); return selector.refresh(); } };
}
