import {
  ESTIMATE_MINUTE_BUCKETS,
  NODE_STATUSES,
  NODE_TYPES,
  activeNowIds,
  conversationBranch,
  effectiveFocusNodeId,
  effectiveMessageRefs,
  effectiveOrder,
  effectiveParentId,
  effectiveStatus,
  effectiveSummary,
  effectiveTitle,
  effectiveType,
  effectiveUserPriority,
  isNodeHidden,
  isNodeInFocusScope,
  isNodeWaiting,
  patchUserNode,
  waitingTaskNodes,
  openConversationNodeIds
} from "./graph-core.js";
import { installReplyChecks } from "./reply-checks.js";
import { nodeFocusTarget } from "./agent-focus.js";
import { createAgentFocusButton } from "./agent-focus-ui.js";
import { nodeWebFocus } from "./web-focus.js";
import { createWebFocusButton } from "./web-focus-ui.js";
import { createOptimisticEdits } from "./optimistic-edits.js";
import { liveConversationId } from "./tab-presence.js";
import { agentViewerConversationId, sourceSyncLabel } from "./conversation-presence.js";
import { agentTaskStatusLabel } from "./herdr-source.js";
import { createReminderField, createLazyRelations, createQuickEditor, enhanceEditor, saveWaitingDraft } from "./editor-tools.js";
import { reminderLabel, reminderTime } from "./waiting-reminder-time.js";
import { createPriorityPicker, priorityBadge } from "./priority-picker.js";
import { completeTaskReward } from "./complete-task-reward.js";
import { shareGraphTree, graphTreeIdentity } from "./graph-render-cache.js";
import { installVikunjaStatus } from "./vikunja-status.js";
installVikunjaStatus(document.querySelector("#focus-tree"));

const COLLAPSED_KEY = "ctg:ui:collapsed:v1";
const AUTOCOLLAPSED_KEY = "ctg:ui:autocollapsed:v1";
const EXPANDED_TASKS_KEY = "ctg:ui:expanded-tasks:v1";
const SVG_NS = "http://www.w3.org/2000/svg";
const embedded = window.top !== window && new URLSearchParams(location.search).has("embedded");
const parentOrigin = location.ancestorOrigins?.[0];
function notifyParent(type) {
  if (embedded && ["https://chatgpt.com", "https://chat.openai.com", "https://claude.ai"].includes(parentOrigin)) {
    window.parent.postMessage({ type }, parentOrigin);
  }
}

const state = {
  graph: null,
  conversations: {},
  collapsed: new Set(),
  autoCollapsed: new Set(),
  expandedTasks: new Set(),
  selectedNodeId: null,
  editingNodeId: null,
  editOriginal: null,
  dragNodeId: null,
  dropTarget: null,
  branchChoice: new Map(),
  branchOffset: new Map(),
  visibleNodeIds: [],
  lastFocusNodeId: null,
  waitingBusy: new Set(),
  newWaitingDraft: null,
  agentTaskDetails: new Map(),
  agentTaskDetailsPending: new Set()
};
let branchView = "focus";
let pageConversationId = null;
let pageContextGeneration = 0;

const undoStack = [];
const edits = createOptimisticEdits({ state, render: renderEditedState, request, toast: showToast });
const quickEditor = createQuickEditor({ state, nodeById, createEditor, cancel: cancelEdit });
function renderEditedState() {
  if (quickEditor.sync()) { renderHeader(); renderWaitingList(); }
  else render();
}
function isCollapsed(nodeId) {
  const node = state.graph?.nodes?.[nodeId];
  return state.collapsed.has(nodeId) || state.autoCollapsed.has(nodeId) ||
    (effectiveType(node || {}) === "Task" && !state.expandedTasks.has(nodeId));
}

function isAgentTaskNode(node) {
  return node?.source?.createdBy === "herdr" ||
    effectiveMessageRefs(node || {}).some(ref => ref.conversationId.startsWith("herdr:"));
}

function paintAgentTaskDetails(nodeId) {
  const article = document.querySelector(
    `.semantic-node[data-node-id="${CSS.escape(nodeId)}"]`
  );
  const section = article?.querySelector(".agent-task-details");
  if (!section) return;
  const body = section.querySelector(".agent-task-body");
  const retry = section.querySelector(".agent-task-retry");
  const entry = state.agentTaskDetails.get(nodeId);
  retry.hidden = entry?.state !== "error";
  if (entry?.state === "loaded") body.textContent = entry.text || "Agent 尚未发送任务内容。";
  else if (entry?.state === "loading") body.textContent = "正在读取 Agent 任务内容…";
  else if (entry?.state === "error") body.textContent = "任务内容读取失败。";
  else body.textContent = "";
}

async function loadAgentTaskDetails(nodeId, retry = false) {
  const cached = state.agentTaskDetails.get(nodeId);
  if (state.agentTaskDetailsPending.has(nodeId) ||
      (!retry && cached)) return;
  state.agentTaskDetailsPending.add(nodeId);
  state.agentTaskDetails.set(nodeId, { state: "loading", text: "" });
  try {
    const response = await request("SG_GET_AGENT_TASK_DETAILS", { nodeId });
    state.agentTaskDetails.set(nodeId, { state: "loaded", text: response.details.text });
  } catch (error) {
    state.agentTaskDetails.set(nodeId, { state: "error", error });
  } finally {
    state.agentTaskDetailsPending.delete(nodeId);
    const body = document.querySelector(
      `.semantic-node[data-node-id="${CSS.escape(nodeId)}"] .agent-task-body`
    );
    const retryButton = document.querySelector(
      `.semantic-node[data-node-id="${CSS.escape(nodeId)}"] .agent-task-retry`
    );
    const entry = state.agentTaskDetails.get(nodeId);
    if (body) body.closest(".agent-task-details").dataset.state = entry?.state || "idle";
    if (body) body.textContent = entry?.state === "loaded"
      ? entry.text || "Agent 尚未发送任务内容。"
      : entry?.state === "error" ? "任务内容读取失败。" :
        entry?.state === "loading" ? "正在读取 Agent 任务内容…" : "";
    if (retryButton) retryButton.hidden = entry?.state !== "error";
  }
}

const elements = {
  semanticDot: document.querySelector("#semantic-dot"),
  syncLabel: document.querySelector("#sync-label"),
  openFullGraph: document.querySelector("#open-full-graph"),
  panelTools: document.querySelector("#panel-tools"),
  viewFocus: document.querySelector("#view-focus"),
  viewPage: document.querySelector("#view-page"),
  pageWait: document.querySelector("#page-branch-wait"),
  emptyOpenFull: document.querySelector("#empty-open-full"),
  contextLine: document.querySelector("#focus-context"),
  focusTree: document.querySelector("#focus-tree"),
  emptyState: document.querySelector("#empty-state"),
  focusCounter: document.querySelector("#focus-counter"),
  savedRewards: document.querySelector("#saved-rewards"),
  savedRewardsCount: document.querySelector("#saved-rewards-count"),
  savedRewardsItems: document.querySelector("#saved-rewards-items"),
  waitingList: document.querySelector("#waiting-list"),
  waitingListItems: document.querySelector("#waiting-list-items"),
  waitingListCount: document.querySelector("#waiting-list-count"),
  waitingAdd: document.querySelector("#waiting-add"),
  toast: document.querySelector("#toast")
};
let embeddedVisible = !embedded;
const renderReplyChecks = installReplyChecks(() => state, request, showToast,
  () => !document.hidden && embeddedVisible);
elements.panelTools.append(elements.waitingAdd);
elements.waitingAdd.textContent = "添加等待任务";
function resetBranchNavigation() {
  clearWaitingNavigation();
  state.branchChoice.clear();
  state.branchOffset.clear();
  state.selectedNodeId = null;
  focusGraphSnapshot = null;
}
function setBranchView(mode) {
  if (state.editingNodeId) { showToast("请先保存或取消当前编辑，再切换显示范围"); return; }
  branchView = mode;
  resetBranchNavigation();
  render();
  document.querySelector("#graph-scroll").scrollTop = 0;
  if (mode === "page") refreshPageContext();
}
elements.viewFocus.onclick = () => setBranchView("focus");
elements.viewPage.onclick = () => setBranchView("page");
elements.pageWait.onclick = () => {
  if (state.editingNodeId) { showToast("请先保存或取消当前编辑，再修改等待状态"); return; }
  const task = conversationBranch(state.graph, pageConversationId).task;
  if (branchView === "page" && task) void setNodeWaiting(task.id, !isNodeWaiting(task));
};
function acceptPageContext(url) {
  const id = liveConversationId({ url }) || agentViewerConversationId(url, chrome.runtime.getURL(""));
  if (pageConversationId === id) return;
  pageConversationId = id;
  focusGraphSnapshot = null;
  if (branchView === "page" && !state.editingNodeId) resetBranchNavigation();
  if (state.graph && !state.editingNodeId) render();
}
async function refreshPageContext() {
  if (embedded) {
    notifyParent("SG_EMBEDDED_PANEL_CONTEXT_REQUEST");
    return;
  }
  const generation = ++pageContextGeneration;
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (generation === pageContextGeneration) acceptPageContext(tab?.url || "");
  } catch (error) { console.error("读取当前网页失败", error); }
}
chrome.tabs.onActivated.addListener(() => refreshPageContext());
chrome.tabs.onUpdated.addListener((_id, change) => {
  if (change.url || change.status === "complete") refreshPageContext();
});
if (embedded) {
  const close = document.createElement("button");
  close.type = "button";
  close.className = "icon-button";
  close.textContent = "×";
  close.title = "暂时收起；切回此标签时自动展开";
  close.setAttribute("aria-label", "收起当前分支侧栏");
  close.addEventListener("click", () => notifyParent("SG_EMBEDDED_PANEL_CLOSE"));
  elements.openFullGraph.after(close);
}

const TYPE_ORDER = Object.fromEntries(
  NODE_TYPES.map((type, index) => [type, index])
);

