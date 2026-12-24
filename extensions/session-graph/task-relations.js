import { canHaveDependency, effectiveType, effectiveTitle, effectiveParentId, isNodeHidden, taskDependencyIds,
  blockingDependencies, createRelationCandidateValidator, mergeUserNodes } from "./graph-core.js";
import { createEditorSelector } from "./editor-selector.js";

export function createTaskRelations(graph, node, options) {
  const { request, merged, toast } = options;
  const getGraph = options.getGraph || (() => graph);
  const element = document.createElement("div"); element.className = "task-relations";
  const currentDraft = () => ({ type: options.type?.() || effectiveType(node),
    parentId: options.parent?.() ?? effectiveParentId(node), dependsOn: dependencies.value() });
  function candidates(kind) {
    const graph = getGraph(), draft = currentDraft();
    const reason = createRelationCandidateValidator(graph, node.id, kind === "merge" ? {} : draft, kind);
    return Object.values(graph.nodes).filter(target => {
      if (target.id === node.id || isNodeHidden(target)) return false;
      return kind === "dependency" ? canHaveDependency(effectiveType(target)) :
        effectiveType(target) === effectiveType(graph.nodes[node.id] || node);
    }).map(target => {
      const parent = graph.nodes[effectiveParentId(target)];
      return { id: target.id, label: effectiveTitle(target),
        detail: `${effectiveType(target)}${parent ? " · " + effectiveTitle(parent) : ""}`,
        disabled: reason(target.id) };
    });
  }
  const dependencies = createEditorSelector({ label: "前置任务", multiple: true,
    value: taskDependencyIds(graph, node.id), candidates: () => candidates("dependency"),
    selectedItem: id => {
      const target = getGraph().nodes[id];
      return { label: target ? effectiveTitle(target) : id,
        disabled: !target || isNodeHidden(target) ? "已失效，可移除" : "" };
    },
    disabled: () => canHaveDependency(options.type?.() || effectiveType(node)) ? "" : "只有任务或项目可设置前置任务",
    onChange: () => { element.dispatchEvent(new Event("change", { bubbles: true })); },
  });
  const blockers = document.createElement("p"); blockers.className = "task-dependency-status";
  const mergeSection = document.createElement("section"); mergeSection.className = "task-merge-section";
  const mergeHeading = document.createElement("h3"); mergeHeading.textContent = "合并任务";
  const target = createEditorSelector({ label: "合并目标", candidates: () => candidates("merge"), value: "",
    onChange: () => { merge.disabled = !target.value(); confirmation.hidden = true; } });
  const merge = document.createElement("button"); merge.type = "button"; merge.textContent = "合并…"; merge.disabled = true;
  const confirmation = document.createElement("div"); confirmation.className = "merge-confirmation"; confirmation.hidden = true;
  const impact = document.createElement("p");
  const outcome = document.createElement("p"); outcome.className = "editor-error"; outcome.setAttribute("role", "status");
  const confirm = document.createElement("button"); confirm.type = "button"; confirm.textContent = "确认合并"; confirm.className = "danger-quiet";
  const back = document.createElement("button"); back.type = "button"; back.textContent = "返回编辑";
  const discardDraft = document.createElement("button"); discardDraft.type = "button"; discardDraft.textContent = "放弃修改，查看合并确认"; discardDraft.hidden = true;
  discardDraft.onclick = () => {
    element.closest("form")?.sgDiscardDraftForMerge?.();
    discardDraft.hidden = true; merge.click();
  };
  let busy = false, committed = false, unknown = false, chosen = "", mutationId = "";
  back.onclick = () => { if (!busy && !unknown && !committed) confirmation.hidden = true; };
  merge.onclick = async () => {
    if (busy || committed) return;
    const form = element.closest("form");
    if (form?.sgDirty?.()) {
      outcome.textContent = "有未保存修改。请先保存，或明确放弃修改后再合并。";
      confirmation.hidden = false; impact.textContent = "";
      confirm.hidden = true; back.hidden = false; discardDraft.hidden = false; return;
    }
    const graph = getGraph(), destination = graph.nodes[target.value()], source = graph.nodes[node.id];
    try {
      mergeUserNodes(structuredClone(graph), node.id, target.value());
      chosen = target.value(); mutationId = crypto.randomUUID();
      const children = Object.values(graph.nodes).filter(child => !isNodeHidden(child) && effectiveParentId(child) === node.id).length;
      impact.textContent = `「${effectiveTitle(source)}」→「${effectiveTitle(destination)}」。保留目标自身标题、摘要、状态、优先级和提醒；源节点的这些字段不会复制。迁移 ${children} 个可见子节点，汇集来源与引用，重定向关系和绑定；源节点标记为已合并。`;
      outcome.textContent = ""; confirm.hidden = false; back.hidden = false; confirmation.hidden = false;
    } catch (error) { confirmation.hidden = false; impact.textContent = ""; outcome.textContent = error.message; confirm.hidden = true; }
  };
  function setOutcome(message, kind = "error", retryLabel = "") {
    outcome.textContent = message;
    element.closest("form")?.sgSetMergeStatus?.(message, {
      kind, retryLabel, retry: retryLabel ? () => confirm.click() : null,
    });
  }
  async function finish() {
    committed = true; unknown = false; confirm.textContent = "重试刷新"; back.hidden = true;
    setOutcome("已合并，正在刷新…", "pending");
    try { await merged(chosen); }
    catch (error) {
      setOutcome(`已合并，刷新失败：${error.message}`, "error", "重试刷新");
      toast(outcome.textContent, true);
    }
  }
  confirm.onclick = async () => {
    if (busy) return;
    busy = true; confirm.disabled = true; merge.disabled = true; target.element.inert = true;
    element.closest("form")?.sgSetMergeBusy?.(true);
    setOutcome(committed ? "已合并，正在刷新…" : unknown ? "正在核对合并结果…" : "正在合并…", "pending");
    try {
      if (committed) { await finish(); return; }
      if (unknown) {
        const result = await request("SG_GET_EDIT_RESULT", { mutationId, nodeId: node.id, targetNodeId: chosen });
        if (committed || result.committed) { await finish(); return; }
      } else mergeUserNodes(structuredClone(getGraph()), node.id, chosen);
      await request("SG_MERGE_NODE", { sourceNodeId: node.id, targetNodeId: chosen, mutationId });
      await finish();
    } catch (error) {
      if (committed) return;
      unknown = error.code === "SG_REQUEST_TIMEOUT" || /disconnect|port closed|message port|context invalidated/i.test(error.message);
      confirm.textContent = unknown ? "核对合并结果" : "重试合并";
      setOutcome(unknown ? "合并结果待确认；先核对源节点，再按同一请求重试。" : `合并未完成：${error.message}`,
        unknown ? "unknown" : "error", unknown ? "核对合并结果" : "");
      if (unknown) error.pendingResponse?.then(finish).catch(() => {});
    } finally {
      busy = false; confirm.disabled = false;
      if (!committed && !unknown) {
        merge.disabled = !target.value(); target.element.inert = false;
        element.closest("form")?.sgSetMergeBusy?.(false);
      }
    }
  };
  confirmation.append(impact, outcome, back, discardDraft, confirm);
  mergeSection.append(mergeHeading, target.element, merge, confirmation);
  element.append(dependencies.element, blockers, mergeSection);
  return {
    element, value: dependencies.value, restore: dependencies.restore,
    refresh() {
      if (busy || committed || unknown) return;
      const graph = getGraph(), list = graph.nodes[node.id] ? blockingDependencies(graph, graph.nodes[node.id]) : [];
      blockers.textContent = list.length ? "前置未完成：" + list.map(item => item.title).join("、") : "";
      dependencies.refresh(); target.refresh();
    },
  };
}
