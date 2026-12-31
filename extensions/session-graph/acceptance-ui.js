import { effectiveTitle, effectiveSummary, effectiveMessageRefs, effectiveParentId, effectiveType, isNodeHidden } from "./graph-core.js";
import { acceptanceChanges } from "./acceptance-core.js";

// Local extension of the existing light workbench: immediate state, honest
// saving/error feedback, persistent undo, and a searchable non-modal recovery list.
// 主面板不传 anchor：它的「完成历史」在 history-view.js，这里只管验收、撤销和状态条。
export function installAcceptanceUI({ state, anchor, request, render, notify, undoStack, reveal, isLive, ensureFullGraph, releaseFullGraph }) {
  const pending = new Map();
  let revision = 0;
  let operationId = 0;
  let confirmedOperationId = 0;
  const button = document.createElement("button");
  button.type = "button"; button.className = "sg-recovery-toggle"; button.textContent = "完成历史";
  anchor?.append(button);
  const status = document.createElement("div");
  status.className = "sg-acceptance-status"; status.hidden = true;
  const message = document.createElement("span");
  message.setAttribute("role", "status");
  const undoButton = document.createElement("button");
  undoButton.type = "button"; undoButton.textContent = "撤销验收";
  status.append(message, undoButton); document.body.append(status);
  let lastUndo = null;
  const draw = () => render();
  // The canvas caches by node-map identity. In-place user mutations used to
  // leave the old card visible until the background save/collapse completed.
  const applyUpdates = (graph, updates) => {
    let nodes = graph.nodes;
    for (const { nodeId, ...patch } of updates) {
      const node = nodes[nodeId];
      if (!node || Object.entries(patch).every(([key, value]) => Object.is(node.user?.[key], value))) continue;
      if (nodes === graph.nodes) nodes = { ...nodes };
      nodes[nodeId] = { ...node, user: { ...node.user, ...patch } };
    }
    return nodes === graph.nodes ? graph : { ...graph, nodes };
  };
  const overlay = graph => applyUpdates(graph,
    [...pending].map(([nodeId, accepted]) => ({ nodeId, accepted })));
  async function change(nodeIds, accepted, options = {}) {
    const changes = options.changes || acceptanceChanges(state.graph, nodeIds, accepted, Boolean(options.revealNodeId));
    if (!changes.length) return false;
    if (changes.some(item => pending.has(item.nodeId))) {
      notify("此节点正在保存，其他任务仍可继续验收"); return false;
    }
    const currentOperationId = ++operationId;
    revision += 1;
    // A history peek must not keep a branch the user just closed on screen.
    if (accepted) state.peekNodeId = null;
    const before = changes.map(({ nodeId }) => ({
      nodeId, accepted: state.graph.nodes[nodeId]?.user?.accepted === true
    }));
    for (const item of changes) pending.set(item.nodeId, item.accepted);
    state.graph = overlay(state.graph);
    status.hidden = false; undoButton.disabled = true;
    message.textContent = `${accepted ? "已验收" : "已恢复"} · 正在保存…`;
    draw();
    try {
      let response;
      try {
        // Always send the exact change list: sg-core applies `changes` as given (it has no cascade of its own).
        response = await request("SG_SET_ACCEPTANCE", {
          changes,
          ...(options.revealNodeId ? { revealNodeId: options.revealNodeId } : {})
        });
      } catch (error) {
        if (error.code !== "SG_REQUEST_TIMEOUT" || !error.pendingResponse) throw error;
        // sendMessage is still running: a deadline is not a storage failure.
        // Keep the optimistic state and use the original acknowledgement.
        message.textContent = "后台仍在保存，其他任务可继续验收…";
        response = await error.pendingResponse;
      }
      // sg-core (since 11-19) answers {ok} only; the old background answered {updates, undo, collapsed, ...}.
      // A missing list is not a failure: what was saved is exactly what was sent.
      const updates = Array.isArray(response?.updates) ? response.updates : changes.map(({ nodeId, accepted: value }) => ({ nodeId, accepted: value }));
      state.graph = overlay(applyUpdates(state.graph, updates));
      if (currentOperationId >= confirmedOperationId) {
        confirmedOperationId = currentOperationId;
        if (Array.isArray(response?.collapsed)) state.collapsed = new Set(response.collapsed);
        if (Array.isArray(response?.autoCollapsed)) state.autoCollapsed = new Set(response.autoCollapsed);
        if (response.focusNodeId) state.graph = {
          ...state.graph, view: { ...state.graph.view, userFocusNodeId: response.focusNodeId }
        };
      }
      if (!options.undoing) {
        const entry = { kind: "acceptance", changes: Array.isArray(response?.undo) ? response.undo : before, nodeId: nodeIds[0], operationId: currentOperationId };
        if (!lastUndo || currentOperationId > lastUndo.operationId) lastUndo = entry;
        const later = undoStack.findIndex(item => item.kind === "acceptance" && item.operationId > currentOperationId);
        if (later < 0) undoStack.push(entry); else undoStack.splice(later, 0, entry);
        if (undoStack.length > 30) undoStack.shift();
      } else {
        lastUndo = null;
      }
      message.textContent = options.undoing ? "验收操作已撤销" : accepted ? "已验收，可撤销" : "已恢复到未验收";
      undoButton.disabled = !lastUndo;
      return true;
    } catch (error) {
      state.graph = applyUpdates(state.graph, before);
      message.textContent = `保存失败，已回退：${error.message}`;
      undoButton.disabled = !lastUndo;
      notify(message.textContent, true);
      return false;
    } finally {
      for (const item of changes) pending.delete(item.nodeId);
      revision += 1;
      if (pending.size) message.textContent = `${pending.size} 个节点正在保存，其他任务可继续验收…`;
      undoButton.disabled = pending.size > 0 || !lastUndo;
      draw();
      if (panel && !panel.hidden) renderResults();
    }
  }
  async function undo(entry = lastUndo) {
    if (!entry || pending.size) return false;
    const ok = await change(entry.changes.map(c => c.nodeId), false, {
      changes: entry.changes, undoing: true
    });
    if (ok) {
      const index = undoStack.indexOf(entry);
      if (index >= 0) undoStack.splice(index, 1);
    }
    return ok;
  }
  undoButton.addEventListener("click", () => undo());

  let panel, search, scope, results;
  const closeRecovery = () => {
    panel.hidden = true;
    results.replaceChildren();
    releaseFullGraph?.();
    button.focus();
  };
  // Built once per render: scanning every binding for every ancestor of every
  // closed node froze the page for seconds on large graphs.
  function boundConversations() {
    const byNode = new Map();
    for (const [id, binding] of Object.entries(state.graph.bindings || {})) {
      for (const nodeId of [binding.projectId, binding.taskId, binding.branchId]) {
        if (!nodeId) continue;
        if (!byNode.has(nodeId)) byNode.set(nodeId, []);
        byNode.get(nodeId).push(id);
      }
    }
    return byNode;
  }
  function sourceIds(node, byNode = boundConversations()) {
    const ids = new Set();
    const seen = new Set();
    while (node && !seen.has(node.id)) {
      seen.add(node.id);
      for (const ref of effectiveMessageRefs(node)) ids.add(ref.conversationId);
      for (const id of byNode.get(node.id) || []) ids.add(id);
      node = state.graph.nodes[effectiveParentId(node)];
    }
    return [...ids];
  }
  // Done from the overlay marks a task resolved without accepting it; both are
  // closed for the user and both can be reopened here.
  const closed = node => node.user?.accepted ||
    (["Task", "Project"].includes(effectiveType(node)) && node.user?.status === "resolved");
  function acceptedOwner(node, cache = new Map()) {
    const path = [];
    let owner = null;
    while (node && !path.includes(node)) {
      if (cache.has(node.id)) { owner = cache.get(node.id); break; }
      if (closed(node)) { owner = node; break; }
      path.push(node); node = state.graph.nodes[effectiveParentId(node)];
    }
    for (const step of path) cache.set(step.id, owner);
    return owner;
  }
  function renderResults() {
    if (!results) return;
    results.replaceChildren();
    const query = search.value.trim().toLocaleLowerCase();
    const open = new Set(Object.values(state.graph.tabToConversation || {}));
    open.add("ctg-inbox");
    const entries = [], owners = new Map(), byNode = boundConversations();
    for (const node of Object.values(state.graph.nodes)) {
      if (isNodeHidden(node)) continue;
      // A search also finds unfinished tasks whose chat or agent is closed;
      // those never load into the everyday view.
      const owner = acceptedOwner(node, owners) ||
        (query && effectiveType(node) === "Task" && isLive && !isLive(node.id) ? node : null);
      if (!owner || (!query && owner.id !== node.id)) continue;
      const ids = sourceIds(node, byNode);
      const titles = ids.map(id => id === "ctg-inbox" ? "Inbox" : state.conversations[id]?.title || id);
      if (scope.value === "open" && !ids.some(id => open.has(id))) continue;
      if (!["all", "open"].includes(scope.value) && !ids.includes(scope.value)) continue;
      const haystack = [effectiveTitle(node), effectiveSummary(node), ...titles].join(" ").toLocaleLowerCase();
      if (query && !haystack.includes(query)) continue;
      entries.push({ node, owner, ids, titles });
    }
    entries.sort((a, b) => (b.owner.user?.acceptedAt || b.owner.user?.updatedAt || 0) -
      (a.owner.user?.acceptedAt || a.owner.user?.updatedAt || 0));
    if (!entries.length) {
      const empty = document.createElement("p");
      empty.textContent = "没有匹配项。可切到所有对话，或搜索节点内容、对话名称。";
      results.append(empty);
    }
    for (const { node, owner, ids, titles } of entries.slice(0, 80)) {
      const row = document.createElement("article");
      row.className = "sg-recovery-row"; row.dataset.recoverNodeId = node.id;
      const heading = document.createElement("h3"); heading.textContent = effectiveTitle(node);
      const meta = document.createElement("p");
      meta.textContent = titles.join(" · ") || "手动节点";
      if (owner.id !== node.id) meta.textContent += ` · 随「${effectiveTitle(owner)}」关闭`;
      if (!closed(owner)) meta.textContent += " · 未完成，来源已关闭";
      const when = owner.user?.acceptedAt || owner.user?.updatedAt;
      if (when) meta.textContent += ` · ${new Date(when).toLocaleString("zh-CN", { hour12: false })}`;
      const restore = document.createElement("button"); restore.type = "button";
      if (!closed(owner)) {
        restore.textContent = "定位";
        restore.addEventListener("click", async () => {
          panel.hidden = true; results.replaceChildren();
          await reveal?.(node.id);
          releaseFullGraph?.({ keepSelection: true });
        });
        row.append(heading, meta, restore); results.append(row);
        continue;
      }
      const closedSource = ids.find(id => id !== "ctg-inbox" && !open.has(id));
      restore.textContent = closedSource && !ids.some(id => open.has(id)) ? "撤销验收并打开来源" : "撤销验收并定位";
      restore.disabled = pending.has(node.id) || pending.has(owner.id);
      restore.addEventListener("click", async () => {
        restore.disabled = true;
        const ok = await change([node.id], false, { revealNodeId: node.id });
        if (!ok) return;
        panel.hidden = true; results.replaceChildren();
        if (closedSource && !ids.some(id => open.has(id))) {
          try { await request("SG_OPEN_EVIDENCE", { conversationId: closedSource }); }
          catch (error) { notify(`已恢复；来源暂未打开：${error.message}`, true); }
        }
        await reveal?.(node.id);
        releaseFullGraph?.({ keepSelection: true });
      });
      row.append(heading, meta, restore); results.append(row);
    }
    if (entries.length > 80) {
      const more = document.createElement("p"); more.textContent = `共 ${entries.length} 项，请输入更多关键词缩小范围。`;
      results.append(more);
    }
  }
  function openRecovery(query = "") {
    if (!panel) {
      panel = document.createElement("section"); panel.className = "sg-recovery-panel";
      panel.setAttribute("aria-label", "找回已验收节点");
      const head = document.createElement("header");
      const title = document.createElement("h2"); title.textContent = "完成历史";
      const close = document.createElement("button"); close.type = "button"; close.textContent = "关闭";
      close.onclick = closeRecovery;
      head.append(title, close);
      const label = document.createElement("label"); label.textContent = "搜索节点内容或对话名称";
      search = document.createElement("input"); search.type = "search";
      search.placeholder = "输入关键词"; search.setAttribute("aria-label", label.textContent);
      label.append(search);
      scope = document.createElement("select"); scope.setAttribute("aria-label", "找回范围");
      results = document.createElement("div"); results.className = "sg-recovery-results";
      panel.append(head, label, scope, results); document.body.append(panel);
      let timer;
      search.addEventListener("input", event => {
        if (event.isComposing) return;
        clearTimeout(timer); timer = setTimeout(renderResults, 150);
      });
      search.addEventListener("compositionend", () => { clearTimeout(timer); timer = setTimeout(renderResults, 150); }); scope.addEventListener("change", renderResults);
      panel.addEventListener("keydown", event => {
        event.stopPropagation();
        if (event.key === "Escape") closeRecovery();
      });
    }
    scope.replaceChildren();
    for (const [value, title] of [["open", "当前打开对话与 Inbox"], ["all", "所有对话"],
      ...Object.entries(state.conversations).map(([id, row]) => [id, row.title || id])]) {
      const option = document.createElement("option"); option.value = value; option.textContent = title;
      scope.append(option);
    }
    scope.value = "all";
    if (typeof query === "string") search.value = query;
    panel.hidden = false; renderResults(); search.focus();
    // The everyday view holds only live work; fetch the rest before searching it.
    ensureFullGraph?.().then(() => { if (!panel.hidden) renderResults(); });
  }
  button.addEventListener("click", () => openRecovery());
  return { change, undo, overlay,
    refresh: () => { if (panel && !panel.hidden) renderResults(); },
    get busy() { return pending.size > 0; }, get revision() { return revision; },
    get searching() { return Boolean(panel && !panel.hidden); } };
}