let reloadTimer = null;
let toastTimer = null;

function createElement(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function compactEstimateMinutes(value) {
  const minutes = Math.max(0, Number(value) || 0);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  return remainder ? `${hours}h${remainder}m` : `${hours}h`;
}

function createEstimateSelect(ariaLabel, value) {
  const select = createElement("select");
  select.ariaLabel = ariaLabel;
  const automatic = createElement("option", "", "AI 自动估算");
  automatic.value = "";
  select.append(automatic);
  ESTIMATE_MINUTE_BUCKETS.forEach((minutes) => {
    const option = createElement("option", "", `${compactEstimateMinutes(minutes)}（${minutes} 分钟）`);
    option.value = String(minutes);
    select.append(option);
  });
  select.value = value ? String(value) : "";
  return select;
}

function icon(type, className = "") {
  const wrapper = createElement("span", className);
  const svg = document.createElementNS(SVG_NS, "svg");
  const use = document.createElementNS(SVG_NS, "use");
  use.setAttribute("href", `#icon-${String(type).toLowerCase()}`);
  svg.append(use);
  wrapper.append(svg);
  return wrapper;
}

function showToast(message, error = false) {
  clearTimeout(toastTimer);
  elements.toast.textContent = message;
  elements.toast.className = `toast show${error ? " error" : ""}`;
  toastTimer = setTimeout(() => {
    elements.toast.className = "toast";
  }, 2200);
}

const REQUEST_TIMEOUT_MS = 15000;
async function request(type, payload = {}) {
  let timer = null;
  const pendingResponse = chrome.runtime
    .sendMessage({ type, payload })
    .then((response) => {
      if (!response?.ok) throw new Error(response?.error || "操作失败");
      return response;
    });
  try {
    return await Promise.race([
      pendingResponse,
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          const error = new Error("请求超时");
          error.code = "SG_REQUEST_TIMEOUT";
          error.pendingResponse = pendingResponse;
          reject(error);
        }, REQUEST_TIMEOUT_MS);
      })
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function graphNodes() {
  return Object.values(state.graph?.nodes || {}).filter(
    (node) => !isNodeHidden(node)
  );
}

function nodeById(id) {
  const node = state.graph?.nodes?.[id];
  return node && !isNodeHidden(node) ? node : null;
}

function sortedNodes(nodes) {
  return [...nodes].sort(
    (a, b) =>
      (a.user?.accepted ? 1 : 0) - (b.user?.accepted ? 1 : 0) ||
      effectiveOrder(a) - effectiveOrder(b) ||
      (TYPE_ORDER[effectiveType(a)] ?? 99) -
        (TYPE_ORDER[effectiveType(b)] ?? 99) ||
      effectiveTitle(a).localeCompare(effectiveTitle(b), "zh-CN")
  );
}

function typeLabel(type) {
  return (
    {
      Project: "项目",
      Goal: "目标",
      Task: "任务",
      Branch: "分支",
      Question: "问题",
      Hypothesis: "假设",
      Decision: "决定",
      Conclusion: "结论",
      NextAction: "下一步",
      Parked: "搁置"
    }[type] || type
  );
}

function statusLabel(status) {
  return (
    {
      active: "当前",
      normal: "进行中",
      parked: "已暂停",
      resolved: "已完成"
    }[status] || status
  );
}

function defaultChildType(parentType) {
  return (
    {
      Project: "Goal",
      Goal: "Task",
      Task: "Question",
      Branch: "Question",
      Question: "Conclusion",
      Hypothesis: "Conclusion",
      Decision: "NextAction",
      Conclusion: "NextAction",
      NextAction: "Task",
      Parked: "Task"
    }[parentType] || "Task"
  );
}

function childrenMap(nodes = graphNodes()) {
  const ids = new Set(nodes.map((node) => node.id));
  const children = new Map();
  for (const node of nodes) {
    const parentId = effectiveParentId(node);
    if (!parentId || !ids.has(parentId) || parentId === node.id) continue;
    if (!children.has(parentId)) children.set(parentId, []);
    children.get(parentId).push(node);
  }
  for (const [parentId, values] of children) {
    children.set(parentId, sortedNodes(values));
  }
  return children;
}

function descendantsOf(nodeId, children = childrenMap()) {
  const descendants = new Set();
  const stack = [...(children.get(nodeId) || [])];
  while (stack.length) {
    const node = stack.pop();
    if (!node || descendants.has(node.id)) continue;
    descendants.add(node.id);
    stack.push(...(children.get(node.id) || []));
  }
  return descendants;
}

function isInWaitingBranch(node) {
  const visited = new Set();
  let current = node;
  while (current && !visited.has(current.id)) {
    if (isNodeWaiting(current)) return true;
    visited.add(current.id);
    current = nodeById(effectiveParentId(current));
  }
  return false;
}

function isDefaultFocusCandidate(node) {
  return isNodeInFocusScope(state.graph, node);
}

// The priority review removes a Task from orderedTaskIds when it is excluded.
// The fallback paths below used to ignore that decision and could focus a Task
// the review had just dropped, so every candidate check goes through here.
function isExcludedTask(node) {
  if (!node) return false;
  const priority = state.graph?.priority;
  return Boolean(
    priority?.excludedTaskIds?.includes(node.id) ||
      priority?.items?.[node.id]?.decision === "exclude"
  );
}

function priorityFocusNode() {
  const orderedTaskIds = Array.isArray(state.graph?.priority?.orderedTaskIds)
    ? state.graph.priority.orderedTaskIds
    : [];
  for (const taskId of orderedTaskIds) {
    const node = nodeById(taskId);
    if (
      !node ||
      effectiveType(node) !== "Task" ||
      !isDefaultFocusCandidate(node)
    ) {
      continue;
    }
    return node;
  }
  return null;
}

let focusGraphSnapshot;
let focusSnapshotNode;
let openSnapshotIds = new Set();
let waitingPreview = null;
const returnFocusButton = document.createElement("button");
returnFocusButton.id = "return-focus";
returnFocusButton.type = "button";
returnFocusButton.className = "empty-action";
returnFocusButton.hidden = true;
document.querySelector("#focus-context").before(returnFocusButton);
function clearWaitingNavigation() {
  if (!waitingPreview && !restoredFocus) return false;
  waitingPreview = null;
  restoredFocus = null;
  state.branchChoice.clear();
  state.branchOffset.clear();
  focusGraphSnapshot = null;
  return true;
}
returnFocusButton.onclick = () => {
  if (!waitingPreview) return;
  if (state.editingNodeId) { showToast("请先保存或取消当前编辑，再返回聚焦"); return; }
  const previous = waitingPreview;
  waitingPreview = null;
  // Return to the focus itself, not a previously browsed sibling branch.
  state.branchChoice.clear();
  state.branchOffset.clear();
  state.selectedNodeId = previous.focusId;
  restoredFocus = { nodeId: previous.focusId, manualFocusId: previous.manualFocusId,
    priorityOrder: JSON.stringify(state.graph?.priority?.orderedTaskIds || []) };
  focusGraphSnapshot = null;
  state.lastFocusNodeId = focusNode()?.id || null;
  render();
  document.querySelector("#graph-scroll").scrollTop = 0;
};
let restoredFocus = null;
function focusNode() {
  if (focusGraphSnapshot !== state.graph) {
    focusGraphSnapshot = state.graph;
    openSnapshotIds = openConversationNodeIds(state.graph);
    focusSnapshotNode = computeFocusNode(openSnapshotIds);
  }
  return focusSnapshotNode;
}
function computeFocusNode(openIds) {
  const draft = state.newWaitingDraft && nodeById(state.newWaitingDraft.id);
  if (draft) return draft;
  const preview = waitingPreview && nodeById(waitingPreview.nodeId);
  if (preview && !isNodeHidden(preview)) return preview;
  if (branchView === "page") return conversationBranch(state.graph, pageConversationId).focus;

  const manualFocusId = state.graph?.view?.userFocusNodeId;
  if (restoredFocus) {
    const original = nodeById(restoredFocus.nodeId);
    if ((manualFocusId || null) === restoredFocus.manualFocusId &&
        (manualFocusId || restoredFocus.priorityOrder === JSON.stringify(state.graph?.priority?.orderedTaskIds || [])) &&
        isDefaultFocusCandidate(original)) {
      return original;
    }
    restoredFocus = null;
  }
  const manualFocus = manualFocusId ? nodeById(manualFocusId) : null;
  if (isDefaultFocusCandidate(manualFocus)) return manualFocus;

  const priorityFocus = priorityFocusNode();
  if (priorityFocus) return priorityFocus;
  if (!openIds.size) return null;

  if (openIds.size) {
    const focusId = effectiveFocusNodeId(state.graph);
    const effectiveFocus = focusId && openIds.has(focusId) ? nodeById(focusId) : null;
    if (isDefaultFocusCandidate(effectiveFocus)) return effectiveFocus;
    const nowIds = activeNowIds(state.graph);
    const nowMatch = [...nowIds]
      .filter((id) => openIds.has(id))
      .map((id) => nodeById(id))
      .find(isDefaultFocusCandidate);
    if (nowMatch) return nowMatch;
    const sorted = sortedNodes(
      [...openIds]
        .map((id) => nodeById(id))
        .filter(isDefaultFocusCandidate)
    );
    if (sorted.length) return sorted[0];
    const fallback = [...openIds]
      .map((id) => nodeById(id))
      .filter(isDefaultFocusCandidate);
    if (fallback.length) return sortedNodes(fallback)[0];
  }

  return null;
}


function ancestorPath(node) {
  const path = [];
  const visited = new Set();
  let current = node;
  while (current && !visited.has(current.id)) {
    visited.add(current.id);
    path.unshift(current);
    current = nodeById(effectiveParentId(current));
  }
  return path;
}

function containsNode(rootId, targetId, children, visited = new Set()) {
  if (rootId === targetId) return true;
  if (visited.has(rootId)) return false;
  visited.add(rootId);
  return (children.get(rootId) || []).some((child) =>
    containsNode(child.id, targetId, children, visited)
  );
}

function preferredChild(parent, childNodes, children) {
  const chosenId = state.branchChoice.get(parent.id);
  const chosen = childNodes.find((node) => node.id === chosenId);
  if (chosen) return chosen;

  const active = childNodes.filter((node) => !node.user?.accepted);

  const focus = focusNode();
  if (focus) {
    const towardFocus = (active.length ? active : childNodes).find((node) =>
      containsNode(node.id, focus.id, children)
    );
    if (towardFocus) return towardFocus;
  }

  const nowIds = activeNowIds(state.graph);
  const towardNow = (active.length ? active : childNodes).find((node) =>
    [...nowIds].some((id) => containsNode(node.id, id, children))
  );
  if (towardNow) return towardNow;

  return (
    (active.length ? active : childNodes).find(
      (node) => effectiveStatus(node) === "active"
    ) ||
    childNodes[0]
  );
}

function focusStart(node) {
  const path = ancestorPath(node);
  for (let index = path.length - 1; index >= 0; index -= 1) {
    if (effectiveType(path[index]) === "Task") return path[index];
  }
  return (
    path.find(
      (item) => !["Project", "Goal"].includes(effectiveType(item))
    ) || node
  );
}

import { readInitialView, releaseHistoryView } from "./initial-view.js";
import { activeGraph } from "./active-graph.js";
import { applyEvidenceSummaries } from "./evidence-summary.js";
import { installAcceptanceUI } from "./acceptance-ui.js";
const acceptance = installAcceptanceUI({
  state, anchor: document.querySelector(".panel-footer"), request,
  render: () => render(), notify: showToast, undoStack,
  ensureFullGraph: async () => {
    await loadState(true);
    void loadState().catch(console.error);
  },
  releaseFullGraph: ({ keepSelection = false } = {}) => {
    releaseHistoryView();
    if (keepSelection) { state.graph = activeGraph(state.graph); render(); }
    else loadState(true).catch(console.error);
  },
  reveal: async nodeId => {
    branchView = "focus";
    clearWaitingNavigation();
    state.graph.view = { ...state.graph.view, userFocusNodeId: nodeId };
    state.selectedNodeId = nodeId;
    state.branchChoice.clear(); state.branchOffset.clear();
    state.graph = { ...state.graph }; render();
  }
});
let stateLoadGeneration = 0;
let stateReadSequence = 0;
let appliedStateRead = 0;
let renderedTreeIdentity = "";
let fullStateLoaded = false;
let liveReplyRevision = 0;
let liveReplyProjection = null;
const waitingRequestTokens = new Map();
const waitingOptimistic = new Map();

function isWaitingTaskDraft(node) {
  return node?.user?.draft === true;
}

function createWaitingTaskDraft(type = "Task", parentId = null, waiting = true) {
  const now = Date.now();
  const id = `draft-waiting-${now}-${Math.random().toString(36).slice(2, 8)}`;
  const order = Object.keys(state.graph?.nodes || {}).length;
  return {
    id,
    type,
    source: { createdAt: now, createdBy: "user-draft" },
    auto: { status: "normal", parentId, order, messageRefs: [] },
    user: {
      type,
      title: "",
      summary: "",
      parentId,
      order,
      manualOrder: false,
      lockedFields: {
        type: true,
        title: true,
        summary: true,
        parentId: true,
        order: true
      },
      messageRefs: [],
      waiting,
      waitingAt: now,
      draft: true,
      updatedAt: now
    }
  };
}

function overlayWaitingTaskDraft(graph) {
  const draft = state.newWaitingDraft;
  return draft
    ? { ...graph, nodes: { ...graph.nodes, [draft.id]: draft } }
    : graph;
}

function removeWaitingTaskDraft() {
  const draft = state.newWaitingDraft;
  state.newWaitingDraft = null;
  if (draft && state.graph?.nodes?.[draft.id]) {
    const nodes = { ...state.graph.nodes };
    delete nodes[draft.id];
    state.graph = { ...state.graph, nodes };
  }
  if (state.selectedNodeId === draft?.id) state.selectedNodeId = null;
  if (state.editingNodeId === draft?.id) state.editingNodeId = null;
  state.editOriginal = null;
}

import { createViewLoader, mergeConversationStatistics } from "./view-loader.js";
const loadLocalView = createViewLoader(() => readState(true));
const loadFullView = createViewLoader(() => readState(false));
let fullRefreshPending = false;
function loadState(initial = false) {
  if (fullRefreshPending) initial = false;
  return initial ? loadLocalView() : loadFullView();
}

async function readState(initial = false) {
  if (acceptance.busy) return;
  const deferHidden = () => {
    if (!state.graph || (!document.hidden && embeddedVisible)) return false;
    reloadPending = true;
    if (!initial) fullRefreshPending = true;
    return true;
  };
  if (deferHidden()) return;
  const generation = stateLoadGeneration;
  const sequence = ++stateReadSequence;
  const replyRevisionAtStart = liveReplyRevision;
  const acceptanceRevision = acceptance.revision;
  const includeHistory = acceptance.searching;
  const quickState = initial ? await readInitialView(state.graph ? state : null, graph => graph,
    { includeHistory }) : null;
  if (deferHidden()) return;
  const response = quickState ? { state: quickState } :
    await request("SG_GET_STATE", { scope: includeHistory ? "history" : "active" });
  if (deferHidden()) return;
  if (acceptanceRevision !== acceptance.revision || generation !== stateLoadGeneration) return;
  if (!initial) { fullStateLoaded = true; fullRefreshPending = false; }
  if (sequence < appliedStateRead) {
    if (!initial) {
      state.statsLoading = false;
      state.conversations = mergeConversationStatistics(state.conversations, response.state.conversations);
      acceptance.refresh();
      renderHeader();
    }
    return;
  }
  appliedStateRead = sequence;
  let nextGraph = overlayWaitingTaskDraft(
    edits.overlay(acceptance.overlay(response.state.graph))
  );
  for (const [nodeId, pending] of waitingOptimistic) {
    const node = nextGraph.nodes?.[nodeId];
    if (!node) continue;
    const user = { ...node.user };
    if (pending.waiting) {
      user.waiting = true;
      user.waitingAt = pending.waitingAt;
    } else {
      delete user.waiting;
      delete user.waitingAt;
    }
    nextGraph = { ...nextGraph, nodes: { ...nextGraph.nodes, [nodeId]: { ...node, user } } };
  }
  if (liveReplyProjection && liveReplyRevision > replyRevisionAtStart) {
    nextGraph = { ...nextGraph, ...liveReplyProjection };
  }
  // Reply arrival and semantic metrics change often, but neither changes the
  // branch tree. Do not rebuild every node on each streamed message.
  const shared = shareGraphTree(state.graph, nextGraph);
  // Reply projections may already have updated state.graph without painting the
  // branch. Compare against the last rendered tree, not only that partial state.
  const graphChanged = shared.changed || graphTreeIdentity(shared.graph) !== renderedTreeIdentity;
  state.statsLoading = !fullStateLoaded && Boolean(response.state.statsLoading);
  state.graph = shared.graph;
  state.conversations = response.state.conversations;
  acceptance.refresh();

  const focusId = focusNode()?.id || null;
  const focusChanged = focusId !== state.lastFocusNodeId;
  if (focusChanged) {
    state.branchChoice.clear();
    state.branchOffset.clear();
    const focus = focusId ? state.graph.nodes[focusId] : null;
    state.selectedNodeId = focus && effectiveType(focus) !== "Task" ? focusId : null;
    state.lastFocusNodeId = focusId;
  }
  if (state.selectedNodeId && !nodeById(state.selectedNodeId)) {
    state.selectedNodeId = null;
  }
  if (state.editingNodeId && !nodeById(state.editingNodeId) && !document.querySelector(".node-editor")) {
    state.editingNodeId = null;
    state.editOriginal = null;
  }
  if (state.editingNodeId && document.querySelector(".node-editor")) {
    document.querySelector(".node-editor").sgRefresh?.();
    renderHeader();
    renderSavedRewards();
    renderReplyChecks();
    return;
  }
  if (!graphChanged && !focusChanged && document.documentElement.dataset.sgRendered === "true") {
    renderHeader();
    renderSavedRewards();
    renderWaitingList();
    renderReplyChecks();
    return;
  }
  render();
  document.documentElement.dataset.sgRendered = "true";
  notifyParent("SG_EMBEDDED_PANEL_RENDERED");
}

function renderHeader() {
  elements.viewFocus.setAttribute("aria-pressed", String(branchView === "focus"));
  elements.viewPage.setAttribute("aria-pressed", String(branchView === "page"));
  const pageTask = branchView === "page" ? conversationBranch(state.graph, pageConversationId).task : null;
  elements.pageWait.hidden = branchView !== "page" || !pageTask || Boolean(waitingPreview);
  elements.pageWait.textContent = isNodeWaiting(pageTask) ? "取消等待" : "设为等待中";
  elements.pageWait.classList.toggle("waiting", isNodeWaiting(pageTask));
  elements.pageWait.disabled = Boolean(pageTask && state.waitingBusy.has(pageTask.id));
  elements.pageWait.title = pageTask ? effectiveTitle(pageTask) : "";
  const conversations = Object.values(state.conversations);
  const openTabs = conversations.reduce(
    (sum, conversation) => sum + conversation.openTabs.length,
    0
  );
  const pending = conversations.reduce(
    (sum, conversation) => sum + conversation.pendingCount,
    0
  );
  const semantic = state.graph.semantic || {};
  const failed = ["error", "unavailable", "needs_activation"].includes(
    semantic.status
  );
  const semanticError = String(
    semantic.lastError || "语义解析不可用，请检查模型设置"
  )
    .replace(/\s+/g, " ")
    .slice(0, 96);
  const sources = sourceSyncLabel(state.graph, openTabs);
  elements.syncLabel.textContent = failed
    ? `模型错误 · ${semanticError}`
    : sources
      ? pending
        ? `${sources} 同步 · ${pending} 条待解析`
        : `${sources} 同步 · 语义图已更新`
      : "等待网页会话";
  if (state.statsLoading) elements.syncLabel.textContent += " · 统计加载中";
  elements.semanticDot.className = `semantic-dot ${semantic.status || ""}`;
  elements.semanticDot.title = semantic.lastError || semantic.status || "";
}

function renderContext(node) {
  const contextNodes = ancestorPath(node).filter((item) =>
    ["Project", "Goal"].includes(effectiveType(item))
  );
  elements.contextLine.replaceChildren();
  elements.contextLine.hidden = contextNodes.length === 0;
  if (!contextNodes.length) return;
  elements.contextLine.append(
    icon("project"),
    createElement(
      "span",
      "",
      contextNodes.map((item) => effectiveTitle(item)).join(" / ")
    )
  );
}

function createStateMark(node) {
  const status = effectiveStatus(node);
  if (effectiveType(node) === "Question" && status !== "resolved") {
    const mark = icon("alert", "state-mark unresolved");
    mark.title = "尚未得出结论";
    mark.ariaLabel = "尚未得出结论";
    return mark;
  }
  if (status === "resolved") {
    return icon("check", "state-mark");
  }
  if (status === "parked") {
    return icon("parked", "state-mark");
  }
  if (node.user?.locked) {
    return icon("lock", "state-mark");
  }
  if (status === "active") {
    return icon("nextaction", "state-mark active");
  }
  return null;
}

function createEditor(node) {
  const waitingDraft = isWaitingTaskDraft(node);
  const form = createElement("form", "node-editor");
  form.dataset.editorNodeId = node.id;
  const title = createElement("input");
  title.type = "text";
  title.value = waitingDraft ? "" : effectiveTitle(node);
  title.placeholder = "节点标题";
  title.ariaLabel = "节点标题";
  const reminder = createReminderField(node.user?.waitingReminder);

  const summary = createElement("textarea");
  summary.rows = 3;
  summary.value = effectiveSummary(node);
  summary.placeholder = "完整结论 / 摘要";
  summary.ariaLabel = "节点摘要";

  const type = createElement("select");
  type.ariaLabel = "节点类型";
  NODE_TYPES.forEach((value) => {
    const option = createElement("option", "", typeLabel(value));
    option.value = value;
    type.append(option);
  });
  type.value = effectiveType(node);
  if (waitingDraft) type.disabled = true;

  const status = createElement("select");
  status.ariaLabel = "节点状态";
  NODE_STATUSES.filter((value) => value !== "merged").forEach((value) => {
    const option = createElement("option", "", statusLabel(value));
    option.value = value;
    status.append(option);
  });
  status.value = effectiveStatus(node);

  const parent = createElement("select");
  parent.ariaLabel = "父节点";
  const rootOption = createElement("option", "", "无父节点 / 根节点");
  rootOption.value = "";
  parent.append(rootOption);
  const populateParents = () => {
    parent.replaceChildren(rootOption);
    const descendants = descendantsOf(node.id);
    sortedNodes(graphNodes().filter(candidate => candidate.id !== node.id && !descendants.has(candidate.id)))
      .forEach(candidate => {
        const option = createElement("option", "",
          `${typeLabel(effectiveType(candidate))} · ${effectiveTitle(candidate)}`);
        option.value = candidate.id;
        parent.append(option);
      });
  };
  parent.value = effectiveParentId(node) || "";
  if (waitingDraft) parent.disabled = true;

  const row = createElement("div", "editor-row");
  row.append(type, status);

  const priorityRow = createElement("div", "editor-priority");
  priorityRow.append(createElement("span", "editor-priority-label", "手动优先级"));
  const priorityPicker = createPriorityPicker({
    value: edits.draft(node.id)?.priority ?? effectiveUserPriority(node),
    label: "节点手动优先级"
  });
  priorityRow.append(priorityPicker.element);

  const manualP50 = Number(node.user?.estimatedMinutesP50) || 0;
  const manualP80 = Number(node.user?.estimatedMinutesP80) || 0;
  const estimateRow = createElement("div", "editor-estimate");
  const p50Label = createElement("label", "editor-estimate-field");
  p50Label.append(createElement("span", "editor-priority-label", "常规预计 P50"));
  const p50 = createEstimateSelect("常规预计 P50", manualP50);
  p50Label.append(p50);
  const p80Label = createElement("label", "editor-estimate-field");
  p80Label.append(createElement("span", "editor-priority-label", "保守预计 P80"));
  const p80 = createEstimateSelect("保守预计 P80", manualP80);
  p80Label.append(p80);
  estimateRow.append(p50Label, p80Label);
  p50.addEventListener("change", () => {
    if (!p50.value) {
      p80.value = "";
      return;
    }
    const p50Value = Number(p50.value);
    if (!p80.value || Number(p80.value) < p50Value) {
      p80.value = String(
        ESTIMATE_MINUTE_BUCKETS.find((minutes) => minutes >= p50Value) || p50Value
      );
    }
  });
  p80.addEventListener("change", () => {
    if (!p80.value) {
      p50.value = "";
      return;
    }
    const p80Value = Number(p80.value);
    if (!p50.value || Number(p50.value) > p80Value) {
      p50.value = String(p80Value);
    }
  });

  const lockLabel = createElement("label", "check-row");
  const locked = createElement("input");
  locked.type = "checkbox";
  locked.checked = Boolean(node.user?.locked);
  lockLabel.append(locked, createElement("span", "", "锁定整个节点"));

  const actions = createElement("div", "editor-actions");
  const cancel = createElement("button", "", "取消");
  cancel.type = "button";
  const save = createElement("button", "", "保存");
  save.type = "submit";
  actions.append(cancel, save);
  form.append(title, reminder.element, summary, row, priorityRow);
  if (!waitingDraft) form.append(estimateRow);
  form.append(lockLabel, actions);
  const relations = createLazyRelations(state.graph, node, parent, populateParents, {
    request, toast: showToast, getGraph: () => state.graph, type: () => type.value,
    merged: async id => {
      await loadState();
      state.editingNodeId = null;
      state.editOriginal = null;
      state.selectedNodeId = id;
      quickEditor.reset();
      render();
    },
  });
  if (!waitingDraft) form.insertBefore(relations.element, lockLabel);

  state.editOriginal = {
    title: waitingDraft ? "" : effectiveTitle(node),
    summary: effectiveSummary(node),
    type: effectiveType(node),
    status: effectiveStatus(node),
    parentId: effectiveParentId(node) || "",
    priority: effectiveUserPriority(node),
    estimatedMinutesP50: manualP50 || null,
    estimatedMinutesP80: manualP80 || null,
    locked: Boolean(node.user?.locked),
    waitingReminder: node.user?.waitingReminder || null,
    dependsOn: relations.value()
  };
  const draft = edits.draft(node.id);
  if (draft) {
    reminder.restore(draft.waitingReminder);
    relations.restore(draft.dependsOn);
    title.value = draft.title; summary.value = draft.summary; type.value = draft.type;
    status.value = draft.status; relations.restoreParent(draft.parentId); locked.checked = draft.locked;
    p50.value = draft.estimatedMinutesP50 ? String(draft.estimatedMinutesP50) : "";
    p80.value = draft.estimatedMinutesP80 ? String(draft.estimatedMinutesP80) : "";
  }
  const readCurrent = () => ({
    waitingReminder: reminder.value(),
    title: String(title.value || "").replace(/\s+/g, " ").trim(),
    summary: String(summary.value || "").replace(/\s+/g, " ").trim(),
    type: type.value, status: status.value, parentId: parent.value,
    priority: priorityPicker.value(), estimatedMinutesP50: p50.value ? Number(p50.value) : null,
    estimatedMinutesP80: p80.value ? Number(p80.value) : null,
    locked: locked.checked, dependsOn: relations.value(),
  });
  const restoreCurrent = value => {
    title.value = value.title; summary.value = value.summary; type.value = value.type; status.value = value.status;
    reminder.restore(value.waitingReminder); relations.restore(value.dependsOn); relations.restoreParent(value.parentId);
    priorityPicker.set(value.priority); locked.checked = value.locked;
    p50.value = value.estimatedMinutesP50 ? String(value.estimatedMinutesP50) : "";
    p80.value = value.estimatedMinutesP80 ? String(value.estimatedMinutesP80) : "";
  };

  cancel.addEventListener("click", (event) => {
    event.stopPropagation();
    cancelEdit();
  });
  form.addEventListener("click", (event) => event.stopPropagation());
  form.addEventListener("contextmenu", (event) => event.stopPropagation());
  form.addEventListener("keydown", (event) => {
    event.stopPropagation();
    if (event.key === "Escape") {
      event.preventDefault();
      cancelEdit();
    }
    if (event.key === "Enter" && event.ctrlKey) {
      event.preventDefault();
      form.requestSubmit();
    }
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    let waitingReminder;
    try { waitingReminder = reminder.value(); }
    catch (error) { form.sgSetStatus?.(error.message); showToast(error.message, true); return; }
    const current = readCurrent();
    if (waitingDraft) {
      if (!current.title) {
        form.sgSetStatus?.("请先填写任务标题，再点击保存");
        showToast("请先填写任务标题，再点击保存", true);
        title.focus();
        return;
      }
      await saveWaitingDraft(form, request, current, async result => {
        await loadState();
        removeWaitingTaskDraft();
        state.selectedNodeId = result.nodeId;
        if (node.user.parentId) state.branchChoice.set(node.user.parentId, result.nodeId);
        quickEditor.reset();
        render();
        showToast(node.user.waiting ? "独立等待任务已创建" : "任务已创建");
      }, state.newWaitingDraft);
      return;
    }
    const patch = {};
    for (const [key, value] of Object.entries(current)) {
      if (JSON.stringify(value) !== JSON.stringify(state.editOriginal[key])) patch[key] = value;
    }
    if (!Object.keys(patch).length) {
      cancelEdit();
      return;
    }
    await edits.save(node.id, patch, current, state.editOriginal);
    if (!state.editingNodeId) quickEditor.reset();
  });

  requestAnimationFrame(() => {
    title.focus();
    title.select();
  });
  return enhanceEditor({ form, node, state, relations, read: readCurrent, restore: restoreCurrent, cancel: cancelEdit, edits, waitingDraft });
}

function clearDropClasses() {
  document
    .querySelectorAll(".semantic-node, .branch-tab")
    .forEach((element) => {
      element.classList.remove(
        "dragging",
        "drop-before",
        "drop-after",
        "drop-inside"
      );
    });
}

// A native HTML5 drag arms on press, so the element's `draggable` flag is read
// when the press starts. The whole node was permanently draggable, so a slightly
// imprecise click on one of its own controls (验收 / Taskquay Plan / 等待反馈 /
// 收起 / +) armed a drag instead, and the click never fired: the control looked
// dead. Dragging is armed per press and only from the node body, never from a
// control inside it. The full graph already excludes controls the same way.
function isNodeControl(target) {
  return Boolean(target?.closest?.("button, input, textarea, select, a, form, [role=button]"));
}

function attachDragInteraction(element, node) {
  element.addEventListener("mousedown", (event) => {
    element.draggable = event.button === 0 && !isNodeControl(event.target);
  });
  element.addEventListener("dragstart", (event) => {
    if (isNodeControl(event.target)) {
      event.preventDefault();
      return;
    }
    state.dragNodeId = node.id;
    element.classList.add("dragging");
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", node.id);
  });
  element.addEventListener("dragend", () => {
    state.dragNodeId = null;
    state.dropTarget = null;
    clearDropClasses();
  });
  element.addEventListener("dragover", (event) => {
    if (!state.dragNodeId || state.dragNodeId === node.id) return;
    event.preventDefault();
    const rect = element.getBoundingClientRect();
    const ratio = (event.clientY - rect.top) / rect.height;
    const position =
      ratio < 0.25 ? "before" : ratio > 0.75 ? "after" : "inside";
    state.dropTarget = { nodeId: node.id, position };
    clearDropClasses();
    element.classList.add(`drop-${position}`);
  });
  element.addEventListener("dragleave", (event) => {
    if (!element.contains(event.relatedTarget)) {
      element.classList.remove(
        "drop-before",
        "drop-after",
        "drop-inside"
      );
    }
  });
  element.addEventListener("drop", async (event) => {
    event.preventDefault();
    event.stopPropagation();
    const target = state.dropTarget;
    clearDropClasses();
    if (!target || !state.dragNodeId) return;
    await performDrop(state.dragNodeId, target.nodeId, target.position);
  });
  // Armed true by default so a keyboard or programmatic drag still works;
  // every mouse press re-decides. `draggable` must be on the element when the
  // press starts, which is exactly when the mousedown handler above runs.
  element.draggable = true;
}

function createSemanticNode(node, hasChildren) {
  const type = effectiveType(node);
  const status = effectiveStatus(node);
  const accepted = node.user?.accepted === true;
  const article = createElement(
    "article",
    `semantic-node${state.selectedNodeId === node.id ? " selected" : ""}${
      activeNowIds(state.graph).has(node.id) ? " current" : ""
    }${accepted ? " accepted" : ""}${isNodeWaiting(node) ? " waiting" : ""}`
  );
  article.dataset.nodeId = node.id;
  article.dataset.type = type;
  article.dataset.status = status;
  article.tabIndex = 0;
  state.visibleNodeIds.push(node.id);

  if (state.editingNodeId === node.id && !quickEditor.owns(node.id)) {
    article.classList.add("selected");
    article.append(createEditor(node));
    return article;
  }

  const row = createElement("div", "node-row");
  const copy = createElement("div", "node-copy");
  const meta = createElement(
    "div",
    "node-meta",
    `${typeLabel(type)} · ${agentTaskStatusLabel(state.graph, node) || statusLabel(status)}`
  );
  copy.append(meta, createElement("div", "node-title", effectiveTitle(node)));
  const agentJump = createAgentFocusButton(nodeFocusTarget(state.graph, node.id),
    request, showToast, "accept-btn");
  if (agentJump) copy.append(agentJump);
  const webJump = createWebFocusButton(nodeWebFocus(state.graph, node.id, state.conversations),
    request, showToast, "accept-btn");
  if (webJump) copy.append(webJump);
  // The user's own priority is an instruction the review must respect, so it is
  // visible on the card without opening the editor.
  const badge = priorityBadge(node.user?.priority);
  if (badge) meta.append(badge);
  row.append(icon(type, "node-icon"), copy);
  const stateMark = createStateMark(node);
  if (stateMark) row.append(stateMark);
  article.append(row);

  const detail = createElement("div", "node-detail");
  const detailInner = createElement("div", "detail-inner");
  const summary = effectiveSummary(node);
  detailInner.append(
    createElement("p", "node-summary", summary || "暂无完整摘要")
  );
  const refs = effectiveMessageRefs(node);
  const evidenceRow = createElement("div", "node-evidence");
  const evidenceCount = createElement("span");
  evidenceCount.append(
    icon("link"),
    document.createTextNode(`${refs.length} 条来源消息`)
  );
  evidenceRow.append(evidenceCount);
  if (refs.length) {
    const openSource = createElement("button", "open-source", "回到原消息");
    openSource.type = "button";
    openSource.addEventListener("click", (event) => {
      event.stopPropagation();
      jumpToEvidence(node.id);
    });
    evidenceRow.append(openSource);
  }
  detailInner.append(evidenceRow);
  if (type === "Task" && isAgentTaskNode(node)) {
    const taskDetails = createElement("section", "agent-task-details");
    taskDetails.append(createElement("h3", "agent-task-heading", "Agent 任务内容"));
    const taskBody = createElement("pre", "agent-task-body");
    taskBody.setAttribute("aria-live", "polite");
    const retry = createElement("button", "agent-task-retry", "重试");
    retry.type = "button";
    retry.hidden = true;
    retry.addEventListener("click", event => {
      event.stopPropagation();
      void loadAgentTaskDetails(node.id, true);
    });
    taskDetails.append(taskBody, retry);
    detailInner.append(taskDetails);
    queueMicrotask(() => paintAgentTaskDetails(node.id));
  }

  const acceptRow = createElement("div", "node-accept");
  const acceptBtn = createElement(
    "button",
    `accept-btn${accepted ? " accepted" : ""}`,
    accepted ? "撤回" : "验收"
  );
  acceptBtn.type = "button";
  acceptBtn.title = accepted ? "已验收，点一下撤回" : "确认这张卡做完了";
  acceptBtn.addEventListener("click", async (event) => {
    event.stopPropagation();
    await acceptance.change([node.id], !accepted);
  });
  acceptRow.append(acceptBtn);
  const isTask = type === "Task" || type === "Project";
  if (isTask) {
    const split = createElement("button", "accept-btn", "拆解");
    split.type = "button";
    split.onclick = event => {
      event.stopPropagation();
      document.dispatchEvent(new CustomEvent("sg-execution-open", { detail: { nodeId: node.id, plan: true } }));
    };
    const focus = createElement("button", "accept-btn", "聚焦");
    focus.type = "button";
    focus.onclick = async event => {
      event.stopPropagation();
      try { await request("SG_SET_FOCUS", { nodeId: node.id }); await loadState(); }
      catch (error) { showToast(error.message, true); }
    };
    acceptRow.append(split, focus);
    const waiting = isNodeWaiting(node);
    const waitBtn = createElement(
      "button",
      `accept-btn wait-btn${waiting ? " waiting" : ""}`,
      "等待"
    );
    waitBtn.type = "button";
    waitBtn.setAttribute("aria-pressed", String(waiting));
    waitBtn.title = waiting
      ? "点击取消等待标记"
      : "标记后显示在侧栏底部等待区，焦点交给下一个任务";
    waitBtn.addEventListener("click", async (event) => {
      event.stopPropagation();
      await setNodeWaiting(node.id, !waiting);
    });
    acceptRow.append(waitBtn);
  }
  detailInner.append(acceptRow);
  if (isTask) {
    const order = ["验收", "撤回", "等待", "拆解", "聚焦"];
    const controls = [...acceptRow.children].sort((a, b) => order.indexOf(a.textContent) - order.indexOf(b.textContent));
    acceptRow.append(...controls);
  }

  detail.append(detailInner);
  article.append(detail);

  const addChild = icon("plus", "node-action add-child");
  addChild.role = "button";
  addChild.tabIndex = 0;
  addChild.ariaLabel = "新增子节点";
  const addSibling = icon("plus", "node-action add-sibling");
  addSibling.role = "button";
  addSibling.tabIndex = 0;
  addSibling.ariaLabel = "新增同级节点";
  article.append(addChild, addSibling);

  if (hasChildren) {
    const collapse = createElement("button", "collapse-control");
    collapse.type = "button";
    collapse.classList.toggle("collapsed", isCollapsed(node.id));
    collapse.ariaExpanded = String(!isCollapsed(node.id));
    collapse.append(
      icon("chevron"),
      createElement(
        "span",
        "",
        isCollapsed(node.id) ? "展开" : "收起"
      )
    );
    collapse.addEventListener("click", (event) => {
      event.stopPropagation();
      toggleCollapse(node.id);
    });
    article.append(collapse);
  }

  addChild.addEventListener("click", (event) => {
    event.stopPropagation();
    addRelative(node.id, "child");
  });
  addSibling.addEventListener("click", (event) => {
    event.stopPropagation();
    addRelative(node.id, "sibling");
  });
  article.addEventListener("click", () => selectNode(node.id));
  article.addEventListener("dblclick", (event) => {
    event.preventDefault();
    jumpToEvidence(node.id);
  });
  article.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    beginEdit(node.id);
  });
  attachDragInteraction(article, node);
  return article;
}

