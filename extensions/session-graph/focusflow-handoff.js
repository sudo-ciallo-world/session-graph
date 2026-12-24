import {
  effectiveType, effectiveParentId, effectiveTitle, effectiveSummary,
  effectiveStatus, effectiveMessageRefs, isNodeHidden,
} from "./graph-core.js";
import { installGraphExecution } from "./focusflow-execution.js";
import { fitFocusFlowPayload } from "./focusflow-budget.js";

const ORIGIN = "http://127.0.0.1:5174";
const CLOSED_STATUSES = new Set(["resolved", "parked", "done"]);
const MAX_OPEN_NODES = 60;
const MAX_CLOSED_NODES = 20;

export function focusFlowChildren(graph) {
  const children = new Map();
  for (const node of Object.values(graph?.nodes || {})) {
    if (isNodeHidden(node)) continue;
    const parent = effectiveParentId(node);
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(node);
  }
  return children;
}

export function buildFocusFlowContext(graph, selectedId, children = focusFlowChildren(graph)) {
  let task = graph?.nodes?.[selectedId || graph?.now?.activeTaskId];
  const ancestors = new Set();
  while (
    task &&
    !["Task", "Project"].includes(effectiveType(task)) &&
    !ancestors.has(task.id)
  ) {
    ancestors.add(task.id);
    task = graph.nodes[effectiveParentId(task)];
  }
  if (!task || !["Task", "Project"].includes(effectiveType(task))) {
    throw new Error("请先选中一个项目、任务或它们下面的节点");
  }
  const rootType = effectiveType(task);
  const collected = [];
  const queue = [task];
  const seen = new Set();
  let open = 0, closed = 0;
  // Finished or parked branches go out as bare "done" markers: their chats and
  // descendants must not steer a new breakdown, and must not use up the room
  // the unfinished branches need.
  while (queue.length) {
    const node = queue.shift();
    if (seen.has(node.id)) continue;
    seen.add(node.id);
    if (
      rootType === "Task" &&
      node.id !== task.id &&
      effectiveType(node) === "Task"
    ) {
      continue;
    }
    const status = node.user?.accepted ? "resolved" : effectiveStatus(node);
    const done = node.id !== task.id && CLOSED_STATUSES.has(status);
    if (done ? closed >= MAX_CLOSED_NODES : open >= MAX_OPEN_NODES) continue;
    done ? closed++ : open++;
    collected.push({
      id: node.id, type: effectiveType(node), title: effectiveTitle(node).slice(0, 300),
      summary: effectiveSummary(node).slice(0, 600), status, parent_id: effectiveParentId(node) || "",
      message_refs: done ? [] : effectiveMessageRefs(node),
    });
    if (!done || (status !== "parked" && ["Question", "Decision", "Conclusion"].includes(effectiveType(node)))) {
      queue.push(...(children.get(node.id) || []));
    }
  }
  const parents = [];
  let parent = graph.nodes[effectiveParentId(task)];
  const parentIds = new Set([task.id]);
  while (parent && parents.length < 4 && !parentIds.has(parent.id)) {
    parentIds.add(parent.id);
    if (["Project", "Goal"].includes(effectiveType(parent))) {
      parents.push({ id: parent.id, type: effectiveType(parent), title: effectiveTitle(parent).slice(0, 300),
        summary: effectiveSummary(parent).slice(0, 600) });
    }
    parent = graph.nodes[effectiveParentId(parent)];
  }
  const context = {
    source: "session_graph", version: 2, task_id: task.id,
    title: effectiveTitle(task).slice(0, 300),
    summary: effectiveSummary(task).slice(0, 1200),
    nodes: collected, parents, captured_at: new Date().toISOString(),
  };
  return fitFocusFlowPayload(context);
}

export function installFocusFlowHandoff(getState, container) {
  return installGraphExecution(getState, container);
}

// Kept for explicit rollback; the ordinary toolbar no longer opens another app.
export function installLegacyFocusFlowHandoff(getState, container) {
  if (!container) return;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "toolbar-button";
  button.textContent = "带到 Focus Flow";
  button.title = "仅发送所选任务上下文；在 Focus Flow 确认关联，不同步完成状态";
  button.addEventListener("click", async () => {
    try {
      const state = getState();
      const context = buildFocusFlowContext(state.graph, state.selectedNodeId);
      // Existing optional permission; Chrome asks the user on first use.
      const granted = await chrome.permissions.request({ origins: ["http://127.0.0.1/*"] });
      if (!granted) throw new Error("未授权访问本机 Focus Flow");
      button.disabled = true;
      const tabs = await chrome.tabs.query({});
      const existing = tabs.find((tab) => {
        try { return new URL(tab.url).origin === ORIGIN; } catch { return false; }
      });
      const tab = existing || await chrome.tabs.create({ url: `${ORIGIN}/stitch/execution.html` });
      if (existing) await chrome.tabs.update(tab.id, { active: true });
      if (tab.status !== "complete") await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => { chrome.tabs.onUpdated.removeListener(listener); reject(new Error("Focus Flow 打开超时")); }, 15000);
        function listener(id, change) {
          if (id === tab.id && change.status === "complete") {
            clearTimeout(timeout); chrome.tabs.onUpdated.removeListener(listener); resolve();
          }
        }
        chrome.tabs.onUpdated.addListener(listener);
      });
      const results = await chrome.scripting.executeScript({
        target: { tabId: tab.id, allFrames: true },
        world: "MAIN",
        func: async (data, origin) => {
          if (location.origin !== origin) return false;
          for (let attempt = 0; attempt < 20; attempt++) {
            if (window.FocusFlowGraphHandoffReady) {
              window.postMessage({ type: "FOCUSFLOW_GRAPH_CONTEXT", context: data }, origin);
              return true;
            }
            await new Promise(resolve => setTimeout(resolve, 250));
          }
          return false;
        },
        args: [context, ORIGIN],
      });
      if (!results.some(result => result.result)) throw new Error("请先打开 Focus Flow 执行页并登录，再重试");
      button.textContent = "已发送，请在 Focus Flow 确认";
    } catch (error) {
      button.textContent = error.message || "交接失败，点击重试";
    } finally {
      button.disabled = false;
    }
  });
  container.appendChild(button);
}