function createVerticalLink(short = false) {
  return createElement(
    "div",
    `vertical-link arrow${short ? " short" : ""}`
  );
}

function chooseBranch(parent, node, children) {
  state.branchChoice.set(parent.id, node.id);
  state.selectedNodeId = effectiveType(node) === "Task" && !state.expandedTasks.has(node.id)
    ? null : node.id;
  state.editingNodeId = null;
  renderTree(true);
}

function createBranchTab(parent, node, active, children) {
  const tab = createElement("button", "branch-tab", effectiveTitle(node));
  tab.type = "button";
  tab.dataset.nodeId = node.id;
  tab.dataset.type = effectiveType(node);
  tab.dataset.status = effectiveStatus(node);
  tab.classList.toggle("active", active);
  tab.classList.toggle("resolved", effectiveStatus(node) === "resolved");
  tab.ariaPressed = String(active);
  tab.title = effectiveTitle(node);
  tab.addEventListener("click", (event) => {
    event.stopPropagation();
    chooseBranch(parent, node, children);
  });
  tab.addEventListener("dblclick", (event) => {
    event.preventDefault();
    event.stopPropagation();
    jumpToEvidence(node.id);
  });
  tab.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    event.stopPropagation();
    beginEdit(node.id);
  });
  attachDragInteraction(tab, node);
  return tab;
}

function createBranchFan(parent, childNodes, chosen, children) {
  const fan = createElement("div", "branch-fan");
  const tabs = createElement("div", "branch-tabs");
  const hasMore = childNodes.length > 3;
  const pageSize = hasMore ? 2 : 3;
  let offset = state.branchOffset.get(parent.id) || 0;
  const chosenIndex = childNodes.findIndex((node) => node.id === chosen.id);
  if (
    chosenIndex < offset ||
    chosenIndex >= offset + pageSize
  ) {
    offset = Math.floor(chosenIndex / pageSize) * pageSize;
    state.branchOffset.set(parent.id, offset);
  }
  const visible = childNodes.slice(offset, offset + pageSize);
  tabs.style.setProperty(
    "--branch-columns",
    String(visible.length + (hasMore ? 1 : 0))
  );
  visible.forEach((node) => {
    tabs.append(
      createBranchTab(parent, node, node.id === chosen.id, children)
    );
  });

  if (hasMore) {
    const hiddenCount = childNodes.length - visible.length;
    const more = createElement("button", "branch-more", `另 ${hiddenCount} 条`);
    more.type = "button";
    more.addEventListener("click", () => {
      const nextOffset =
        offset + pageSize >= childNodes.length ? 0 : offset + pageSize;
      state.branchOffset.set(parent.id, nextOffset);
      const next = childNodes[nextOffset];
      chooseBranch(parent, next, children);
    });
    tabs.append(more);
  }
  fan.append(tabs);
  return fan;
}

function renderPath(node, container, children, visited) {
  if (!node || visited.has(node.id)) return;
  visited.add(node.id);
  const childNodes = children.get(node.id) || [];
  container.append(createSemanticNode(node, childNodes.length > 0));
  if (!childNodes.length || isCollapsed(node.id)) return;

  const chosen = preferredChild(node, childNodes, children);
  if (!chosen) return;

  if (childNodes.length === 1) {
    container.append(createVerticalLink());
    renderPath(chosen, container, children, visited);
    return;
  }

  container.append(createBranchFan(node, childNodes, chosen, children));
  container.append(createVerticalLink(true));
  const pathStack = createElement("div", "path-stack");
  pathStack.classList.add("swap");
  container.append(pathStack);
  renderPath(chosen, pathStack, children, visited);
}

function renderTree(animate = false) {
  if (document.activeElement?.matches(".execution-prompt-editor textarea")) {
    delete document.documentElement.dataset.sgRendered; return;
  }
  returnFocusButton.hidden = !waitingPreview;
  returnFocusButton.textContent = branchView === "page" ? "← 返回当前网页" :
    (waitingPreview ? waitingPreview.manualFocusId : state.graph?.view?.userFocusNodeId)
    ? "← 返回锁定聚焦" : "← 返回优先级聚焦";
  returnFocusButton.title = waitingPreview
    ? `回到：${effectiveTitle(nodeById(waitingPreview.focusId) || {})}` : "";
  elements.focusTree.replaceChildren();
  state.visibleNodeIds = [];
  const focus = focusNode();
  elements.emptyState.querySelector("h2").textContent = branchView === "page"
    ? "当前网页还没有任务分支" : "还没有当前分支";
  elements.emptyState.querySelector("p").textContent = branchView === "page"
    ? "打开一个 ChatGPT 或 Claude 网页对话，等待同步并识别任务。"
    : "等待语义模型识别当前任务，或在 Full Graph 中选择节点并聚焦。";
  elements.emptyState.hidden = Boolean(focus);
  if (!focus) {
    elements.contextLine.hidden = true;
    elements.focusCounter.textContent = branchView === "page" ? "当前网页" : "Focus";
    return;
  }

  const start = focusStart(focus);
  renderContext(focus);
  if (!state.selectedNodeId && effectiveType(focus) !== "Task") {
    state.selectedNodeId = focus.id;
  }

  const map = createElement("section", "focus-map");
  if (animate) map.classList.add("swap");
  const allNodes = graphNodes();
  const allChildren = childrenMap(allNodes);
  const openIds = new Set([
    ...(branchView === "page" && !waitingPreview ? [] : openSnapshotIds),
    focus.id, ...descendantsOf(focus.id, allChildren),
    ...ancestorPath(focus).map(n => n.id)
  ]);
  const openNodes = allNodes.filter((node) => openIds.has(node.id));
  renderPath(start, map, childrenMap(openNodes), new Set());
  elements.focusTree.append(map);

  if (state.selectedNodeId && !state.visibleNodeIds.includes(state.selectedNodeId)) {
    // A manual branch choice may intentionally exclude the global focus.
    // Rendering the same path recursively can never make that focus visible.
    state.selectedNodeId = state.visibleNodeIds.includes(focus.id)
      ? focus.id : state.visibleNodeIds[0] || null;
    for (const element of elements.focusTree.querySelectorAll(".semantic-node")) {
      element.classList.toggle("selected", element.dataset.nodeId === state.selectedNodeId);
    }
  }
  const selected = nodeById(state.selectedNodeId);
  if (selected && effectiveType(selected) === "Task" && isAgentTaskNode(selected))
    void loadAgentTaskDetails(selected.id);
  paintAgentTaskDetails(selected?.id);
  elements.focusCounter.textContent = `${waitingPreview ? "等待预览" : branchView === "page" ? "当前网页" : "Focus"} · ${state.visibleNodeIds.length} 节点`;
}

function render() {
  if (!state.graph) return;
  renderHeader();
  renderTree();
  renderedTreeIdentity = graphTreeIdentity(state.graph);
  renderSavedRewards();
  renderWaitingList();
  renderReplyChecks();
}

// Optimistic: the flag, the trunk and the waiting list flip at once and the
// toast reports success immediately, so the click never sits in a saving limbo.
// The write continues in the background; only a rejected write rolls the local
// flag back and says so.
async function setNodeWaiting(nodeId, waiting) {
  const node = nodeById(nodeId);
  if (!node) return;
  if (state.waitingBusy.has(nodeId)) {
    showToast("上一条等待标记还在保存，请稍候");
    return;
  }
  const before = {
    waiting: node.user?.waiting === true,
    waitingAt: node.user?.waitingAt ?? null
  };
  const token = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  waitingRequestTokens.set(nodeId, token);
  state.waitingBusy.add(nodeId);
  state.graph = patchUserNode(state.graph, nodeId, { waiting });
  waitingOptimistic.set(nodeId, { waiting, waitingAt: state.graph.nodes[nodeId].user.waitingAt });
  focusGraphSnapshot = null;
  renderHeader();
  renderTree();
  renderWaitingList();
  showToast(waiting ? "已标记等待反馈" : "已取消等待");
  let deferWaitingSettlement = false;
  try {
    await request("SG_PATCH_NODE", { nodeId, patch: { waiting } });
    if (waitingRequestTokens.get(nodeId) === token) {
      waitingOptimistic.delete(nodeId);
      await loadState().catch(() => scheduleReload());
    }
  } catch (error) {
    if (error?.code === "SG_REQUEST_TIMEOUT" && error.pendingResponse) {
      state.waitingBusy.delete(nodeId);
      deferWaitingSettlement = true;
      error.pendingResponse.then(() => {
        if (waitingRequestTokens.get(nodeId) !== token) return;
        waitingRequestTokens.delete(nodeId);
        waitingOptimistic.delete(nodeId);
        loadState().catch(() => {});
      }).catch(() => {
        if (waitingRequestTokens.get(nodeId) !== token) return;
        waitingRequestTokens.delete(nodeId);
        waitingOptimistic.delete(nodeId);
        stateLoadGeneration++;
        const current = nodeById(nodeId);
        if (current) {
          if (before.waiting) {
            current.user.waiting = true;
            current.user.waitingAt = before.waitingAt;
          } else {
            delete current.user.waiting;
            delete current.user.waitingAt;
          }
        }
        focusGraphSnapshot = null;
        renderHeader();
        renderTree();
        renderWaitingList();
        showToast("等待标记未保存，已回退", true);
      });
      return;
    }
    if (waitingRequestTokens.get(nodeId) !== token) return;
    waitingRequestTokens.delete(nodeId);
    waitingOptimistic.delete(nodeId);
    stateLoadGeneration++;
    const current = nodeById(nodeId);
    if (current) {
      if (before.waiting) {
        current.user.waiting = true;
        current.user.waitingAt = before.waitingAt;
      } else {
        delete current.user.waiting;
        delete current.user.waitingAt;
      }
    }
    focusGraphSnapshot = null;
    renderHeader();
    renderTree();
    renderWaitingList();
    showToast(`等待标记未保存，已回退：${error.message}`, true);
    return;
  } finally {
    if (!deferWaitingSettlement && waitingRequestTokens.get(nodeId) === token) {
      waitingRequestTokens.delete(nodeId);
    }
    state.waitingBusy.delete(nodeId);
    renderHeader();
  }
}

function waitingScopeLabel(node) {
  if (openSnapshotIds.has(node.id)) return "当前对话";
  const conversationId = effectiveMessageRefs(node)[0]?.conversationId;
  if (!conversationId || conversationId === "ctg-inbox") return "手动任务";
  return state.conversations?.[conversationId]?.title || "其他对话";
}

// Waiting navigation is local preview state. It never replaces the persisted
// focus or waits for the worker; Return simply resumes the original focus mode.
function focusWaitingNode(nodeId) {
  if (state.editingNodeId) { showToast("请先保存或取消当前编辑，再查看等待分支"); return; }
  if (!waitingPreview) waitingPreview = {
    nodeId, focusId: focusNode()?.id || null,
    manualFocusId: state.graph?.view?.userFocusNodeId || null,
  };
  else waitingPreview.nodeId = nodeId;
  state.branchChoice.clear();
  state.branchOffset.clear();
  state.selectedNodeId = nodeId;
  state.lastFocusNodeId = nodeId;
  focusGraphSnapshot = null;
  render();
  document.querySelector("#graph-scroll").scrollTop = 0;
}

// Every waiting task gets a row and a cancellation control; the list scrolls
// instead of truncating.
function renderSavedRewards() {
  elements.savedRewards?.remove();
}

function renderWaitingList() {
  const nodes = waitingTaskNodes(state.graph);
  elements.waitingList.hidden = nodes.length === 0;
  elements.waitingListCount.textContent = String(nodes.length);
  elements.waitingListItems.replaceChildren();
  if (!nodes.length) return;

  for (const node of nodes) {
    const open = openSnapshotIds.has(node.id);
    const item = createElement("div", "waiting-item");
    item.dataset.nodeId = node.id;
    item.addEventListener("contextmenu", event => {
      event.preventDefault(); event.stopPropagation(); beginEdit(node.id);
    });

    const title = createElement(
      "button",
      `waiting-item-title${open ? "" : " other"}`,
      effectiveTitle(node)
    );
    title.type = "button";
    title.title = open
      ? "查看等待任务"
      : `${waitingScopeLabel(node)} · 点击查看等待分支`;
    title.addEventListener("click", () => focusWaitingNode(node.id));
    const main = createElement("div", "waiting-item-main");
    main.append(title);
    const date = reminderLabel(node.user?.waitingReminder);
    if (date) {
      const time = createElement("time", "waiting-reminder-date", date);
      time.dateTime = node.user.waitingReminder;
      time.classList.toggle("overdue", reminderTime(node.user.waitingReminder) <= Date.now());
      main.append(time);
    }
    item.append(main);

    if (effectiveType(node) === "Task") {
      const complete = createElement("button", "waiting-item-complete", "完成");
      complete.type = "button";
      complete.title = "完成任务并选择奖励";
      complete.setAttribute("aria-label", `完成并领奖励：${effectiveTitle(node)}`);
      complete.addEventListener("click", async () => {
        complete.disabled = true;
        await completeTaskReward(request, node.id, showToast, scheduleReload);
        complete.disabled = false;
      });
      item.append(complete);
    }

    const cancel = createElement("button", "waiting-item-cancel", "取消");
    cancel.type = "button";
    cancel.title = "取消等待标记";
    cancel.setAttribute("aria-label", `取消等待：${effectiveTitle(node)}`);
    cancel.addEventListener("click", () => setNodeWaiting(node.id, false));
    item.append(cancel);
    elements.waitingListItems.append(item);
  }
}

function selectNode(nodeId) {
  const node = nodeById(nodeId);
  state.selectedNodeId = nodeId;
  if (node && effectiveType(node) === "Task" && isCollapsed(nodeId)) {
    state.collapsed.delete(nodeId);
    state.autoCollapsed.delete(nodeId);
    state.expandedTasks.add(nodeId);
    chrome.storage.local.set({
      [COLLAPSED_KEY]: [...state.collapsed],
      [AUTOCOLLAPSED_KEY]: [...state.autoCollapsed],
      [EXPANDED_TASKS_KEY]: [...state.expandedTasks]
    });
    renderTree();
    if (isAgentTaskNode(node)) void loadAgentTaskDetails(nodeId);
    return;
  }
  document.querySelectorAll(".semantic-node").forEach(element => {
    element.classList.toggle("selected", element.dataset.nodeId === nodeId);
  });
  const selected = document.querySelector(
    `.semantic-node[data-node-id="${CSS.escape(nodeId || "")}"]`
  );
  selected?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  if (node && effectiveType(node) === "Task" && isAgentTaskNode(node) &&
      state.agentTaskDetails.get(nodeId)?.state !== "loaded")
    void loadAgentTaskDetails(nodeId);
}

function beginEdit(nodeId) {
  if (!quickEditor.open(nodeId)) showToast("请先保存或取消当前编辑");
}

function cancelEdit() {
  const form = document.querySelector("form[data-editor-node-id]");
  if (form?.sgCanCancel?.() === false) return;
  const quick = quickEditor.cancel();
  if (state.newWaitingDraft && state.editingNodeId === state.newWaitingDraft.id) {
    removeWaitingTaskDraft();
    render();
    showToast(form?.sgWaitingOperation?.result ? "任务已保存，已关闭编辑" : "已取消新建，未写入任务图");
    return;
  }
  state.editingNodeId = null;
  state.editOriginal = null;
  if (quick) { renderHeader(); renderWaitingList(); return; }
  renderHeader();
  renderTree();
}

async function toggleCollapse(nodeId) {
  if (isCollapsed(nodeId)) {
    state.collapsed.delete(nodeId);
    state.autoCollapsed.delete(nodeId);
    if (effectiveType(nodeById(nodeId) || {}) === "Task") state.expandedTasks.add(nodeId);
  } else {
    state.collapsed.add(nodeId);
    state.expandedTasks.delete(nodeId);
  }
  await chrome.storage.local.set({
    [COLLAPSED_KEY]: [...state.collapsed],
    [AUTOCOLLAPSED_KEY]: [...state.autoCollapsed],
    [EXPANDED_TASKS_KEY]: [...state.expandedTasks]
  });
  renderTree();
}

async function addRelative(nodeId, mode) {
  const node = nodeById(nodeId);
  if (!node) return;
  const type =
    mode === "child"
      ? (["Project", "Goal", "Branch"].includes(effectiveType(node)) ? "Task" : defaultChildType(effectiveType(node)))
      : effectiveType(node);
  // 11-20: projects are never created by hand (stray Enter made empty 新项目).
  if (["Project", "Goal", "Branch"].includes(type)) {
    showToast("项目不能手动新建，只能新建任务或下级节点", true);
    return;
  }
  const parentId =
    mode === "child" ? node.id : effectiveParentId(node) || "";
  openNewDraft(type, parentId || null, false);
}

async function addWaitingTask() {
  openNewDraft("Task", null, true);
}

function openNewDraft(type, parentId, waiting) {
  if (state.newWaitingDraft || state.editingNodeId) {
    showToast("请先保存或取消当前编辑", true);
    return;
  }
  const draft = createWaitingTaskDraft(type, parentId, waiting);
  quickEditor.reset();
  state.newWaitingDraft = draft;
  state.graph = {
    ...state.graph,
    nodes: { ...state.graph.nodes, [draft.id]: draft }
  };
  state.selectedNodeId = draft.id;
  state.editingNodeId = draft.id;
  focusGraphSnapshot = null;
  render();
}

async function deleteSelected() {
  const node = nodeById(state.selectedNodeId);
  if (!node) return;
  const parentId = effectiveParentId(node);
  try {
    const response = await request("SG_DELETE_NODE", { nodeId: node.id });
    if (response.undo) {
      undoStack.push(response.undo);
      if (undoStack.length > 30) undoStack.shift();
    }
    state.selectedNodeId = parentId || null;
    state.editingNodeId = null;
    await loadState();
    showToast("已删除 · Ctrl+Z 可撤回");
  } catch (error) {
    showToast(error.message, true);
  }
}

async function undoDelete() {
  const undo = undoStack.at(-1);
  if (undo?.kind === "acceptance") { await acceptance.undo(undo); return; }
  undoStack.pop();
  if (!undo) {
    showToast("没有可撤回的验收或删除");
    return;
  }
  try {
    await request("SG_UNDELETE_NODE", { undo });
    state.selectedNodeId = undo.nodeId;
    state.editingNodeId = null;
    await loadState();
    showToast("删除已撤回");
  } catch (error) {
    showToast(error.message, true);
  }
}

async function performDrop(sourceId, targetId, position) {
  const target = nodeById(targetId);
  if (!target || sourceId === targetId) return;
  const children = childrenMap();
  let parentId;
  let index;
  if (position === "inside") {
    parentId = targetId;
    index = (children.get(targetId) || []).length;
  } else {
    parentId = effectiveParentId(target) || "";
    const siblings = sortedNodes(
      graphNodes().filter(
        (node) =>
          node.id !== sourceId &&
          effectiveParentId(node) === (parentId || null)
      )
    );
    const targetIndex = siblings.findIndex((node) => node.id === targetId);
    index = targetIndex + (position === "after" ? 1 : 0);
  }
  try {
    await request("SG_REPARENT_NODE", {
      nodeId: sourceId,
      parentId,
      index
    });
    state.selectedNodeId = sourceId;
    if (parentId) state.branchChoice.set(parentId, sourceId);
    await loadState();
  } catch (error) {
    showToast(error.message, true);
  }
}

async function jumpToEvidence(nodeId) {
  try {
    const response = await request("SG_GET_NODE_DETAILS", { nodeId });
    const evidence = response.details.evidence[0];
    if (!evidence) {
      showToast("这个节点没有来源消息");
      return;
    }
    const result = await request("SG_OPEN_EVIDENCE", {
      conversationId: evidence.conversationId,
      messageId: evidence.messageId
    });
    showToast(result.found ? "已定位到来源消息" : "已打开会话");
  } catch (error) {
    showToast(error.message, true);
  }
}

function moveSelection(direction) {
  const node = nodeById(state.selectedNodeId);
  if (!node) return;
  const children = childrenMap();
  if (direction === "parent") {
    const parent = nodeById(effectiveParentId(node));
    if (parent && state.visibleNodeIds.includes(parent.id)) {
      selectNode(parent.id);
    }
    return;
  }
  if (direction === "child") {
    const childNodes = children.get(node.id) || [];
    const child = preferredChild(node, childNodes, children);
    if (child) selectNode(child.id);
    return;
  }
  const index = state.visibleNodeIds.indexOf(node.id);
  const targetId =
    direction === "previous"
      ? state.visibleNodeIds[index - 1]
      : state.visibleNodeIds[index + 1];
  if (targetId) selectNode(targetId);
}

function openFullGraph() {
  chrome.tabs.create({ url: chrome.runtime.getURL("graph.html?focus=priority") });
}

elements.openFullGraph.addEventListener("click", openFullGraph);
elements.emptyOpenFull.addEventListener("click", openFullGraph);
elements.waitingAdd.addEventListener("click", addWaitingTask);

document.addEventListener("keydown", (event) => {
  if (
    event.target instanceof Element &&
    event.target.closest("input, textarea, select, form")
  ) {
    return;
  }
  if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === "z") {
    event.preventDefault();
    undoDelete();
    return;
  }
  if (event.key === "Enter") {
    event.preventDefault();
    if (state.selectedNodeId) addRelative(state.selectedNodeId, "sibling");
  }
  if (event.key === "Tab") {
    event.preventDefault();
    if (state.selectedNodeId) addRelative(state.selectedNodeId, "child");
  }
  if (event.key === "Delete" || event.key === "Backspace") {
    event.preventDefault();
    deleteSelected();
  }
  if (event.key === "F2" && state.selectedNodeId) {
    event.preventDefault();
    beginEdit(state.selectedNodeId);
  }
  if (event.key === "Escape") {
    if (state.editingNodeId) {
      cancelEdit();
    } else {
      selectNode(null);
    }
  }
  if (event.key === "ArrowLeft") moveSelection("parent");
  if (event.key === "ArrowRight") moveSelection("child");
  if (event.key === "ArrowUp") moveSelection("previous");
  if (event.key === "ArrowDown") moveSelection("next");
});

let reloadPending = false;
let reloadInFlight = false;
const presenceView = installPresenceView({ visible: () => !document.hidden && embeddedVisible });
function scheduleReload(delay = 32) {
  reloadPending = true;
  if (document.hidden || !embeddedVisible || reloadInFlight) return;
  clearTimeout(reloadTimer);
  reloadTimer = setTimeout(async () => {
    if (document.hidden || !embeddedVisible) return;
    reloadInFlight = true;
    reloadPending = false;
    try { await loadState(true); } catch (error) { console.error(error); }
    finally {
      reloadInFlight = false;
      if (reloadPending) scheduleReload();
    }
  }, delay);
}
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    clearWaitingNavigation();
    return;
  }
  scheduleReload();
});
window.addEventListener("message", (event) => {
  if (!embedded || event.source !== window.parent || event.origin !== parentOrigin) return;
  if (event.data?.type === "SG_PANEL_PAGE_CONTEXT" || event.data?.type === "SG_PANEL_VISIBILITY") {
    if (typeof event.data.url === "string") acceptPageContext(event.data.url);
  }
  if (event.data?.type !== "SG_PANEL_VISIBILITY") return;
  embeddedVisible = Boolean(event.data.visible);
  renderReplyChecks.refreshVisibility();
  void presenceView.refresh();
  if (!embeddedVisible) clearWaitingNavigation();
  else if (reloadPending) scheduleReload();
});
chrome.runtime.onMessage.addListener((message) => {
  if (message?.type !== "SG_STATE_CHANGED") return;
  scheduleReload();
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local") return;
  const visible = !document.hidden && embeddedVisible;
  if (state.graph && hasGraphRuntimeChanges(changes)) {
    state.graph = applyGraphRuntimeChanges(state.graph, changes);
    liveReplyRevision++;
    liveReplyProjection = { replyChecks: state.graph.replyChecks, tabToConversation: state.graph.tabToConversation,
      agentSessions: state.graph.agentSessions, priority: state.graph.priority };
    if (Object.keys(changes).every(isGraphRuntimeKey)) {
      if (!visible) { scheduleReload(); return; }
      const paths = graphRuntimePaths(changes);
      renderHeader();
      if (paths.some(path => ["replyChecks", "tabToConversation", "consoleReviewReceipts"].includes(path[0])))
        renderReplyChecks();
      if (paths.some(path => ["tabToConversation", "$nodeAgent", "$nodeMessageRefs"].includes(path[0]))) scheduleReload(32);
      return;
    }
  }
  // Message refs are graph content kept in shards: react to them like a graph write.
  const graphWritten = Boolean(changes["ctg:graph:v2"]) ||
    graphRuntimePaths(changes).some(path => path[0] === "$nodeMessageRefs");
  if (state.graph) {
    state.conversations = applyEvidenceSummaries(state.conversations, changes, state.graph);
    if (Object.keys(changes).every(key => key.startsWith("ctg:evidence:"))) {
      if (visible) renderHeader();
      else scheduleReload();
      return;
    }
  }
  const rawIncomingGraph = changes["ctg:graph:v2"]?.newValue;
  const incomingGraph = rawIncomingGraph?.graphRuntimeBase || rawIncomingGraph?._graphRuntimeBase
    ? { ...rawIncomingGraph, replyChecks: undefined, tabToConversation: undefined } : rawIncomingGraph;
  const incomingSessions = changes[AGENT_SESSIONS_KEY];
  if (incomingGraph || incomingSessions) {
    liveReplyRevision++;
    liveReplyProjection = {
      replyChecks: incomingGraph?.replyChecks || state.graph?.replyChecks || {},
      tabToConversation: incomingGraph?.tabToConversation || state.graph?.tabToConversation || {},
      agentSessions: incomingSessions ? mergeLiveAgentSessions(
        incomingGraph?.agentSessions || state.graph?.agentSessions, incomingSessions.newValue || {}) :
        (incomingGraph?.agentSessionsStorageVersion === 1
        ? state.graph?.agentSessions : incomingGraph?.agentSessions) || {},
      priority: incomingGraph?.priority || state.graph?.priority || {},
    };
  }
  if ((incomingGraph || incomingSessions) && state.graph) {
    // Keep the live projection current even while hidden, but only paint it
    // when visible. The worker's overlay queue has its own immediate sync.
    state.graph = {
      ...state.graph,
      ...liveReplyProjection,
    };
    if (visible) renderReplyChecks();
    else scheduleReload();
  }
  if (incomingSessions && !incomingGraph && !graphWritten &&
      agentSessionsSignature(incomingSessions.oldValue) === agentSessionsSignature(incomingSessions.newValue)) return;
  if (!graphWritten && !Object.keys(changes).some(key => key === AGENT_SESSIONS_KEY ||
      key === COLLAPSED_KEY || key === AUTOCOLLAPSED_KEY || key === EXPANDED_TASKS_KEY ||
      key.startsWith("ctg:evidence:"))) return;
  if (changes[COLLAPSED_KEY]) {
    state.collapsed = new Set(changes[COLLAPSED_KEY].newValue || []);
  }
  if (changes[AUTOCOLLAPSED_KEY]) {
    state.autoCollapsed = new Set(
      changes[AUTOCOLLAPSED_KEY].newValue || []
    );
  }
  if (changes[EXPANDED_TASKS_KEY])
    state.expandedTasks = new Set(changes[EXPANDED_TASKS_KEY].newValue || []);
  const graphChanged = Boolean(graphWritten ||
    changes[COLLAPSED_KEY] || changes[AUTOCOLLAPSED_KEY] || changes[EXPANDED_TASKS_KEY]);
  scheduleReload(graphChanged ? 32 : 300);
});

async function initialize() {
  const stored = await chrome.storage.local.get([
    COLLAPSED_KEY,
    AUTOCOLLAPSED_KEY,
    EXPANDED_TASKS_KEY
  ]);
  state.collapsed = new Set(stored[COLLAPSED_KEY] || []);
  state.autoCollapsed = new Set(stored[AUTOCOLLAPSED_KEY] || []);
  state.expandedTasks = new Set(stored[EXPANDED_TASKS_KEY] || []);
  await refreshPageContext();
  await loadState(true);
  const installTools = async () => {
    const [{ installFocusFlowHandoff }, { installHerdrPanel }] = await Promise.all([
      import("./focusflow-handoff.js"),
      import("./herdr-panel.js")
    ]);
    installFocusFlowHandoff(() => state, elements.panelTools);
    installHerdrPanel(() => state, elements.panelTools, { queueOnly: true });
    document.documentElement.dataset.sgToolsReady = "true";
  };
  const deferredStart = () => {
    installTools().catch((error) => console.error("侧栏工具加载失败", error));
    loadState().catch(console.error);
  };
  if ("requestIdleCallback" in window) {
    requestIdleCallback(deferredStart, { timeout: 220 });
  } else {
    setTimeout(deferredStart, 0);
  }
}

initialize().catch((error) => {
  showToast(error.message, true);
  console.error(error);
});
import { installPresenceView } from "./herdr-presence-view.js";
import { AGENT_SESSIONS_KEY, agentSessionsSignature, mergeLiveAgentSessions } from "./graph-storage.js";
import { hasGraphRuntimeChanges, applyGraphRuntimeChanges, graphRuntimePaths, isGraphRuntimeKey } from "./graph-runtime.js";
