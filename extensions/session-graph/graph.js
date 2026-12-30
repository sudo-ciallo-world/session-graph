import { handleDeleteShortcut, rememberDelete } from "./graph-delete-shortcut.js";
import { createVisibleRefresh } from "./visible-refresh.js";
import {
  NODE_STATUSES,
  NODE_TYPES,
  activeNowIds,
  applyUserNodeDrop,
  cleanText,
  effectiveFocusNodeId,
  effectiveMessageRefs,
  effectiveOrder,
  effectiveParentId,
  effectiveStatus,
  effectiveSummary,
  effectiveTitle,
  effectiveType,
  effectiveUserPriority,
  hasUserOrder,
  isNodeHidden,
  isNodeWaiting,
  normalizeUserPriority,
  patchUserNode,
  waitingTaskNodes,
  openConversationNodeIds,
  inboxConversationNodeIds,
  dependencyIndex
} from "./graph-core.js";
import { applyManualNodeDrop } from "./priority-core.js";
import { goalChannelLabel, normalizeGoalChannel, GOAL_CHANNEL_IDS, GOAL_CHANNEL_LABELS } from "./goal-channels.js";
import { createReminderField, createLazyRelations, createQuickEditor, enhanceEditor, saveWaitingDraft } from "./editor-tools.js";
import { reminderLabel, reminderTime } from "./waiting-reminder-time.js";
import { taskPresentation, waitingAttentionOrder, waitingPresentation, inactiveAgentNodeIds, LANES, laneOf, tidyOrder } from "./task-presentation.js";
import { installGraphLegend } from "./graph-legend.js";
import { renderDailyUsage } from "./usage-daily-view.js";
import { renderRoleModels } from "./role-models-view.js";
installGraphLegend();
import { semanticAdapter, FAST_PASS_VERTEX_ONLY, FAST_PASS_LANE } from "./semantic-adapter.js";
import { REORGANIZATION_REPLY_INTERVAL } from "./reorganization-safety.js";
import { installFocusFlowHandoff } from "./focusflow-handoff.js";
import { agentTaskStatusLabel } from "./herdr-source.js";
import { nodeFocusTarget, sessionFocusTarget, taskBindingIndex } from "./agent-focus.js";
import { nodeWebFocus, webFocusIndex } from "./web-focus.js";
import { bindWebSourceChip } from "./web-focus-ui.js";
import { pendingSource } from "./pending-source.js";
import { sourceLogo } from "./pending-source-ui.js";
import { agentKindOf, agentMark, agentName } from "./agent-mark.js";
import { sourceSyncLabel } from "./conversation-presence.js";
import { inboxTaskNodes, inboxTaskIndex, inboxNodeState, inboxItemState, partitionInboxItems, currentTaskRows, hydrateInboxTasks } from "./inbox-task.js";
import {
  getBackupDirectory,
  isDownloadBackup,
  pickBackupDirectory,
  supportsDirectoryBackup,
  writeMarkdownBackup
} from "./capture-storage.js";

const COLLAPSED_KEY = "ctg:ui:collapsed:v1";
const AUTOCOLLAPSED_KEY = "ctg:ui:autocollapsed:v1";
const WAITING_EXPANDED_KEY = "ctg:ui:waiting-expanded:v1";
const QUICK_INBOX_DRAFT_KEY = "ctg:quick-inbox-draft:v1";
const SVG_NS = "http://www.w3.org/2000/svg";

import { createOptimisticEdits } from "./optimistic-edits.js";
import { highestPriorityNodeId } from "./reply-checks.js";
import { createPriorityPicker, priorityBadge } from "./priority-picker.js";
import { completeTaskReward } from "./complete-task-reward.js";
import { graphData } from "./core-graph-data.js";
import { prerequisitesFirst } from "./logical-order.js";
import { shareGraphTree, graphTreeIdentity } from "./graph-render-cache.js";
import { beginGraphInteraction, endGraphInteraction, deferGraphWork } from "./graph-interaction.js";
import { reconcileChildren, intersectsViewport } from "./graph-dom.js";
import { createViewLoader, mergeConversationStatistics } from "./view-loader.js";
const decisionDrafts = new Map();
import { EXECUTION_PHASES } from "./task-routing-core.js";
import { decisionQueue, aiExcludedTaskIds } from "./decision-queue.js";
const state = {
  graph: null,
  conversations: {},
  inbox: { version: 1, items: [] },
  taskquay: {},
  priorityPreferences: "",
  collapsed: new Set(),
  autoCollapsed: new Set(),
  expandedContainers: new Set(),
  waitingExpanded: new Set(),
  foldedWaiting: new Set(),
  selectedNodeId: null,
  multiSelectedIds: new Set(),
  marquee: null,
  editingNodeId: null,
  editOriginal: null,
  dragNodeId: null,
  dropTarget: null,
  scale: 1,
  panX: 24,
  panY: 24,
  didInitialFit: false,
  modelSettings: null,
  backupDirectory: null,
  pendingInboxId: "",
  activeRail: "inbox",
  waitingScopeIds: new Set(),
  waitingRootIds: new Set(),
  taskPresentation: new Map(),
  viewFilter: "open",
  taskFilter: { status: [], source: [], time: [] },
  filterContextIds: new Set(),
  showAccepted: false,
  peekNodeId: null,
  closedBranchIds: new Set(),
  // Settled cards (accepted, or judged resolved) stay out of the tree; a Task opens its own on request.
  settledCounts: new Map(),
  settledShown: new Set(),
  layoutParents: new Map(),
  scopeTasks: [],
  openCardCount: 0,
  waitingBusy: new Set(),
  newWaitingDraft: null
};

const undoStack = [];
const edits = createOptimisticEdits({ state, render: renderEditedState, request, toast: showToast });
const quickEditor = createQuickEditor({ state, nodeById, createEditor, cancel: cancelEdit });
let hiddenFullRead = false;
const visibleRefresh = createVisibleRefresh(() => {
  clearTimeout(reloadTimer);
  reloadTimer = setTimeout(() => {
    const initial = !hiddenFullRead;
    hiddenFullRead = false;
    loadState(initial).catch(console.error);
  }, 80);
});
function scheduleReload() { visibleRefresh.request(); }
function renderEditedState() {
  if (!state.editingNodeId) {
    quickEditor.reset(); endGraphInteraction("quick-editor"); render(); scheduleReload(); return;
  }
  if (!quickEditor.sync()) render();
  else scheduleReload();
}
installFocusFlowHandoff(() => state, document.querySelector(".selection-actions"));

// Acceptance folds only closed Task-level branches. An accepted card below a
// Task stays open and faded, even if an older build recorded it as folded.
function isCollapsed(nodeId) {
  return state.collapsed.has(nodeId) ||
    (state.autoCollapsed.has(nodeId) && state.closedBranchIds.has(nodeId) &&
      !(state.viewFilter === "open" && inboxIds().has(nodeId)));
}

// A waiting branch arrives folded: the shelf shows the waiting task itself and
// nothing under it, so one blocked node never spreads a whole subtree over the
// canvas. Opening a branch is a per-branch decision the user makes by hand, and
// every non-waiting node keeps the ordinary manual collapse state.
function isFolded(nodeId) {
  if (state.filterContextIds.has(nodeId)) return false;
  if (state.waitingRootIds.has(nodeId)) return !state.waitingExpanded.has(nodeId);
  return isCollapsed(nodeId) ||
    // One level at a time: every card opens folded and shows how many cards sit below it.
    !state.expandedContainers.has(nodeId) ||
    state.foldedWaiting.has(nodeId);
}

// Waiting branches are collapse-by-default on every load, so their expansion is
// deliberately NOT persisted: `waitingExpanded` lives only in this session.
function persistCollapseState() {
  return chrome.storage.local
    .set({
      [COLLAPSED_KEY]: [...state.collapsed],
      [AUTOCOLLAPSED_KEY]: [...state.autoCollapsed]
    })
    .catch(() => {});
}

const elements = {
  syncStatus: document.querySelector("#sync-status"),
  semanticStatus: document.querySelector("#semantic-status"),
  zoomOut: document.querySelector("#zoom-out"),
  zoomIn: document.querySelector("#zoom-in"),
  zoomValue: document.querySelector("#zoom-value"),
  fitGraph: document.querySelector("#fit-graph"),
  settingsButton: document.querySelector("#settings-button"),
  viewFilter: document.querySelector("#view-filter"),
  taskFilterToggle: document.querySelector("#task-filter-toggle"),
  taskFilterPanel: document.querySelector("#task-filter-panel"),
  toolbarMore: document.querySelector("#toolbar-more"),
  toolbarMoreMenu: document.querySelector("#toolbar-more-menu"),
  toggleAccepted: document.querySelector("#toggle-accepted"),
  viewport: document.querySelector("#viewport"),
  camera: document.querySelector("#camera"),
  graphLayer: document.querySelector("#graph-layer"),
  relationLayer: document.querySelector("#relation-layer"),
  relationLabelLayer: document.querySelector("#relation-label-layer"),
  emptyState: document.querySelector("#empty-state"),
  emptyAdd: document.querySelector("#empty-add"),
  settingsDrawer: document.querySelector("#settings-drawer"),
  closeSettings: document.querySelector("#close-settings"),
  metricActive: document.querySelector("#metric-active"),
  metricCalls: document.querySelector("#metric-calls"),
  metricTokens: document.querySelector("#metric-tokens"),
  metricDuration: document.querySelector("#metric-duration"),
  metricInterval: document.querySelector("#metric-interval"),
  metricFailures: document.querySelector("#metric-failures"),
  recentCalls: document.querySelector("#recent-calls"),
  modelForm: document.querySelector("#model-form"),
  modelProvider: document.querySelector("#model-provider"),
  endpointSettings: document.querySelector("#endpoint-settings"),
  modelPreset: document.querySelector("#model-preset"),
  modelBaseUrl: document.querySelector("#model-base-url"),
  modelName: document.querySelector("#model-name"),
  modelApiKeys: document.querySelector("#model-api-keys"),
  modelReasoning: document.querySelector("#model-reasoning"),
  modelTemperature: document.querySelector("#model-temperature"),
  modelMaxConcurrency: document.querySelector("#model-max-concurrency"),
  modelStrictSchema: document.querySelector("#model-strict-schema"),
  modelConfigStatus: document.querySelector("#model-config-status"),
  testModel: document.querySelector("#test-model"),
  rebuildRelations: document.querySelector("#rebuild-relations"),
  toast: document.querySelector("#toast"),
  priorityStatus: document.querySelector("#priority-status"),
  priorityCount: document.querySelector("#priority-count"),
  inboxPanel: document.querySelector("#inbox-panel"),
  priorityList: document.querySelector("#priority-list"),
  priorityEmpty: document.querySelector("#priority-empty"),
  excludedSection: document.querySelector("#excluded-section"),
  excludedCount: document.querySelector("#excluded-count"),
  excludedList: document.querySelector("#excluded-list"),
  inboxList: document.querySelector("#inbox-list"),
  inboxHistory: document.querySelector("#inbox-history"),
  inboxHistoryList: document.querySelector("#inbox-history-list"),
  inboxHistoryCount: document.querySelector("#inbox-history-count"),
  quickInboxText: document.querySelector("#quick-inbox-text"),
  quickInboxPriority: document.querySelector("#quick-inbox-priority"),
  quickInboxDraftStatus: document.querySelector("#quick-inbox-draft-status"),
  saveQuickInbox: document.querySelector("#save-quick-inbox"),
  openCapturePage: document.querySelector("#open-capture-page"),
  reviewModel: document.querySelector("#review-model"),
  reviewSummary: document.querySelector("#review-summary"),
  priorityChanges: document.querySelector("#priority-changes"),
  questionCount: document.querySelector("#question-count"),
  priorityQuestionList: document.querySelector("#priority-question-list"),
  priorityReviewCount: document.querySelector("#priority-review-count"),
  priorityPreferences: document.querySelector("#priority-preferences"),
  savePriorityPreferences: document.querySelector("#save-priority-preferences"),
  priorityPreferencesStatus: document.querySelector("#priority-preferences-status"),
  priorityDiffSection: document.querySelector("#priority-diff-section"),
  priorityDiffSummary: document.querySelector("#priority-diff-summary"),
  priorityDiffReason: document.querySelector("#priority-diff-reason"),
  priorityDiff: document.querySelector("#priority-diff"),
  applyPriorityDiff: document.querySelector("#apply-priority-diff"),
  dismissPriorityDiff: document.querySelector("#dismiss-priority-diff"),
  chooseBackupDirectory: document.querySelector("#choose-backup-directory"),
  backupDirectoryStatus: document.querySelector("#backup-directory-status"),
  reorganizationCounter: document.querySelector("#reorganization-counter"),
  reorganizationForm: document.querySelector("#reorganization-form"),
  reorganizationProvider: document.querySelector("#reorganization-provider"),
  reorganizationEndpointSettings: document.querySelector("#reorganization-endpoint-settings"),
  reorganizationBaseUrl: document.querySelector("#reorganization-base-url"),
  reorganizationModel: document.querySelector("#reorganization-model"),
  reorganizationApiKeys: document.querySelector("#reorganization-api-keys"),
  reorganizationReasoning: document.querySelector("#reorganization-reasoning"),
  reorganizationTemperature: document.querySelector("#reorganization-temperature"),
  reorganizationMaxConcurrency: document.querySelector("#reorganization-max-concurrency"),
  reorganizationStrictSchema: document.querySelector("#reorganization-strict-schema"),
  reorganizationStatus: document.querySelector("#reorganization-status"),
  testReorganization: document.querySelector("#test-reorganization"),
  runQuickOrganize: document.querySelector("#run-quick-organize"),
  quickOrganizeStatus: document.querySelector("#quick-organize-status"),
  runReorganization: document.querySelector("#run-reorganization"),
  manualReorganizationStatus: document.querySelector("#manual-reorganization-status"),
};

const TYPE_ORDER = Object.fromEntries(
  NODE_TYPES.map((type, index) => [type, index])
);

let reloadTimer = null;
let toastTimer = null;
let panning = null;

function createElement(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

// Status tone decides how loudly a card asks for the user: "action" and
// "review" need a human, "running" and "dormant" do not.
const STATUS_TONES = {
  "等你回答": ["action", "Agent 在等你回答，需要你处理"],
  "成果待验收": ["review", "Agent 已交付，等你验收"],
  "Agent 执行中": ["running", "Agent 正在执行，暂时不用管"],
  "正在执行": ["running", "Agent 正在执行，暂时不用管"],
  "状态待核对": ["unknown", "超过 90 秒未确认来源状态，结果不可信"],
  "Agent 已休眠": ["dormant", "会话已休眠，不会自动推进"],
  "空闲": ["dormant", "Agent 空闲，没有新成果"],
  "等待中": ["waiting", "已设为等待，暂不推进"],
  "已验收": ["done", "已验收"],
  "当前": ["active", "当前正在推进"],
  "已暂停": ["waiting", "已暂停"],
  "已完成": ["done", "已解决"],
  "刚重排": ["moved", "最近一次 15 轮整理把它移到了这里"],
};

function createStatusPill(label) {
  const [tone, hint] = STATUS_TONES[label] || ["normal", ""];
  const pill = createElement("span", "node-status");
  pill.dataset.tone = tone;
  if (hint) pill.title = hint;
  pill.append(createElement("span", "status-dot"), document.createTextNode(label));
  return pill;
}

function nodeStatusLabel(node) {
  return state.waitingScopeIds.has(node.id) ? "等待中" :
    agentTaskStatusLabel(state.graph, node) || statusLabel(effectiveStatus(node));
}

// Toolbar task filter: pick attribute values (status, source).
// Values inside one group widen the match, groups narrow it. Matching tasks keep
// their ancestors (the tree still reads as a tree) and their own children.
const TASK_FILTER_GROUPS = [
  ["status", "当前状态"], ["source", "来源"],
];
const STATUS_FACETS = {
  "等你回答": "要我处理", "成果待验收": "要我处理", "Agent 执行中": "Agent 在跑", "正在执行": "Agent 在跑",
  "当前": "我在推进", "等待中": "等待中", "已暂停": "等待中", "空闲": "Agent 停着", "Agent 已休眠": "Agent 停着",
  "状态待核对": "状态待核对",
};
const FACET_HINTS = {
  "要我处理": "Agent 在等你回答，或成果等你验收", "Agent 在跑": "Agent 正在执行，暂时不用管",
  "我在推进": "你标成「当前」的任务", "等待中": "设了等待或暂停，在等外部结果",
  "Agent 停着": "Agent 空闲或已休眠，不会自己推进", "状态待核对": "来源状态超过 90 秒没确认",
  "没人在做": "没有 Agent 在跑，也没设当前或等待",
  "无来源": "卡片上没有任何来源标签", "Inbox": "从 Inbox 收进来的任务", "手动创建": "你自己新建的任务",
};
const TASK_FILTER_KEY = "ctg:task-filter:v2";

function emptyTaskFilter() {
  return Object.fromEntries(TASK_FILTER_GROUPS.map(([key]) => [key, []]));
}

// Jump targets index bindings and merges once per render, not once per card.
// Each render starts fresh, so a graph edited in place is never read stale.
let focusIndex = null;
function focusIndexes() {
  if (focusIndex?.graph !== state.graph) focusIndex = { graph: state.graph, web: webFocusIndex(state.graph), agent: taskBindingIndex(state.graph) };
  return focusIndex;
}
function webFocusFor(nodeId) {
  const { web } = focusIndexes();
  return nodeWebFocus(state.graph, nodeId, state.conversations,
    web.bindingIds.get(nodeId) || [], web.mergedSources.get(nodeId) || []);
}
function agentFocusFor(nodeId) {
  return nodeFocusTarget(state.graph, nodeId, focusIndexes().agent.get(nodeId) || []);
}

function taskFacets(node) {
  const presentation = state.taskPresentation?.get(node.id);
  // Same fallbacks as the card's 来源 row, so a filter never disagrees with the card.
  const source = (presentation?.webSources || []).map(item => item.label);
  const web = source.length ? null : webFocusFor(node.id);
  if (web) source.push(web.target?.url?.includes("claude.ai") ? "Claude 网页" : "GPT 网页");
  for (const item of presentation?.agents || []) source.push(agentKindOf(item.agent) ? agentName(item.agent) : "其它 Agent");
  const jump = presentation?.agents?.length ? null : agentFocusFor(node.id);
  if (jump?.enabled) source.push(agentKindOf(jump.agent) ? agentName(jump.agent) : "其它 Agent");
  if (!source.length) source.push(presentation?.provenance === "收件箱" ? "Inbox" : presentation?.provenance || "无来源");
  return {
    status: [STATUS_FACETS[nodeStatusLabel(node)] || "没人在做"],
    source: [...new Set(source)],
  };
}

function taskFilterActive() {
  return Object.values(state.taskFilter).some(values => values.length);
}

function renderTaskFilter(tasks) {
  const counts = emptyTaskFilter();
  for (const group of Object.keys(counts)) counts[group] = {};
  for (const facets of tasks.map(taskFacets)) {
    for (const [group, values] of Object.entries(facets)) {
      for (const value of values) counts[group][value] = (counts[group][value] || 0) + 1;
    }
  }
  const selected = Object.values(state.taskFilter).reduce((sum, values) => sum + values.length, 0);
  elements.taskFilterToggle.replaceChildren(document.createTextNode("筛选"),
    ...(selected ? [createElement("strong", "", String(selected))] : []));
  elements.taskFilterToggle.classList.toggle("active", selected > 0);
  const groups = [];
  for (const [group, label] of TASK_FILTER_GROUPS) {
    const chosen = state.taskFilter[group];
    const values = [...new Set([...Object.keys(counts[group]), ...chosen])];
    if (!values.length) continue;
    const row = createElement("div", "task-filter-group");
    row.append(createElement("span", "task-filter-label", label));
    const chips = createElement("div", "task-filter-chips");
    for (const value of values) {
      const chip = createElement("button", "task-filter-chip");
      chip.type = "button";
      chip.dataset.group = group; chip.dataset.value = value;
      chip.setAttribute("aria-pressed", String(chosen.includes(value)));
      if (FACET_HINTS[value]) chip.title = FACET_HINTS[value];
      chip.append(createElement("span", "", value), createElement("strong", "", String(counts[group][value] || 0)));
      chip.addEventListener("click", () => {
        state.taskFilter[group] = chosen.includes(value) ? chosen.filter(item => item !== value) : [...chosen, value];
        saveTaskFilter();
      });
      chips.append(chip);
    }
    row.append(chips);
    groups.push(row);
  }
  const clear = createElement("button", "task-filter-clear", "清除筛选");
  clear.type = "button"; clear.disabled = !selected;
  clear.addEventListener("click", () => { state.taskFilter = emptyTaskFilter(); saveTaskFilter(); });
  elements.taskFilterPanel.replaceChildren(...groups, clear);
}

function saveTaskFilter() {
  try { localStorage.setItem(TASK_FILTER_KEY, JSON.stringify(state.taskFilter)); } catch {}
  state.didInitialFit = false;
  renderGraph();
}

function applyStatusFilter(nodes) {
  const tasks = nodes.filter(node => ["Task", "Project"].includes(effectiveType(node)));
  renderTaskFilter(tasks);
  state.filterContextIds = new Set();
  if (!taskFilterActive()) return nodes;
  const children = new Map();
  for (const node of nodes) {
    const parentId = effectiveParentId(node);
    if (!children.has(parentId)) children.set(parentId, []);
    children.get(parentId).push(node);
  }
  const keep = new Set(), matched = new Set();
  for (const node of tasks) {
    const facets = taskFacets(node);
    if (!Object.entries(state.taskFilter).every(([group, values]) =>
      !values.length || facets[group].some(value => values.includes(value)))) continue;
    matched.add(node.id);
    let current = node;
    while (current && !keep.has(current.id)) {
      keep.add(current.id);
      current = nodeById(effectiveParentId(current));
    }
    const stack = [...(children.get(node.id) || [])];
    while (stack.length) {
      const child = stack.pop();
      if (keep.has(child.id)) continue;
      keep.add(child.id);
      stack.push(...(children.get(child.id) || []));
    }
  }
  for (const node of nodes) {
    if (!keep.has(node.id) || matched.has(node.id)) continue;
    let current = node;
    while ((current = nodeById(effectiveParentId(current))) && !matched.has(current.id));
    if (!current) state.filterContextIds.add(node.id);
  }
  return nodes.filter(node => keep.has(node.id));
}

// Source chips are the jump buttons: web chips open the chat (a list when
// several chats feed the task), agent chips bring up the Herdr session.
// 2026-11-20: where the card itself was made is a chip too (悬浮窗 like Inbox).
const ORIGIN_CHIPS = {
  "收件箱": ["inbox", "src-inbox", "Inbox", "从 Inbox（含手机极简待办）收进来的任务"],
  "悬浮窗": ["desk", "src-desk", "悬浮窗", "在悬浮窗里新建的任务"],
  "手动创建": ["manual", "src-manual", "手动", "在主面板手动新建的任务"],
};
const SUMMARY_ORDER = ["gpt_web", "claude_web", "agent:claude", "agent:codex", "agent:agy", "agent:omp", "agent", "inbox", "desk", "manual"];

// Every card's own sources (open chats, open agents, where it was made) rolled
// up into each ancestor, deduped by id. Built once per presentation.
let descendantSourceCache = { presentation: null, graph: null, map: new Map() };
function descendantSources(nodeId) {
  const presentation = state.taskPresentation;
  if (descendantSourceCache.presentation !== presentation || descendantSourceCache.graph !== state.graph) {
    const map = new Map();
    for (const node of Object.values(state.graph?.nodes || {})) {
      if (isNodeHidden(node) || node.user?.accepted === true) continue;
      const row = presentation?.get(node.id);
      const own = [];
      for (const source of row?.webSources || [])
        own.push([`web:${source.id}`, /claude/i.test(source.label || "") ? "claude_web" : "gpt_web"]);
      for (const agent of row?.agents || []) own.push([`agent:${agent.id}`, SUMMARY_ORDER.includes(`agent:${agent.agent}`) ? `agent:${agent.agent}` : "agent"]);
      const origin = ORIGIN_CHIPS[row?.provenance];
      if (origin) own.push([`origin:${node.id}`, origin[0]]);
      if (!own.length) continue;
      const seen = new Set([node.id]);
      let parent = nodeById(effectiveParentId(node));
      while (parent && !seen.has(parent.id)) {
        seen.add(parent.id);
        if (!map.has(parent.id)) map.set(parent.id, new Map());
        for (const [id, kind] of own) map.get(parent.id).set(id, kind);
        parent = nodeById(effectiveParentId(parent));
      }
    }
    descendantSourceCache = { presentation, graph: state.graph, map };
  }
  return descendantSourceCache.map.get(nodeId) || null;
}

// Chips for what lives below a card, minus what the card already shows itself.
function belowSourceSummary(nodeId, presentation) {
  const below = descendantSources(nodeId);
  if (!below?.size) return [];
  const shown = new Set([
    ...(presentation?.webSources || []).map(source => `web:${source.id}`),
    ...(presentation?.agents || []).map(agent => `agent:${agent.id}`),
  ]);
  const counts = new Map();
  for (const [id, kind] of below) if (!shown.has(id)) counts.set(kind, (counts.get(kind) || 0) + 1);
  return SUMMARY_ORDER.filter(kind => counts.has(kind)).map(kind => ({ kind, count: counts.get(kind) }));
}

const SUMMARY_LABELS = {
  gpt_web: ["GPT 网页", "个 GPT 网页会话"], claude_web: ["Claude 网页", "个 Claude 网页会话"],
  agent: ["Agent", "个 Agent 会话"], inbox: ["Inbox", "个从 Inbox 来的任务"],
  desk: ["悬浮窗", "个在悬浮窗新建的任务"], manual: ["手动", "个手动新建的任务"],
};
function createSummaryChip({ kind, count }) {
  const chip = createElement("span", "source-chip source-sum");
  const local = kind.startsWith("agent:") ? kind.slice(6) : "";
  const [label, unit] = local ? [agentName(local), `个 ${agentName(local)} 会话`] : SUMMARY_LABELS[kind];
  chip.title = `下面有 ${count} ${unit}`;
  if (kind === "gpt_web" || kind === "claude_web") {
    chip.dataset.source = "web";
    const brand = pendingSource({ sourceKind: kind });
    chip.dataset.brand = kind;
    chip.style.setProperty("--brand", brand.color);
    const logo = sourceLogo(brand);
    const mark = logo ? createElement("span", "source-chip-icon") : icon("src-web", "source-chip-icon");
    if (logo) mark.append(logo);
    chip.append(mark);
  } else if (local) {
    chip.dataset.source = "agent";
    chip.dataset.agent = local;
    chip.append(agentIcon(local));
  } else {
    chip.dataset.source = kind;
    chip.append(icon(kind === "agent" ? "src-agent" : ORIGIN_CHIPS[{ inbox: "收件箱", desk: "悬浮窗", manual: "手动创建" }[kind]][1], "source-chip-icon"));
  }
  chip.append(document.createTextNode(label), createElement("b", "source-sum-count", String(count)));
  return chip;
}

function agentIcon(kind) {
  const mark = createElement("span", "source-chip-icon");
  mark.append(agentMark(kind));
  return mark;
}

function createSourceRow(webSources = [], agents = [], webFocus = null, agentFocus = null, provenance = "", below = []) {
  if (!webSources.length && webFocus) {
    const label = webFocus.target?.url?.includes("claude.ai") ? "Claude 网页" : "GPT 网页";
    webSources = [{ id: webFocus.target?.conversationId || "", url: webFocus.target?.url || "", label }];
  }
  if (!agents.length && agentFocus?.enabled)
    agents = [{ id: agentFocus.target?.conversationId || "", agent: agentFocus.agent || "", label: "", title: "Agent 会话" }];
  const origin = ORIGIN_CHIPS[provenance];
  if (!webSources.length && !agents.length && !origin && !below.length) return null;
  const row = createElement("span", "node-source");
  if (origin) {
    const chip = createElement("span", "source-chip");
    chip.dataset.source = origin[0];
    chip.title = origin[3];
    chip.append(icon(origin[1], "source-chip-icon"), document.createTextNode(origin[2]));
    row.append(chip);
  }
  const several = webFocus?.choices?.length > 1;
  for (const source of several ? webSources.slice(0, 1) : webSources) {
    const chip = createElement("a", "source-chip");
    chip.dataset.source = "web";
    if (source.url) chip.href = source.url;
    // Same white chip + brand logo as the FocusFlow overlay's source rows.
    const brand = pendingSource({ conversationId: source.id || webFocus?.target?.conversationId || "",
      sourceKind: /claude/i.test(source.label || "") ? "claude_web" : "gpt_web" });
    chip.dataset.brand = brand.sourceKind;
    chip.style.setProperty("--brand", brand.color);
    const logo = sourceLogo(brand);
    const mark = logo ? createElement("span", "source-chip-icon") : icon("src-web", "source-chip-icon");
    if (logo) mark.append(logo);
    chip.append(mark,
      document.createTextNode(several ? `${source.label || "GPT 网页"} · ${webFocus.choices.length}` : source.label || "GPT 网页"));
    const own = !several && source.id && source.url ? { enabled: true, target: { conversationId: source.id, url: source.url } } : webFocus;
    row.append(bindWebSourceChip(chip, own, request, showToast, async () => {
      try { await request("SG_OPEN_EVIDENCE", { conversationId: source.id }); }
      catch { showToast("网页已关闭，请刷新来源状态", true); }
    }));
  }
  for (const agent of agents) {
    const chip = createElement("a", "source-chip");
    const kind = agentKindOf(agent.agent);
    chip.dataset.source = "agent";
    chip.dataset.agent = kind || "agent";
    chip.href = chrome.runtime.getURL("agent-session.html") + "?conversation=" + encodeURIComponent(agent.id);
    chip.target = "_blank";
    const session = state.graph?.agentSessions?.[agent.id];
    const focus = session ? sessionFocusTarget(session) : agentFocus;
    chip.title = `${agent.label ? `${agent.label}\n` : ""}${focus?.enabled ? "点一下跳到这个会话" : focus?.reason || agent.title}`;
    // The Agent's name is the label; the session title only tells two sessions of the same Agent apart.
    const twins = agents.filter(other => other.agent === agent.agent).length > 1 && agent.label;
    chip.append(agentIcon(kind), document.createTextNode(twins ? `${agentName(kind)} · ${agent.label.slice(0, 10)}${agent.label.length > 10 ? "…" : ""}` : agentName(kind)));
    chip.addEventListener("click", async event => {
      event.stopPropagation();
      if (!focus?.enabled) return;
      event.preventDefault();
      try {
        const result = await request("SG_FF_AGENT_FOCUS", focus.target);
        showToast(result.message || "已跳到 Herdr 对应会话");
      } catch (error) { showToast(error.message, true); }
    });
    row.append(chip);
  }
  if (below.length) {
    const group = createElement("span", "source-sum-group");
    group.title = "下面各级卡片的来源";
    group.append(...below.map(createSummaryChip));
    row.append(group);
  }
  return row;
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
  }, 2300);
}

// The service worker can be asleep or restarting mid-call. Without a deadline a
// stuck sendMessage would await forever and leave callers in a permanent
// "saving" state, so every request resolves or fails within a bounded time.
const REQUEST_TIMEOUT_MS = 15000;
async function request(type, payload = {}) {
  let timer = null;
  const pendingResponse = chrome.runtime
    .sendMessage({ type, payload })
    .then((response) => {
      if (!response?.ok) {
        throw new Error(response?.error || "操作失败");
      }
      return response;
    });
  const response = await Promise.race([
    pendingResponse,
    new Promise((_, reject) => {
      timer = setTimeout(
        () => {
          // Keep the timeout reason machine-readable. This error can cross a
          // delayed confirmation path, so it must never become user-facing
          // copy through a generic catch handler.
          const error = new Error("请求超时");
          error.code = "SG_REQUEST_TIMEOUT";
          // A timeout does not cancel chrome.runtime.sendMessage. Callers that
          // made an optimistic mutation can keep their UI state and await the
          // real result instead of falsely rolling back a write that is merely
          // queued behind another background operation.
          error.pendingResponse = pendingResponse;
          reject(error);
        },
        type === "SG_REBUILD_AUTO_RELATIONS" ? 185_000 : REQUEST_TIMEOUT_MS
      );
    })
  ]).finally(() => clearTimeout(timer));
  return response;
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

function compareNodes(a, b) {
  return (
    effectiveOrder(a) - effectiveOrder(b) ||
    (TYPE_ORDER[effectiveType(a)] ?? 99) -
      (TYPE_ORDER[effectiveType(b)] ?? 99) ||
    effectiveTitle(a).localeCompare(effectiveTitle(b), "zh-CN")
  );
}

function sortedNodes(nodes) {
  return [...nodes].sort(compareNodes);
}

// Reuse projections across per-node loops. Presentation also depends on waiting
// scope and Agent lifecycle, including core edits that retain the graph object.
let openIdsCache = { graph: null, ids: null };
let presentationCache = { signature: "", rows: new Map() };
function currentTaskPresentation() {
  const signature = graphTreeIdentity(state.graph);
  if (presentationCache.signature !== signature) {
    presentationCache = { signature, rows: taskPresentation(state.graph) };
  }
  return presentationCache.rows;
}
let inboxIdsCache = { graph: null, ids: null };
function inboxIds() {
  if (inboxIdsCache.graph !== state.graph) {
    inboxIdsCache = { graph: state.graph, ids: inboxConversationNodeIds(state.graph) };
  }
  return inboxIdsCache.ids;
}
function openIds() {
  if (openIdsCache.graph !== state.graph) {
    openIdsCache = { graph: state.graph, ids: openConversationNodeIds(state.graph) };
  }
  return openIdsCache.ids;
}

// The Set was rebuilt for every node card, which is O(N) allocations per render.
let activeNowCache = { graph: null, ids: null };
function currentNowIds() {
  if (activeNowCache.graph !== state.graph) {
    activeNowCache = { graph: state.graph, ids: activeNowIds(state.graph) };
  }
  return activeNowCache.ids;
}

// Resolves a priority rank for every visible node in one pass, matching the
// previous per-comparison walk: the nearest ranked ancestor-or-self wins, and
// otherwise the highest-ranked descendant's rank applies. Memoized ancestor
// walks make this O(N + P * depth) instead of O(N log N * P * depth).
function buildPriorityRanks(nodes, priorityRanks) {
  const ranks = new Map();
  if (!priorityRanks.size) return ranks;
  const parentOf = (id) => {
    const node = nodeById(id);
    return node ? effectiveParentId(node) : null;
  };

  // Nearest ranked ancestor-or-self.
  const ancestorRank = new Map();
  const walkUp = (id) => {
    const chain = [];
    const seen = new Set();
    let current = id;
    let value = Number.POSITIVE_INFINITY;
    while (current && !seen.has(current)) {
      seen.add(current);
      if (ancestorRank.has(current)) {
        value = ancestorRank.get(current);
        break;
      }
      const own = priorityRanks.get(current);
      if (own !== undefined) {
        value = own;
        ancestorRank.set(current, own);
        break;
      }
      chain.push(current);
      current = parentOf(current);
    }
    for (const chained of chain) ancestorRank.set(chained, value);
    return value;
  };

  // Propagate the best descendant rank through every ancestor, including ranked
  // ones: their own rank wins locally, but must not hide better tasks above them.
  const descendantRank = new Map();
  for (const [taskId, rank] of priorityRanks) {
    let current = parentOf(taskId);
    const seen = new Set();
    while (current && !seen.has(current)) {
      seen.add(current);
      if ((descendantRank.get(current) ?? Number.POSITIVE_INFINITY) <= rank) break;
      descendantRank.set(current, rank);
      current = parentOf(current);
    }
  }

  for (const node of nodes) {
    const nearest = walkUp(node.id);
    ranks.set(
      node.id,
      nearest !== Number.POSITIVE_INFINITY
        ? nearest
        : descendantRank.get(node.id) ?? Number.POSITIVE_INFINITY
    );
  }
  return ranks;
}

const TIER_WEIGHT = { extreme: 4, high: 3, medium: 2, low: 1 };

let taskDependencies = new Map();   // rebuilt once per render
function sortedLayoutNodes(nodes, resolvedRanks) {
  // Tier always comes first (high, medium, low, unrated), so a red card is never
  // followed by a blue one and then a yellow one. Inside a tier, a row the user
  // arranged by hand keeps its own order: their drag decided the sequence, and
  // the AI rank must not silently re-sort it back. Untouched rows follow rank.
  // Cards under one task share its tier, so they only follow the order of work;
  // a prerequisite always stands before the card that waits for it (12-23).
  const rows = currentTaskPresentation();
  const parentId = state.layoutParents.get(nodes[0]?.id), parent = parentId && nodeById(parentId);
  const oneTask = parent && effectiveType(parent) === "Task" && nodes.every(node => state.layoutParents.get(node.id) === parentId);
  const weight = (node) => oneTask ? 0 : TIER_WEIGHT[rows.get(node.id)?.tier] || 0;
  // 整理过的一层按分类和整理出来的先后，只有「极高」还能插到同类最前；他之后拖过的听他的。
  const tidied = tidyOrder(nodes, effectiveOrder, (node) => Number(rows.get(node.id)?.tier === "extreme"));
  if (tidied) return tidied;
  const manual = nodes.some((node) => hasUserOrder(node));
  const sorted = [...nodes].sort((a, b) => {
    const byTier = weight(b) - weight(a);
    if (byTier || manual) return byTier || compareNodes(a, b);
    const aRank = resolvedRanks.get(a.id) ?? Number.POSITIVE_INFINITY;
    const bRank = resolvedRanks.get(b.id) ?? Number.POSITIVE_INFINITY;
    return aRank === bRank ? compareNodes(a, b) : aRank - bRank;
  });
  return manual ? sorted : prerequisitesFirst(sorted, taskDependencies);
}

// A waiting descendant of a waiting branch travels with that branch instead of
// opening a second shelf entry.
// Every waiting task has its own shelf card, so each one folds like a waiting
// root even when its parent is waiting too.
function waitingFoldIds(graph, waiting = waitingPresentation(graph)) {
  const ids = new Set(waiting.roots);
  for (const node of waitingTaskNodes(graph)) ids.add(node.id);
  return ids;
}

function hoistedAncestorId(node, shelfIds) {
  const seen = new Set();
  let parent = nodeById(effectiveParentId(node));
  while (parent && !seen.has(parent.id)) {
    if (shelfIds.has(parent.id)) return parent.id;
    seen.add(parent.id);
    parent = nodeById(effectiveParentId(parent));
  }
  return null;
}

const EDITOR_STRUCTURAL_TYPES = new Set(["Project", "Goal", "Task", "Branch"]);
const EDITOR_CARD_TYPES = [["Project", "项目"], ["Task", "任务"]];
const EDITOR_CONTENT_TYPES = [["Question", "问题"], ["Conclusion", "结论"], ["NextAction", "下一步"]];
// Old types fold into the three the user kept: 假设→问题, 决定→结论, 搁置→下一步, 目标/分支→项目.
function editorShownType(type) {
  return ({ Goal: "Project", Branch: "Project", Hypothesis: "Question", Decision: "Conclusion", Parked: "NextAction" })[type] || type;
}
function editorLife(node) {
  if (node?.status === "completed" || node?.user?.accepted === true) return "done";
  if (node?.status === "waiting" || node?.user?.waiting || node?.user?.frozen) return "frozen";
  return "open";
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

function childrenMap() {
  const nodes = graphNodes();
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

function descendantsOf(nodeId) {
  const children = childrenMap();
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

function newQuickInboxId() {
  return `${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 8)}`;
}

function normalizeQuickInboxDraft(value) {
  if (
    !value ||
    typeof value !== "object" ||
    typeof value.id !== "string" ||
    !value.id.length ||
    typeof value.text !== "string" ||
    !value.text.length
  ) {
    return null;
  }
  return { id: value.id, text: value.text, executionRoute: value.executionRoute || (value.executionMode === "direct" ? "agent" : "assist") };
}

function setQuickInboxDraftStatus(message, kind = "") {
  if (!elements.quickInboxDraftStatus) return;
  elements.quickInboxDraftStatus.textContent = message;
  elements.quickInboxDraftStatus.className = `inbox-draft-status${
    kind ? ` ${kind}` : ""
  }`;
}

// The quick 收件箱 composer keeps an explicit priority, defaulting to none, so
// capture never forces the user to make a priority decision.
const quickInboxPriority = createPriorityPicker({ value: "" });
elements.quickInboxPriority.append(quickInboxPriority.element);

let quickInboxDraftTimer = null;
let quickInboxWrite = Promise.resolve();

async function writeQuickInboxDraft(text) {
  const value = String(text);
  if (!value.length) {
    state.pendingInboxId = "";
    await chrome.storage.local.remove(QUICK_INBOX_DRAFT_KEY);
    setQuickInboxDraftStatus("输入中自动保存到扩展本地存储");
    return;
  }
  const id = state.pendingInboxId || newQuickInboxId();
  state.pendingInboxId = id;
  await chrome.storage.local.set({
    [QUICK_INBOX_DRAFT_KEY]: { id, text: value }
  });
  setQuickInboxDraftStatus("草稿已自动保存");
}

function scheduleQuickInboxDraft(text) {
  clearTimeout(quickInboxDraftTimer);
  quickInboxDraftTimer = setTimeout(() => {
    quickInboxDraftTimer = null;
    quickInboxWrite = writeQuickInboxDraft(text).catch((error) => {
      setQuickInboxDraftStatus(`草稿自动保存失败：${error.message}`, "error");
    });
  }, 250);
}

async function loadQuickInboxDraft() {
  const stored = await chrome.storage.local.get(QUICK_INBOX_DRAFT_KEY);
  const draft = normalizeQuickInboxDraft(stored[QUICK_INBOX_DRAFT_KEY]);
  if (!draft) return;
  state.pendingInboxId = draft.id;
  elements.quickInboxText.value = draft.text;
  setQuickInboxDraftStatus("已恢复未提交草稿");
}

const releaseHistoryView = () => {};
import { liveGraph } from "./live-graph.js";
import { installAcceptanceUI } from "./acceptance-ui.js";
const acceptance = installAcceptanceUI({
  state, anchor: elements.toolbarMoreMenu, request,
  render: () => render(), notify: showToast, undoStack,
  isLive: nodeId => openIds().has(nodeId),
  ensureFullGraph: async () => {
    await loadState(true);
    void loadState().catch(console.error);
  },
  releaseFullGraph: () => {
    releaseHistoryView();
    if (state.viewFilter === "open") loadState(true).catch(console.error);
  },
  reveal: async nodeId => {
    state.viewFilter = openIds().has(nodeId) ? "open" : "all";
    elements.viewFilter.value = state.viewFilter;
    state.selectedNodeId = nodeId;
    renderGraph(); selectNode(nodeId);
  }
});
import { installClosureRecoveryUI } from "./closure-recovery-ui.js";
installClosureRecoveryUI({
  anchor: elements.toolbarMoreMenu, request, notify: showToast, reload: () => loadState()
});
let reloadAfterDrag = false;
let stateLoadGeneration = 0;
let stateReadSequence = 0;
let appliedStateRead = 0;
let fullStateLoaded = false;
let priorityOrderSaving = false;
let prioritySaveToken = 0;
let structureDropToken = 0;
const pendingStructureDrops = new Map();
const pendingWaiting = new Map();
const waitingRequestTokens = new Map();
const pendingInboxSaves = new Map();

function overlayPendingInbox(inbox) {
  const pending = [...pendingInboxSaves.values()].map(save => save.item);
  const ids = new Set(pending.map(item => item.id));
  return { ...inbox, items: [...pending, ...(inbox.items || []).filter(item => !ids.has(item.id))] };
}

// Only an entry still being saved gets a provisional Task here. Every saved
// entry was already resolved by the worker against the complete graph; this
// page may hold a pruned copy where a finished Task is simply absent.
function projectInboxTasks(graph, inbox) {
  if (!graph || !pendingInboxSaves.size) return graph;
  const next = { ...graph, nodes: { ...graph.nodes } };
  const { created } = hydrateInboxTasks(next, inbox.items.filter(item => pendingInboxSaves.has(item.id)));
  return created.length ? next : graph;
}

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
  if (!draft) return graph;
  return { ...graph, nodes: { ...graph.nodes, [draft.id]: draft } };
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

function overlayPendingWaiting(graph) {
  let next = graph;
  for (const [nodeId, pending] of pendingWaiting) {
    const node = next.nodes?.[nodeId];
    if (!node) {
      pendingWaiting.delete(nodeId);
      continue;
    }
    const storedWaiting = node.user?.waiting === true;
    if (storedWaiting === pending.waiting) {
      pendingWaiting.delete(nodeId);
      continue;
    }
    // State-change broadcasts from unrelated writes can arrive while this
    // mutation is still queued. Keep the optimistic flag over those stale
    // snapshots so the card does not visibly jump back and forth.
    const nodes = { ...next.nodes };
    const user = { ...node.user };
    if (pending.waiting) {
      user.waiting = true;
      user.waitingAt = pending.waitingAt;
    } else {
      delete user.waiting;
      delete user.waitingAt;
    }
    nodes[nodeId] = { ...node, user };
    next = { ...next, nodes };
  }
  return next;
}

function overlayPendingStructureDrops(graph) {
  let next = graph;
  const storedVersions = graph?.view?.manualDropVersions || {};
  for (const [token, pending] of [...pendingStructureDrops]) {
    const storedVersion = String(
      storedVersions[pending.payload.mutationKey] || ""
    );
    if (
      storedVersion &&
      pending.payload.mutationVersion &&
      storedVersion >= pending.payload.mutationVersion
    ) {
      pendingStructureDrops.delete(token);
      continue;
    }
    try {
      next = applyManualNodeDrop(next, pending.payload).graph;
    } catch {
      pendingStructureDrops.delete(token);
    }
  }
  return next;
}

function deferStateLoad() {
  return deferGraphWork("graph:load", () => loadState(true).catch(console.error), { ignore: ["quick-editor"] });
}

const loadLocalView = createViewLoader(() => readState(true));
const loadFullView = createViewLoader(() => readState(false));
let liveView, dirtyFrame = 0;
const dirtyGraphRows = new Set();
const dataView = graphData(state => {
  liveView = state;
  repaintCoreView();
}, (view, change) => {
  liveView = view;
  dirtyGraphRows.add(change.entity === "meta" ? change.id : change.entity);
  if (!document.hidden && !dirtyFrame) dirtyFrame = requestAnimationFrame(() => {
    dirtyFrame = 0;
    repaintCoreView();
  });
});
function repaintCoreView() {
  if (!liveView || document.hidden) return;
  if (acceptance.busy || priorityOrderSaving || state.dragNodeId) { scheduleReload(); return; }
  const markers = [...dirtyGraphRows];
  dirtyGraphRows.clear();
  const panelOnly = markers.length > 0 && markers.every(id =>
    id.startsWith("reply:") || id.startsWith("inbox:") || id === "ctg:inbox:v1" ||
    ["graph:reorganization", "round:last"].includes(id));
  if (!state.graph || !panelOnly) {
    // Apply the same filters and draft overlays as the initial view. The card
    // cache below keeps unaffected DOM nodes even when a branch moves.
    void loadState(true).catch(console.error);
    return;
  }
  state.graph = { ...state.graph, replyChecks: liveView.graph.replyChecks, reorganization: liveView.graph.reorganization };
  state.conversations = liveView.conversations;
  state.inbox = liveView.inbox;
  renderStatus();
  if (markers.some(id => id.startsWith("inbox:") || id.startsWith("reply:") || id === "ctg:inbox:v1")) renderWorkPanels();
  if (markers.includes("graph:reorganization")) renderManualOrganizeStatus();
}
function loadState(initial = false) {
  // Worker statistics/hydration can be slow; local commits must remain live.
  return initial ? loadLocalView() : loadFullView();
}

async function readState(initial = false) {
  if (document.hidden && state.graph) { hiddenFullRead ||= !initial; scheduleReload(); return; }
  if (state.graph && deferStateLoad()) return;
  if (acceptance.busy || priorityOrderSaving || priorityDragId) return;
  const generation = stateLoadGeneration;
  const sequence = ++stateReadSequence;
  const acceptanceRevision = acceptance.revision;
  // Everyday view: only open chats, active agents and Inbox. Completed or
  // inactive work loads when the user searches or switches the view filter.
  const pruned = !wantsFullGraph();
  let totalNodes = 0;
  const shape = graph => {
    totalNodes = graph?.viewStats?.totalNodeCount ?? Object.keys(graph?.nodes || {}).length;
    return pruned ? liveGraph(graph, { keepIds: [state.selectedNodeId] }) : graph;
  };
  const quickState = null;
  const response = { state: liveView ?? await dataView.read() };
  if (document.hidden && state.graph) { hiddenFullRead ||= !initial; scheduleReload(); return; }
  if (state.graph && deferStateLoad()) return;
  if (acceptanceRevision !== acceptance.revision || generation !== stateLoadGeneration ||
      priorityOrderSaving || priorityDragId) return;
  if (state.dragNodeId) { reloadAfterDrag = true; return; }
  if (!initial) fullStateLoaded = true;
  if (sequence < appliedStateRead) {
    if (!initial) {
      state.statsLoading = false;
      state.conversations = mergeConversationStatistics(state.conversations, response.state.conversations);
      acceptance.refresh();
      state.priorityPreferencesFile = response.state.priorityPreferencesFile || null;
      renderStatus();
      renderMetrics();
    }
    return;
  }
  appliedStateRead = sequence;
  state.statsLoading = !fullStateLoaded && Boolean(response.state.statsLoading);
  const nextInbox = overlayPendingInbox(response.state.inbox || { version: 1, items: [] });
  state.graphPruned = pruned;
  const sourceGraph = quickState ? response.state.graph : shape(response.state.graph);
  state.totalNodeCount = totalNodes;
  let nextGraph = projectInboxTasks(overlayWaitingTaskDraft(
    overlayPendingStructureDrops(
      overlayPendingWaiting(edits.overlay(acceptance.overlay(sourceGraph)))
    )
  ), nextInbox);
  const shared = shareGraphTree(state.graph, nextGraph);
  state.graph = shared.graph;
  if (!shared.changed && relationGeometry.nodes) relationGeometry.graph = state.graph;
  // An id that is no longer waiting must not make a future waiting mark arrive
  // pre-opened; drop stale records instead of keeping them forever.
  let prunedWaiting = false;
  const waitingRoots = state.waitingExpanded.size ? waitingFoldIds(state.graph) : new Set();
  for (const id of [...state.waitingExpanded]) {
    if (!waitingRoots.has(id)) {
      state.waitingExpanded.delete(id);
      prunedWaiting = true;
    }
  }
  if (prunedWaiting) persistCollapseState();
  state.conversations = response.state.conversations;
  acceptance.refresh();
  state.inbox = nextInbox;
  state.priorityPreferences = response.state.priorityPreferences || "";
  state.priorityPreferencesFile = response.state.priorityPreferencesFile || null;
  if (state.selectedNodeId && !nodeById(state.selectedNodeId)) {
    state.selectedNodeId = null;
  }
  if (state.editingNodeId && !nodeById(state.editingNodeId) && !document.querySelector(".mind-editor")) {
    state.editingNodeId = null;
    state.editOriginal = null;
  }
  if (state.editingNodeId && document.querySelector(".mind-editor")) {
    document.querySelector(".mind-editor").sgRefresh?.();
    renderStatus();
    renderMetrics();
    return;
  }
  render();
}

// graph.semantic is the pre-sg-core extension state (frozen since the 11-19 cutover); an error in it
// older than 2 hours is history, not a live failure (same 2-hour rule as the sidebar).
function semanticFailedNow(semantic) {
  if (!["error", "needs_activation", "unavailable"].includes(semantic.status)) return false;
  const at = Number(semantic.lastRunAt || semantic.metrics?.lastCompletedAt || 0);
  return at > 0 && Date.now() - at < 2 * 60 * 60 * 1000;
}

function renderStatus() {
  const conversations = Object.values(state.conversations);
  const openTabs = conversations.reduce(
    (sum, conversation) => sum + conversation.openTabs.length,
    0
  );
  const pending = conversations.reduce(
    (sum, conversation) => sum + (conversation.id === "ctg-inbox" ? 0 : conversation.pendingCount),
    0
  ) + Number(state.inbox?.pendingCount || 0);
  const sources = sourceSyncLabel(state.graph, openTabs);
  elements.syncStatus.textContent = sources
    ? `${sources} 实时同步`
    : "等待 ChatGPT 会话";
  if (state.statsLoading) elements.syncStatus.textContent += " · 统计加载中";

  const semantic = state.graph.semantic || {};
  const failed = semanticFailedNow(semantic);
  let status = failed ? semantic.status : (semantic.status === "error" ? "idle" : semantic.status || "idle");
  let label = "等待生成思维树";

  if (failed) {
    label = `模型错误 · ${cleanText(semantic.lastError).slice(0, 42) || "请检查模型设置"}`;
  } else if (Number(semantic.metrics?.activeCalls || 0) > 0) {
    label = `${scopeLabel()} · 正在解析 ${pending} 条`;
  } else if (pending) {
    status = "queued";
    label = `${scopeLabel()} · ${pending} 条待解析`;
  } else if (graphNodes().length) {
    status = "complete";
    label = scopeLabel();
  }

  elements.semanticStatus.textContent = label;
  elements.semanticStatus.className = `semantic-status ${status}`;
  elements.semanticStatus.title = semantic.lastError || "";
}

// The same numbers the tree draws: tasks and the unfinished cards under them, never the whole archive.
function scopeLabel() {
  return `${state.scopeTasks.length} 个任务 · ${state.openCardCount} 条没做完`;
}

function createStateMark(node) {
  const status = effectiveStatus(node);
  if (effectiveType(node) === "Question" && status !== "resolved") {
    const mark = icon("alert", "node-state-mark unresolved");
    mark.title = "尚未得出结论";
    mark.ariaLabel = "尚未得出结论";
    return mark;
  }
  if (status === "resolved") {
    return icon("task", "node-state-mark");
  }
  if (node.user?.locked) {
    return icon("lock", "node-state-mark");
  }
  return null;
}

function createEditor(node) {
  const waitingDraft = isWaitingTaskDraft(node);
  const form = createElement("form", "mind-editor");
  form.dataset.editorNodeId = node.id;
  const title = createElement("input");
  title.type = "text";
  title.value = waitingDraft ? "" : effectiveTitle(node);
  title.placeholder = "节点标题";
  title.ariaLabel = "节点标题";
  const reminder = createReminderField(node.user?.waitingReminder);

  const summary = createElement("textarea");
  summary.rows = 3;
  // 11-20: only what the user wrote; auto.summary is the agent's last reply copied in.
  summary.value = cleanText(node.user?.summary);
  summary.placeholder = "完整结论 / 摘要";
  summary.ariaLabel = "节点摘要";

  // 2026-11-18 user spec: only three node types (问题/结论/下一步; 项目/任务 for cards) and
  // three states (未完成/完成/冻结 — 等待中 on cards). The old AI-only states stay internal.
  const actualType = effectiveType(node);
  const structural = EDITOR_STRUCTURAL_TYPES.has(actualType);
  const type = createElement("select");
  type.ariaLabel = "节点类型";
  (structural ? EDITOR_CARD_TYPES : EDITOR_CONTENT_TYPES).forEach(([value, label]) => {
    const option = createElement("option", "", label);
    option.value = value;
    type.append(option);
  });
  type.value = editorShownType(actualType);
  if (waitingDraft) type.disabled = true;

  const status = createElement("select");
  status.ariaLabel = "节点状态";
  [["open", "未完成"], ["done", "完成"], ["frozen", structural ? "等待中" : "冻结"]].forEach(([value, label]) => {
    const option = createElement("option", "", label);
    option.value = value;
    status.append(option);
  });
  const originalLife = editorLife(node);
  status.value = originalLife;
  if (waitingDraft) status.disabled = true;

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

  // A hand-set priority is a user instruction the review must respect, so it is
  // edited on the node itself, next to the other locked fields.
  const priorityRow = createElement("div", "editor-priority");
  priorityRow.append(createElement("span", "editor-priority-label", "手动优先级"));
  const priorityPicker = createPriorityPicker({
    value: effectiveUserPriority(node) === "extreme" ? "extreme" : edits.draft(node.id)?.priority ?? effectiveUserPriority(node),
    label: "节点手动优先级"
  });
  priorityRow.append(priorityPicker.element);

  // 长期目标通道：手动选了以后 AI 不再改；选「跟随 AI」交还给整理。
  const channelRow = createElement("label", "editor-priority");
  channelRow.append(createElement("span", "editor-priority-label", "长期目标通道"));
  const channelSelect = createElement("select", "editor-goal-channel");
  channelSelect.setAttribute("aria-label", "长期目标通道");
  const aiChannel = state.graph?.priority?.items?.[node.id]?.goalChannel || "";
  const followAi = createElement("option", "", aiChannel
    ? `跟随 AI（现在：${goalChannelLabel(aiChannel)}）` : "跟随 AI（还没分类）");
  followAi.value = "";
  channelSelect.append(followAi);
  for (const id of GOAL_CHANNEL_IDS) {
    const option = createElement("option", "", `手动：${GOAL_CHANNEL_LABELS[id]}`);
    option.value = id;
    channelSelect.append(option);
  }
  channelSelect.value = edits.draft(node.id)?.goalChannel ?? normalizeGoalChannel(node.user?.goalChannel);
  channelRow.append(channelSelect);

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
  if (["Task", "Project"].includes(effectiveType(node))) form.append(channelRow);
  form.append(lockLabel, actions);
  const relations = createLazyRelations(state.graph, node, parent, populateParents, {
    request, toast: showToast, getGraph: () => state.graph, type: () => type.value,
    merged: async id => {
      await loadState();
      state.editingNodeId = null;
      state.editOriginal = null;
      state.selectedNodeId = id;
      quickEditor.reset();
      endGraphInteraction("quick-editor");
      renderGraph();
    },
  });
  if (!waitingDraft) form.insertBefore(relations.element, lockLabel);

  state.editOriginal = {
    title: waitingDraft ? "" : effectiveTitle(node),
    summary: cleanText(node.user?.summary),
    type: effectiveType(node),
    status: effectiveStatus(node),
    parentId: effectiveParentId(node) || "",
    priority: effectiveUserPriority(node),
    goalChannel: normalizeGoalChannel(node.user?.goalChannel),
    locked: Boolean(node.user?.locked),
    waitingReminder: node.user?.waitingReminder || null,
    dependsOn: relations.value(),
    life: originalLife
  };
  const draft = edits.draft(node.id);
  if (draft) {
    reminder.restore(draft.waitingReminder);
    relations.restore(draft.dependsOn);
    title.value = draft.title; summary.value = draft.summary; type.value = editorShownType(draft.type);
    status.value = draft.life || originalLife; relations.restoreParent(draft.parentId); locked.checked = draft.locked;
  }
  const readCurrent = () => ({
    waitingReminder: reminder.value(), title: cleanText(title.value), summary: cleanText(summary.value),
    // An untouched mapped type (决定 shown as 结论) is not a change; the AI node status is not edited here.
    type: type.value === editorShownType(actualType) ? actualType : type.value,
    status: state.editOriginal?.status ?? effectiveStatus(node), life: status.value, parentId: parent.value,
    priority: priorityPicker.value(), goalChannel: channelSelect.value,
    locked: locked.checked, dependsOn: relations.value(),
  });
  const restoreCurrent = value => {
    title.value = value.title; summary.value = value.summary; type.value = editorShownType(value.type); status.value = value.life || originalLife;
    reminder.restore(value.waitingReminder); relations.restore(value.dependsOn); relations.restoreParent(value.parentId);
    priorityPicker.set(value.priority); channelSelect.value = value.goalChannel || ""; locked.checked = value.locked;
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
        quickEditor.reset(); endGraphInteraction("quick-editor");
        renderGraph();
        requestAnimationFrame(() => centerOnNode(result.nodeId));
        showToast(node.user.waiting ? "独立等待任务已创建" : "任务已创建");
      }, state.newWaitingDraft);
      return;
    }
    const patch = {};
    for (const [key, value] of Object.entries(current)) {
      if (key === "life") continue;
      if (JSON.stringify(value) !== JSON.stringify(state.editOriginal[key])) patch[key] = value;
    }
    // 未完成/完成/冻结: 完成 is 验收 (cascades to the node's own children), 冻结 is waiting.
    const life = current.life;
    if (life !== originalLife && life !== "done" && originalLife !== "done") {
      patch.waiting = life === "frozen";
      if (life === "open" && node.user?.frozen) patch.frozen = false;
    }
    const acceptTo = life === originalLife ? null : life === "done" ? true : originalLife === "done" ? false : null;
    if (!Object.keys(patch).length && acceptTo === null) {
      cancelEdit();
      return;
    }
    if (Object.keys(patch).length) {
      const saved = await edits.save(node.id, patch, current, state.editOriginal);
      if (saved?.error || saved?.pending) return;
    }
    if (acceptTo !== null) {
      cancelEdit();
      await acceptance.change([node.id], acceptTo);
    }
    if (!state.editingNodeId) {
      quickEditor.reset();
      endGraphInteraction("quick-editor");
    }
  });

  requestAnimationFrame(() => {
    title.focus({ preventScroll: true });
    title.select();
  });
  return enhanceEditor({ form, node, state, relations, read: readCurrent, restore: restoreCurrent, cancel: cancelEdit, edits, waitingDraft });
}

const TIER_LABELS = { extreme: "极高", high: "高", medium: "中", low: "低" };
function createMindNode(node, childCount) {
  const hasChildren = childCount > 0;
  const type = effectiveType(node);
  const status = effectiveStatus(node);
  const accepted = node.user?.accepted === true;
  const article = createElement(
    "article",
    `mind-node${state.selectedNodeId === node.id ? " selected" : ""}${
      state.multiSelectedIds.has(node.id) &&
      node.id !== state.selectedNodeId
        ? " multi-selected"
        : ""
    }${state.filterContextIds.has(node.id) ? " filter-context" : ""}${
      currentNowIds().has(node.id) && !state.waitingScopeIds.has(node.id) ? " current" : ""}${
      accepted ? " accepted" : ""
    }${state.waitingScopeIds.has(node.id) ? " waiting" : ""}`
  );
  article.dataset.nodeId = node.id;
  article.dataset.type = type;
  article.dataset.status = status;
  const presentation = state.taskPresentation.get(node.id);
  if (["Task", "Project"].includes(type)) article.dataset.priority = presentation?.tier || "unreviewed";
  article.tabIndex = 0;
  // Details belong to the selected card only; there is no separate toggle.
  const details = createElement("details", "node-details");
  details.open = state.selectedNodeId === node.id;
  details.append(createElement("summary", "", "详情"));
  for (const event of ["click", "pointerdown", "dblclick", "keydown"])
    details.addEventListener(event, e => e.stopPropagation());
  if (presentation?.provenance && !ORIGIN_CHIPS[presentation.provenance]) details.append(createElement("p", "node-provenance", `出处：${presentation.provenance}`));

  if (state.editingNodeId === node.id && !quickEditor.owns(node.id)) {
    article.classList.add("selected", "editing");
    article.append(createEditor(node));
    return article;
  }

  article.draggable = false;
  // 2026-11-19 phase-2 card: no top-left icon, no done check, no "任务/项目"
  // word; "紧急" leads the title. Question/Conclusion/NextAction keep their
  // solid type tag (graph-card-details.css), container cards show none.
  const isContainer = ["Task", "Project"].includes(type);
  const topline = createElement("div", "node-topline");
  const copy = createElement("div", "node-copy");
  const kicker = createElement("div", "node-kicker");
  // The card background already carries priority and state; the only status
  // worth words is an agent actively working.
  if (!isContainer) kicker.append(createElement("span", "node-type-label", typeLabel(type)));
  // Task cards carry their priority the way reasoning cards carry their type: one small tag, white card.
  else if (TIER_LABELS[presentation?.tier]) kicker.append(createElement("span", "node-type-label tier-tag", TIER_LABELS[presentation.tier]));
  if (nodeStatusLabel(node) === "Agent 执行中") kicker.append(createStatusPill("正在执行"));
  if (state.graph.reorganization?.movedNodeIds?.includes(node.id)) kicker.append(createStatusPill("刚重排"));
  const titleText = createElement("div", "node-title");
  if (isContainer && presentation?.urgency === "紧急")
    titleText.append(createElement("span", "title-urgent", "紧急"));
  titleText.append(document.createTextNode(effectiveTitle(node)));
  titleText.title = effectiveTitle(node);
  if (kicker.childElementCount) copy.append(kicker);
  copy.append(titleText);
  const stateMark = createStateMark(node);
  topline.append(copy);
  // The done check is gone (done cards are struck through instead); the
  // open-question alert and the lock still say something the card can't.
  if (stateMark && effectiveStatus(node) !== "resolved") topline.append(stateMark);
  article.append(topline);
  // 拿不准的卡把要他定的那句话写在卡上；有截止日期的写日期。
  const ask = laneOf(node) === "ask" ? node.tidy.ask : "";
  if (ask) article.append(createElement("p", "node-ask", ask));
  else if (node.tidy?.why) titleText.title = `${effectiveTitle(node)}\n排在这里：${node.tidy.why}`;
  if (["Task", "Project"].includes(type)) {
    const meta = createElement("div", "node-task-meta");
    if (type === "Task" || type === "Project") {
      // Rank and importance are shown by order and card color, not badges.
      const inheritedPriority = presentation?.prioritySourceId && presentation.prioritySourceId !== node.id;
      if (presentation?.goalChannel && presentation.goalChannel !== "none") {
        const channel = createElement("span", `priority-badge goal-chip goal-${presentation.goalChannel}`,
          goalChannelLabel(presentation.goalChannel) + (presentation.goalChannelManual ? " ✎" : ""));
        channel.title = presentation.goalChannelManual
          ? "长期目标通道（手动设定，AI 不会改；在编辑里选「跟随 AI」可交还）"
          : "长期目标通道（AI 判定，15 轮整理时重判；在编辑里可手动改）";
        details.append(channel);
      }
      meta.title = inheritedPriority
        ? `优先级来自：${effectiveTitle(nodeById(presentation.prioritySourceId))}${presentation.reason ? ` · ${presentation.reason}` : ""}`
        : presentation?.reason || "";
      if (node.user?.priorityRank != null) {
        const release = createElement("button", "priority-pin", "已固定顺序");
        release.type = "button";
        release.title = "交还给 AI 自动排序";
        release.onclick = event => { event.stopPropagation(); updatePriorityOrder({ releaseNodeIds: [node.id] }).catch(error => showToast(error.message, true)); };
        meta.append(release);
      }
    }
    if (meta.childElementCount) article.append(meta);
  }
  const sourceRow = createSourceRow(presentation?.webSources, presentation?.agents,
    webFocusFor(node.id), agentFocusFor(node.id),
    presentation?.provenance,
    ["Task", "Project"].includes(type) ? belowSourceSummary(node.id, presentation) : []);
  // 11-20: source chips (and a waiting card's reminder time) sit at the card's bottom,
  // not squeezed under the title. The foot is appended last, after the details.
  const foot = createElement("div", "node-foot");
  const reminderAt = isNodeWaiting(node) ? reminderLabel(node.user?.waitingReminder) : "";
  if (reminderAt) {
    const due = reminderTime(node.user.waitingReminder) <= Date.now();
    const time = createElement("time", `node-reminder${due ? " due" : ""}`, `${due ? "提醒已到" : "提醒"} ${reminderAt}`);
    time.dateTime = node.user.waitingReminder;
    time.title = due ? "等待提醒时间已到" : "到这个时间会在侧栏和悬浮窗的「要我处理」里提醒你";
    foot.append(time);
  }
  if (node.tidy?.due && !reminderAt) {
    const [, month, day] = node.tidy.due.split("-").map(Number);
    const left = (Date.parse(`${node.tidy.due}T23:59:59`) - Date.now()) / 86_400_000;
    const time = createElement("time", `node-reminder${left < 3 ? " due" : ""}`, `${left < 0 ? "已过期" : "截止"} ${month}月${day}日`);
    time.dateTime = node.tidy.due;
    foot.append(time);
  }
  if (sourceRow) foot.append(sourceRow);
  const settledCount = state.settledCounts.get(node.id) || 0;
  if (settledCount) {
    const shown = state.settledShown.has(node.id);
    const toggle = createElement("button", "settled-toggle", shown ? `收起已解决的 ${settledCount} 条` : `✓ 已解决 ${settledCount} 条，点开看`);
    toggle.type = "button";
    toggle.addEventListener("click", event => {
      event.stopPropagation();
      if (shown) state.settledShown.delete(node.id);
      else {
        state.settledShown.add(node.id);
        if (isFolded(node.id)) toggleFoldState(node.id);
      }
      renderGraph();
      focusBranch(node.id, !shown);
    });
    for (const name of ["pointerdown", "dblclick", "keydown"]) toggle.addEventListener(name, event => event.stopPropagation());
    foot.append(toggle);
  }

  const summary = cleanText(node.user?.summary);
  if (summary) {
    details.append(createElement("p", "node-summary", summary));
  }

  // 12-23: one row of equal two-character buttons: 验收 / 等待 / 拆解. A pressed button is filled; its title says what a click does.
  const actions = createElement("div", "node-actions");
  const acceptBtn = createElement("button", `accept-node${accepted ? " accepted" : ""}`, accepted ? "撤回" : "验收");
  acceptBtn.type = "button";
  acceptBtn.title = accepted ? "已验收，点击撤回验收" : ({ Question: "这个问题解决了", NextAction: "这一步做完了", Conclusion: "这条结论确认了" })[editorShownType(type)] || "这个任务做完了";
  acceptBtn.addEventListener("click", async (event) => {
    event.stopPropagation();
    await acceptance.change([node.id], !accepted);
  });
  actions.append(acceptBtn);
  if (type === "Task" || type === "Project") {
    if (EXECUTION_PHASES[node.user?.executionPhase]) {
      details.append(createElement("p", "execution-phase", EXECUTION_PHASES[node.user.executionPhase]));
    }
    const waiting = isNodeWaiting(node);
    const waitBtn = createElement(
      "button",
      `accept-node wait-node${waiting ? " waiting" : ""}`,
      "等待"
    );
    waitBtn.type = "button";
    waitBtn.setAttribute("aria-pressed", String(waiting));
    waitBtn.title = waiting
      ? "正在等别人或等时间，点击取消等待"
      : "在等别人回复或等时间：移到最上面的「等待中」，先做下一个任务";
    waitBtn.addEventListener("click", async (event) => {
      event.stopPropagation();
      await setNodeWaiting(node.id, !waiting);
    });
    actions.append(waitBtn);
  }
  const split = createElement("button", "accept-node", "拆解");
  split.type = "button";
  split.title = "拆成能马上动手的小步";
  split.addEventListener("click", async event => {
    event.stopPropagation();
    if (["Task", "Project"].includes(type)) {
      document.dispatchEvent(new CustomEvent("sg-execution-open", { detail: { nodeId: node.id, plan: true } }));
      return;
    }
    try {
      const preview = await request("SG_PREVIEW_SOURCE_STEPS", { nodeId: node.id });
      const dialog = document.createElement("dialog");
      dialog.style.cssText = "max-width:700px;width:90vw;max-height:80vh;overflow:auto;padding:24px";
      dialog.append(createElement("h2", "", "选择要加入的原文步骤"));
      dialog.append(createElement("p", "", "来自此节点直接引用的最新 GPT 回答；请只勾选与当前分支有关的行动项。"));
      const choices = preview.steps.map((step, index) => {
        const label = document.createElement("label");
        label.style.cssText = "display:block;margin:12px 0;white-space:pre-wrap";
        const checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        label.append(checkbox, document.createTextNode(`${step.section ? step.section + " / " : ""}${step.text}`));
        dialog.append(label);
        return { checkbox, index };
      });
      const cancel = createElement("button", "toolbar-button", "取消");
      cancel.onclick = () => dialog.close();
      const confirm = createElement("button", "toolbar-button", "添加所选步骤");
      confirm.onclick = async () => {
        confirm.disabled = true;
        try {
          const result = await request("SG_ADD_SOURCE_STEPS", {
            nodeId: node.id, ref: preview.ref, steps: preview.steps,
            indexes: choices.filter(c => c.checkbox.checked).map(c => c.index)
          });
          dialog.close();
          state.collapsed.delete(node.id);
          state.autoCollapsed.delete(node.id);
          await loadState();
          showToast(`已添加 ${result.count} 个原文步骤（重复项跳过）`);
        } catch (error) { showToast(error.message, true); confirm.disabled = false; }
      };
      dialog.append(cancel, confirm);
      dialog.addEventListener("close", () => dialog.remove());
      document.body.append(dialog);
      dialog.showModal();
    } catch (error) { showToast(error.message, true); }
  });
  // 11-18 rule: among nodes only 下一步 can be split further (问题/结论 cannot); task cards keep their plan.
  if (["Task", "Project", "NextAction", "Parked"].includes(type)) actions.append(split);
  details.append(actions);
  article.append(details);
  if (foot.childElementCount) article.append(foot);

  const addChild = icon("plus", "add-node add-child");
  addChild.role = "button";
  addChild.tabIndex = 0;
  addChild.ariaLabel = "新增子节点";
  const addSibling = icon("plus", "add-node add-sibling");
  addSibling.role = "button";
  addSibling.tabIndex = 0;
  addSibling.ariaLabel = "新增同级节点";
  article.append(addChild, addSibling);

  if (hasChildren) {
    const collapse = icon("chevron", "collapse-node");
    collapse.prepend(createElement("b", "", String(childCount)));
    collapse.role = "button";
    collapse.tabIndex = 0;
    const syncExpansion = () => {
      const folded = isFolded(node.id);
      collapse.ariaLabel = folded ? `展开下面 ${childCount} 张卡` : "收起";
      collapse.title = collapse.ariaLabel;
      collapse.setAttribute("aria-expanded", String(!folded));
      collapse.classList.toggle("collapsed", folded);
    };
    syncExpansion();
    const expand = () => {
      toggleCollapse(node.id);
      syncExpansion();
    };
    collapse.addEventListener("click", (event) => {
      event.stopPropagation();
      expand();
    });
    collapse.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        event.stopPropagation();
        expand();
      }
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
  article.addEventListener("click", (event) => {
    if (event.ctrlKey || event.metaKey) {
      toggleMultiSelect(node.id);
      return;
    }
    selectNode(node.id);
  });
  article.addEventListener("dblclick", (event) => {
    event.preventDefault();
    jumpToEvidence(node.id);
  });
  article.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    beginEdit(node.id);
  });
  return article;
}

const entryCache = new Map();
let renderedEntries = new Set();
let treeLayoutChanged = false;
function reconcileGraphChildren(parent, children) {
  if (reconcileChildren(parent, children)) treeLayoutChanged = true;
}
const cardSizes = new WeakMap();
const pendingCardSizes = new Map();
let cardResizeFrame = null;
const cardResizeObserver = new ResizeObserver(entries => {
  for (const { target, borderBoxSize } of entries) {
    const box = borderBoxSize?.[0];
    if (!box) continue;
    const previous = cardSizes.get(target);
    const next = { width: box.inlineSize, height: box.blockSize };
    if (previous && (Math.abs(previous.width - next.width) > 0.5 ||
        Math.abs(previous.height - next.height) > 0.5)) pendingCardSizes.set(target, next);
    cardSizes.set(target, next);
  }
  if (!pendingCardSizes.size || cardResizeFrame !== null) return;
  cardResizeFrame = requestAnimationFrame(() => {
    cardResizeFrame = null;
    flushCardSizes();
  });
});
function flushCardSizes() {
  if (deferGraphWork("graph:resize", flushCardSizes)) return;
  // Rows wrap, so one taller card can move every row after it: measure again.
  pendingCardSizes.clear();
  invalidateRelationGeometry({ reason: "card-size" });
  drawConnections();
}
function createEntry(node, children, visited) {
  if (visited.has(node.id)) return null;
  visited.add(node.id);
  const childNodes = children.get(node.id) || [];
  renderedEntries.add(node.id);
  let cached = entryCache.get(node.id);
  if (!cached) {
    const entry = createElement("div", "mind-entry");
    entry.dataset.entryId = node.id;
    cached = { entry, anchor: createElement("div", "node-anchor"),
      children: createElement("div", "mind-children"), signature: null };
    entryCache.set(node.id, cached);
  }
  const { entry, anchor } = cached;
  entry.classList.toggle("done-branch", node.user?.accepted === true && !state.closedBranchIds.has(node.id));
  // Include current state, which can change when a different node is edited. Mutable node objects alone are not cache keys.
  const signature = state.editingNodeId === node.id ? "editing" : JSON.stringify([
    effectiveType(node), effectiveTitle(node), effectiveSummary(node), effectiveStatus(node), effectiveParentId(node),
    node.user?.accepted === true, isNodeWaiting(node), Boolean(node.user?.locked),
    node.user?.executionRoute || "assist", node.user?.executionPhase || "", childNodes.length, isFolded(node.id),
    state.settledCounts.get(node.id) || 0, state.settledShown.has(node.id),
    currentNowIds().has(node.id),
    state.graph.priority?.items?.[node.id]?.suggestedRoute,
    state.taskPresentation.get(node.id), state.waitingScopeIds.has(node.id), laneOf(node), node.tidy?.ask, node.tidy?.due, node.tidy?.why,
    nodeStatusLabel(node), agentFocusFor(node.id),
    (state.taskPresentation.get(node.id)?.agents || []).map(agent =>
      sessionFocusTarget(state.graph.agentSessions?.[agent.id]))]);
  if (cached.signature !== signature) {
    treeLayoutChanged = true;
    if (anchor.firstElementChild) cardResizeObserver.unobserve(anchor.firstElementChild);
    const card = createMindNode(node, childNodes.length);
    anchor.replaceChildren(card);
    cardResizeObserver.observe(card);
    cached.signature = signature;
  }
  const parts = [anchor];

  if (childNodes.length && isFolded(node.id)) {
    const stack = [...childNodes];
    while (stack.length) {
      const hidden = stack.pop();
      if (!hidden || visited.has(hidden.id)) continue;
      visited.add(hidden.id);
      stack.push(...(children.get(hidden.id) || []));
    }
  } else if (childNodes.length) {
    const childContainer = cached.children;
    const entries = [];
    // With one child open, its neighbours fold into a pill: otherwise they wrap below the open branch and read
    // as part of it.
    const open = childNodes.filter(child => children.get(child.id)?.length && !isFolded(child.id));
    const aside = open.length ? childNodes.filter(child => !open.includes(child)) : [];
    const skipped = aside.slice();
    while (skipped.length) {
      const hidden = skipped.pop();
      if (visited.has(hidden.id)) continue;
      visited.add(hidden.id);
      skipped.push(...(children.get(hidden.id) || []));
    }
    if (aside.length) entries.push(siblingPill(cached, node.id, open.map(child => child.id), aside.length));
    // 整理过的大类按「直接推进 / 日常做 / 可选 / 拿不准」一段一段排，每段一行小标题。
    const lanes = !open.length && childNodes.some(laneOf);
    let lane = null;
    for (const child of open.length ? open : childNodes) {
      const childEntry = createEntry(child, children, visited);
      if (!childEntry) continue;
      const next = laneOf(child) || "push";
      if (lanes && next !== lane) {
        lane = next;
        entries.push(laneHead(cached, lane, childNodes.filter(item => (laneOf(item) || "push") === lane).length));
      }
      entries.push(childEntry);
    }
    reconcileGraphChildren(childContainer, entries);
    if (entries.length) parts.push(childContainer);
  }
  reconcileGraphChildren(entry, parts);
  return entry;
}

function laneHead(cached, lane, count) {
  cached.lanes ??= new Map();
  if (!cached.lanes.has(lane)) {
    const head = createElement("p", "lane-head");
    head.dataset.lane = lane;
    head.append(createElement("b", "", LANES.find(([id]) => id === lane)?.[1] || lane), createElement("span", ""));
    cached.lanes.set(lane, head);
  }
  const head = cached.lanes.get(lane);
  if (head.lastChild.textContent !== String(count)) head.lastChild.textContent = String(count);
  return head;
}

function siblingPill(cached, parentId, openIds, count) {
  if (!cached.pill) {
    cached.pill = createElement("button", "sibling-pill");
    cached.pill.type = "button";
    cached.pill.addEventListener("click", async event => {
      event.stopPropagation();
      for (const id of cached.pillOpen) { state.expandedContainers.delete(id); state.waitingExpanded.delete(id); }
      renderGraph();
      focusBranch(parentId, true);
      await persistCollapseState();
    });
  }
  cached.pillOpen = openIds;
  const text = `← 另外 ${count} 张同级`;
  if (cached.pill.textContent !== text) cached.pill.textContent = text;
  return cached.pill;
}

function visibleNodesForFilter(nodes) {
  const graph = state.graph;
  if (state.viewFilter === "open") {
    const inactive = inactiveAgentNodeIds(graph);
    nodes = nodes.filter(node => !inactive.has(node.id));
  }
  const childrenOf = new Map();
  for (const node of nodes) {
    const parentId = effectiveParentId(node);
    if (!parentId || parentId === node.id) continue;
    if (!childrenOf.has(parentId)) childrenOf.set(parentId, []);
    childrenOf.get(parentId).push(node.id);
  }
  const waitingIds = new Set(waitingTaskNodes(graph).map(node => node.id));
  // AI-excluded Tasks wait in 需要你判断 with their reason, not in the tree.
  // A waiting task is never dropped: the 等待中 shelf lists every waiting task
  // until the user accepts it (2026-11-18), AI exclusion included.
  const excludedTree = new Set();
  for (const id of aiExcludedTaskIds(graph)) {
    if (id === state.selectedNodeId || waitingIds.has(id)) continue;
    const stack = [id];
    while (stack.length) {
      const next = stack.pop();
      if (excludedTree.has(next) || waitingIds.has(next)) continue;
      excludedTree.add(next); stack.push(...(childrenOf.get(next) || []));
    }
  }
  if (excludedTree.size) nodes = nodes.filter(node => !excludedTree.has(node.id));
  const subtree = (rootId, stopAt = null) => {
    const ids = new Set([rootId]);
    const stack = [rootId];
    while (stack.length) {
      const id = stack.pop();
      for (const childId of childrenOf.get(id) || []) {
        if (!ids.has(childId) && !stopAt?.has(childId)) {
          ids.add(childId);
          stack.push(childId);
        }
      }
    }
    return ids;
  };
  const ancestors = (nodeId) => {
    const ids = new Set();
    let current = graph.nodes[nodeId];
    const seen = new Set();
    while (current && !seen.has(current.id)) {
      seen.add(current.id);
      const parentId = effectiveParentId(current);
      if (!parentId || !graph.nodes[parentId]) break;
      ids.add(parentId);
      current = graph.nodes[parentId];
    }
    return ids;
  };

  // A resolved ancestor does not complete an unfinished waiting branch. Stop
  // its inherited hiding there; each completed descendant is still handled
  // below. Accepted ancestors never have valid waiting reminders to preserve.
  // Only a Task-level close (or a root card) removes a branch from the tree.
  // Accepting a card below a Task keeps it visible as a faded, done branch.
  const taskLevel = node => ["Task", "Project"].includes(effectiveType(node)) || !effectiveParentId(node);
  const closed = node => (taskLevel(node) && node.user?.accepted) ||
    (["Task", "Project"].includes(effectiveType(node)) && effectiveStatus(node) === "resolved");
  const acceptedIds = new Set();
  for (const node of nodes) {
    if (closed(node)) {
      for (const id of subtree(node.id, waitingIds)) acceptedIds.add(id);
    }
  }
  // 查看历史 Inbox 任务 opens only that one closed branch, never every one.
  const peek = graph.nodes[state.peekNodeId];
  if (peek && !isNodeHidden(peek)) {
    for (const id of [peek.id, ...ancestors(peek.id)]) {
      if (graph.nodes[id] && closed(graph.nodes[id])) for (const kept of subtree(id)) acceptedIds.delete(kept);
    }
  }
  state.closedBranchIds = acceptedIds;

  if (state.viewFilter === "all") {
    return state.showAccepted ? nodes : nodes.filter((node) => !acceptedIds.has(node.id));
  }

  if (state.viewFilter === "open") {
    const visible = new Set(state.showAccepted
      ? openConversationNodeIds(graph, { includeAccepted: true })
      : openIdsCache.graph === graph ? openIds() : openConversationNodeIds(graph));
    // The global waiting band and shelf share the same scope, including manual
    // tasks without a conversation binding. Keep their children for expansion.
    for (const rootId of waitingPresentation(graph).roots) {
      for (const id of subtree(rootId)) visible.add(id);
    }
    // The open set drops everything under any accepted card. Bring back the
    // faded branches of cards accepted below an open Task.
    const faded = nodes.filter(node => node.user?.accepted && !taskLevel(node) && !acceptedIds.has(node.id));
    if (faded.length && !state.showAccepted) {
      const live = openConversationNodeIds(graph, { includeAccepted: true });
      for (const root of faded) {
        if (!live.has(root.id)) continue;
        for (const id of subtree(root.id, waitingIds)) if (live.has(id)) visible.add(id);
      }
    }
    const scope = nodes.filter((node) => visible.has(node.id) &&
      (state.showAccepted || !acceptedIds.has(node.id)));
    return state.showAccepted ? scope : withoutSettled(scope);
  }

  const visible = new Set();
  if (state.viewFilter === "archived") {
    for (const id of acceptedIds) visible.add(id);
    for (const node of nodes) {
      if (closed(node) || node.user?.accepted) {
        if (node.user?.accepted) for (const id of subtree(node.id, waitingIds)) visible.add(id);
        for (const id of ancestors(node.id)) visible.add(id);
      }
    }
  }

  return nodes.filter((node) => visible.has(node.id));
}

// 2026-12-23: "resolved" is the AI's verdict and "accepted" is the user's; either way there is nothing left
// to do, so the everyday tree drops the card. Its unfinished descendants move up to the nearest card shown.
const isTaskLevel = node => ["Task", "Project"].includes(effectiveType(node));
const isSettled = node => !isTaskLevel(node) && (node.user?.accepted === true || effectiveStatus(node) === "resolved");
function ownerTaskId(node) {
  const seen = new Set();
  let current = node;
  while (current && !seen.has(current.id)) {
    if (isTaskLevel(current)) return current.id;
    seen.add(current.id);
    current = nodeById(effectiveParentId(current));
  }
  return "";
}
function withoutSettled(nodes) {
  return nodes.filter(node => {
    if (!isSettled(node)) return true;
    const owner = ownerTaskId(node);
    if (owner) state.settledCounts.set(owner, (state.settledCounts.get(owner) || 0) + 1);
    return state.settledShown.has(owner);
  });
}
function layoutParentId(node, ids) {
  const seen = new Set([node.id]);
  let parentId = effectiveParentId(node);
  while (parentId && !ids.has(parentId) && !seen.has(parentId)) {
    seen.add(parentId);
    const parent = nodeById(parentId);
    if (!parent || !isSettled(parent)) return "";
    parentId = effectiveParentId(parent);
  }
  return parentId && !seen.has(parentId) ? parentId : "";
}
// What the tree counts as "a task": a Task, or a Project nobody split into tasks yet.
function updateScope(nodes) {
  const holders = new Set(nodes.filter(isTaskLevel).map(node => state.layoutParents.get(node.id)));
  const previous = state.scopeTasks.map(node => node.id).join();
  state.scopeTasks = nodes.filter(node => effectiveType(node) === "Task" ||
    (effectiveType(node) === "Project" && !holders.has(node.id)));
  state.openCardCount = nodes.filter(node => !isTaskLevel(node) && !isSettled(node)).length;
  renderStatus();
  if (previous !== state.scopeTasks.map(node => node.id).join()) window.dispatchEvent(new Event("sg-task-scope"));
}
// The 节点组 view lists the same tasks as the tree, in the tree's order.
window.sgTaskScope = () => sortedLayoutNodes(state.scopeTasks, buildPriorityRanks(state.scopeTasks,
  new Map((state.graph?.priority?.orderedTaskIds || []).map((id, index) => [id, index])))).map(node => ({
  id: node.id, priority: state.taskPresentation.get(node.id)?.tier || "",
  urgent: state.taskPresentation.get(node.id)?.urgency === "紧急",
  data: { title: effectiveTitle(node), status: isNodeWaiting(node) ? "waiting" : "unfinished" },
}));

let lastGraphVisualSignature = "";
let graphContainers = null;
// Selection is deliberately NOT part of the rebuild signature: clicking a node
// used to replace the entire graph DOM (tens of thousands of elements on a large
// graph) just to move a highlight. Selection is applied in place by
// syncSelectionClasses, so only structure/view/collapse changes rebuild.
function graphRebuildSignature() {
  return graphTreeIdentity(state.graph) + JSON.stringify([
    state.viewFilter, JSON.stringify(state.taskFilter), state.showAccepted, state.peekNodeId,
    [...state.collapsed], [...state.autoCollapsed],
    [...state.expandedContainers], [...state.waitingExpanded], [...state.settledShown], state.editingNodeId,
    state.graph.priority?.questions]);
}

function wantsFullGraph() {
  return state.viewFilter !== "open" || state.showAccepted || acceptance.searching;
}
let fullGraphRequested = false;

function renderGraph() {
  if (!state.graph) return;
  if (state.graphPruned !== !wantsFullGraph() && !fullGraphRequested) {
    fullGraphRequested = true;
    loadState(true).finally(() => { fullGraphRequested = false; });
  }
  if (deferGraphWork("graph:render", render)) return;
  if (document.activeElement?.matches(".execution-prompt-editor textarea")) return;
  const archived = state.viewFilter === "archived";
  elements.toggleAccepted.disabled = archived;
  elements.toggleAccepted.textContent = archived || state.showAccepted ? "隐藏已验收/已完成" : "显示已验收/已完成";
  elements.toggleAccepted.setAttribute("aria-pressed", String(archived || state.showAccepted));
  const signature = graphRebuildSignature();
  if (signature === lastGraphVisualSignature) {
    syncSelectionClasses();
    return;
  }
  lastGraphVisualSignature = signature;
  focusIndex = null;
  state.taskPresentation = currentTaskPresentation();
  const waiting = waitingPresentation(state.graph);
  state.waitingScopeIds = waiting.scope;
  state.waitingRootIds = waitingFoldIds(state.graph, waiting);
  state.settledCounts = new Map();
  let nodes = applyStatusFilter(visibleNodesForFilter(graphNodes()));
  renderedEntries = new Set();
  treeLayoutChanged = false;
  elements.emptyState.hidden = nodes.length > 0;
  elements.camera.hidden = nodes.length === 0;
  if (!nodes.length) {
    elements.graphLayer.replaceChildren();
    graphContainers = null;
    cardResizeObserver.disconnect();
    entryCache.clear();
    invalidateRelationGeometry();
    return;
  }

  const ids = new Set(nodes.map((node) => node.id));
  state.layoutParents = new Map(nodes.map(node => [node.id, layoutParentId(node, ids)]));
  if (state.viewFilter === "open" && !state.showAccepted) {
    // A category the sorter made (project:reorg:*) is only a shelf label; with nothing open left on it, it goes.
    const waitingNow = new Set(waitingTaskNodes(state.graph).map(node => node.id));
    const holding = new Set(nodes.filter(node => !waitingNow.has(node.id)).map(node => state.layoutParents.get(node.id)));
    nodes = nodes.filter(node => !node.id.startsWith("project:reorg:") || waitingNow.has(node.id) ||
      holding.has(node.id) || node.id === state.selectedNodeId || node.id === state.peekNodeId);
    const kept = new Set(nodes.map(node => node.id));
    for (const id of [...ids]) if (!kept.has(id)) { ids.delete(id); state.layoutParents.delete(id); }
    for (const [id, parent] of state.layoutParents) if (parent && !ids.has(parent)) state.layoutParents.set(id, "");
  }
  taskDependencies = dependencyIndex(state.graph);
  updateScope(nodes);
  const priorityRanks = new Map(
    (state.graph?.priority?.orderedTaskIds || [])
      .filter((id) => openIds().has(id))
      .map((id, index) => [id, index])
  );
  const resolvedRanks = buildPriorityRanks(nodes, priorityRanks);
  // Waiting branches are hoisted into a shelf above the canvas: the card stays
  // readable at the top instead of sitting in a horizontal row of active
  // siblings. Parentage, order and children are untouched, only the render moves.
  // The shelf lists exactly what the 等待中 band lists: every waiting Task or
  // Project gets its own card, even under a waiting parent (2026-11-18). A
  // project whose tasks all wait, without waiting itself, keeps a card only
  // when none of its tasks already has one.
  const shelfNodes = [];
  const shelfSet = new Set();
  const inactiveNow = inactiveAgentNodeIds(state.graph);
  const shelfCandidates = waitingTaskNodes(state.graph).filter(node => !inactiveNow.has(node.id));
  for (const id of waiting.roots) {
    const node = nodeById(id);
    if (node && !shelfCandidates.includes(node) &&
        !shelfCandidates.some(item => hoistedAncestorId(item, new Set([id])))) shelfCandidates.push(node);
  }
  for (const node of waitingAttentionOrder(shelfCandidates, state.taskPresentation)) {
    if (!ids.has(node.id) || shelfSet.has(node.id)) continue;
    shelfNodes.push(node);
    shelfSet.add(node.id);
  }
  // Every waiting node renders folded unless the user opened that branch; the
  // shelf therefore starts as a row of cards, not a second graph.
  state.foldedWaiting = new Set(
    nodes
      .filter((node) => (waiting.roots.has(node.id) || shelfSet.has(node.id)) && !state.waitingExpanded.has(node.id))
      .map((node) => node.id)
  );
  const children = new Map();
  for (const node of nodes) {
    // A hoisted waiting branch leaves its sibling row entirely.
    if (shelfSet.has(node.id)) continue;
    const parentId = state.layoutParents.get(node.id);
    if (!parentId) continue;
    if (!children.has(parentId)) children.set(parentId, []);
    children.get(parentId).push(node);
  }
  for (const [parentId, values] of children) {
    children.set(parentId, sortedLayoutNodes(values, resolvedRanks));
  }
  const roots = sortedLayoutNodes(
    nodes.filter((node) => !state.layoutParents.get(node.id)),
    resolvedRanks
  );
  if (!graphContainers) {
    graphContainers = {
      stack: createElement("div", "graph-stack"),
      shelf: createElement("section", "graph-shelf"),
      head: createElement("div", "graph-shelf-head"),
      shelfRow: createElement("div", "graph-forest"),
      // An opened root stands alone at the top; everything that is not part of it waits in its own zone below.
      focusRow: createElement("div", "graph-forest graph-focus-row"),
      others: createElement("section", "graph-others"),
      othersHead: createElement("p", "graph-others-head"),
      // 2026-11-20: one row per priority tier (high / medium / low / none), so
      // yellow and green cards sit on their own rows below the red ones.
      tierRows: Object.fromEntries(["extreme", "high", "medium", "low", "none"].map(tier => {
        const row = createElement("div", "graph-forest graph-tier-row");
        row.dataset.tier = tier;
        return [tier, row];
      }))
    };
  }
  const { stack, shelf, head, shelfRow, focusRow, others, othersHead, tierRows } = graphContainers;
  const sections = [];
  const visited = new Set();
  // The shelf is built first so the flow below never repeats a hoisted branch.
  if (shelfNodes.length) {
    const foldedCount = shelfNodes.filter((node) =>
      state.foldedWaiting.has(node.id)
    ).length;
    const headingSignature = `${shelfNodes.length}:${foldedCount}`;
    if (head.dataset.signature !== headingSignature) {
      head.dataset.signature = headingSignature;
      treeLayoutChanged = true;
      head.replaceChildren(icon("clock", "graph-shelf-icon"), createElement("h2", "graph-shelf-label", "等待中"),
        createElement("span", "graph-shelf-count", String(shelfNodes.length)),
        createElement("span", "graph-shelf-hint", "等别人回复，或还没到时间"));
    }
    const shelfEntries = [];
    for (const node of shelfNodes) {
      const entry = createEntry(node, children, visited);
      if (entry) shelfEntries.push(entry);
    }
    reconcileGraphChildren(shelfRow, shelfEntries);
    reconcileGraphChildren(shelf, [head, shelfRow]);
    sections.push(shelf);
  }
  const forestEntries = [];
  for (const root of roots) {
    const entry = createEntry(root, children, visited);
    if (entry) forestEntries.push(entry);
  }
  for (const node of sortedLayoutNodes(
    nodes.filter((item) => !visited.has(item.id)),
    resolvedRanks
  )) {
    const entry = createEntry(node, children, visited);
    if (entry) forestEntries.push(entry);
  }
  const tierOf = entry => {
    const tier = state.taskPresentation?.get(entry.dataset.entryId)?.tier;
    return tierRows[tier] ? tier : "none";
  };
  const isOpenRoot = entry => children.get(entry.dataset.entryId)?.length && !isFolded(entry.dataset.entryId);
  const opened = forestEntries.filter(isOpenRoot), resting = forestEntries.filter(entry => !opened.includes(entry));
  reconcileGraphChildren(focusRow, opened);
  if (opened.length) sections.push(focusRow);
  const rows = [];
  for (const [tier, row] of Object.entries(tierRows)) {
    const entries = resting.filter(entry => tierOf(entry) === tier);
    reconcileGraphChildren(row, entries);
    if (entries.length) rows.push(row);
  }
  if (opened.length && rows.length) {
    const text = `其他任务 · ${resting.length}`;
    if (othersHead.textContent !== text) othersHead.textContent = text;
    reconcileGraphChildren(others, [othersHead, ...rows]);
    sections.push(others);
  } else {
    reconcileGraphChildren(others, []);
    sections.push(...rows);
  }
  reconcileGraphChildren(stack, sections);
  reconcileGraphChildren(elements.graphLayer, [stack]);
  for (const id of entryCache.keys()) {
    if (!renderedEntries.has(id)) {
      cardResizeObserver.unobserve(entryCache.get(id).anchor.firstElementChild);
      entryCache.delete(id);
    }
  }
  if (treeLayoutChanged || relationGeometry.edgeSource !== state.graph.edges) invalidateRelationGeometry();
  else relationGeometry.graph = state.graph;
  syncSelectionClasses();
  requestAnimationFrame(() => {
    drawConnections();
    if (!state.didInitialFit) {
      state.didInitialFit = true;
      homeView();
    }
  });
}

function render() {
  if (deferGraphWork("graph:render", render)) return;
  if (!state.graph) return;
  renderStatus();
  renderMetrics();
  renderWorkPanels();
  renderGraph();
  if (!elements.settingsDrawer.hidden) {
    renderPrioritySettings();
    renderReorganizationForm();
  }
}

function selectNode(nodeId) {
  state.selectedNodeId = nodeId;
  if (nodeId) state.multiSelectedIds.clear();
  syncSelectionClasses();
  // Only the selected card shows its details.
  const details = selectionElement(nodeId)?.querySelector(".node-details");
  for (const open of document.querySelectorAll(".node-details[open]")) if (open !== details) open.open = false;
  if (details) details.open = true;
  requestAnimationFrame(drawConnections);
}

function toggleMultiSelect(nodeId) {
  if (!nodeId) return;
  if (state.multiSelectedIds.has(nodeId)) {
    state.multiSelectedIds.delete(nodeId);
  } else {
    state.multiSelectedIds.add(nodeId);
  }
  const ids = [...state.multiSelectedIds];
  state.selectedNodeId = ids.length ? ids[ids.length - 1] : null;
  syncSelectionClasses();
  requestAnimationFrame(drawConnections);
}

// Only the elements whose selection actually changed are touched. The old
// version walked every node card on every selection change.
let paintedSelection = { selected: null, multi: new Set() };
function selectionElement(nodeId) {
  return document.querySelector(
    `.mind-node[data-node-id="${CSS.escape(nodeId)}"]`
  );
}

function syncSelectionClasses() {
  const nextMulti = state.multiSelectedIds;
  const nextSelected = state.selectedNodeId;
  const previous = paintedSelection;
  // Touch only nodes whose selected/multi membership changed, or whose card was
  // rebuilt since the last paint.
  const touched = new Set([...previous.multi, ...nextMulti]);
  if (previous.selected) touched.add(previous.selected);
  if (nextSelected) touched.add(nextSelected);
  for (const nodeId of touched) {
    const element = selectionElement(nodeId);
    if (!element) continue;
    element.classList.toggle("selected", nodeId === nextSelected);
    element.classList.toggle(
      "multi-selected",
      nextMulti.has(nodeId) && nodeId !== nextSelected
    );
  }
  paintedSelection = { selected: nextSelected, multi: new Set(nextMulti) };
}

// All boxes are read in one pass before any class is written. The old version
// interleaved reads and writes per node, forcing a layout per card per
// pointermove.
function marqueeHits(rect, boxes) {
  const hits = [];
  for (const [nodeId, box] of boxes) {
    const overlap = !(
      box.right < rect.left ||
      box.left > rect.right ||
      box.bottom < rect.top ||
      box.top > rect.bottom
    );
    if (overlap) hits.push(nodeId);
  }
  return hits;
}

function nodeBoxes() {
  const boxes = new Map();
  for (const element of document.querySelectorAll(".mind-node")) {
    boxes.set(element.dataset.nodeId, element.getBoundingClientRect());
  }
  return boxes;
}

function updateMarqueeSelection(rect) {
  const hits = marqueeHits(rect, state.marquee?.boxes || nodeBoxes());
  if (state.marquee?.additive) {
    const base = state.marquee.baseIds || new Set();
    state.multiSelectedIds = new Set([...base, ...hits]);
  } else {
    state.multiSelectedIds = new Set(hits);
  }
  state.selectedNodeId =
    state.multiSelectedIds.size === 1
      ? [...state.multiSelectedIds][0]
      : state.multiSelectedIds.size
        ? null
        : null;
  if (state.multiSelectedIds.size === 1) {
    state.selectedNodeId = [...state.multiSelectedIds][0];
  }
  syncSelectionClasses();
}

function beginEdit(nodeId) {
  if (state.editingNodeId && state.editingNodeId !== nodeId) {
    showToast("请先保存或取消当前编辑"); return;
  }
  beginGraphInteraction("quick-editor");
  if (!quickEditor.open(nodeId)) endGraphInteraction("quick-editor");
}

function cancelEdit() {
  const form = document.querySelector("form[data-editor-node-id]");
  if (form?.sgCanCancel?.() === false) return;
  const quick = quickEditor.cancel();
  if (state.newWaitingDraft && state.editingNodeId === state.newWaitingDraft.id) {
    removeWaitingTaskDraft();
    if (quick) endGraphInteraction("quick-editor");
    render();
    showToast(form?.sgWaitingOperation?.result ? "任务已保存，已关闭编辑" : "已取消新建，未写入任务图");
    return;
  }
  state.editingNodeId = null;
  state.editOriginal = null;
  if (quick) { endGraphInteraction("quick-editor"); scheduleReload(); return; }
  renderGraph();
}

// A waiting node folds through its own record, so opening one blocked branch
// never disturbs the manual collapse state of any other node.
function toggleFoldState(nodeId) {
  const node = nodeById(nodeId);
  if (node && state.waitingRootIds.has(nodeId)) {
    if (state.waitingExpanded.has(nodeId)) state.waitingExpanded.delete(nodeId);
    else state.waitingExpanded.add(nodeId);
    return;
  }
  if (state.expandedContainers.has(nodeId) && !isCollapsed(nodeId)) {
    state.expandedContainers.delete(nodeId);
  } else {
    state.collapsed.delete(nodeId);
    state.autoCollapsed.delete(nodeId);
    state.expandedContainers.add(nodeId);
  }
}

async function toggleCollapse(nodeId) {
  const opening = isFolded(nodeId);
  const before = document.querySelector(`.mind-node[data-node-id="${CSS.escape(nodeId)}"]`)?.getBoundingClientRect();
  toggleFoldState(nodeId);
  if (opening) {
    // Opening a card closes its open neighbours, so the canvas never holds two spread-out branches.
    const parent = state.layoutParents.get(nodeId);
    for (const id of [...state.expandedContainers])
      if (id !== nodeId && state.layoutParents.get(id) === parent) state.expandedContainers.delete(id);
    for (const id of [...state.waitingExpanded]) if (id !== nodeId && !parent) state.waitingExpanded.delete(id);
  }
  renderGraph();
  focusBranch(nodeId, opening, before);
  await persistCollapseState();
}

let glideTimer = null;
function glideCamera() {
  clearTimeout(glideTimer);
  elements.camera.classList.add("gliding");
  glideTimer = setTimeout(() => elements.camera.classList.remove("gliding"), 260);
  applyCamera();
}

// After opening: the card sits near the top centre with its row below it, zoomed out only as far as the row
// needs. After closing: the card stays where the pointer left it.
function focusBranch(nodeId, opened, before = null) {
  requestAnimationFrame(() => {
    const entry = entryCache.get(nodeId)?.entry;
    const card = entry?.querySelector(":scope > .node-anchor > .mind-node");
    if (!card?.isConnected) return;
    const viewport = elements.viewport.getBoundingClientRect();
    if (!opened && before) {
      const now = card.getBoundingClientRect();
      // …unless that is off screen: the branch above it may have been what filled the view.
      const inside = (value, low, high) => Math.min(Math.max(value, low + 48), high - 48);
      state.panX += inside(before.left, viewport.left, viewport.right - now.width) - now.left;
      state.panY += inside(before.top, viewport.top, viewport.bottom - now.height) - now.top;
      applyCamera();
      return;
    }
    const branch = elementBox(entry), own = elementBox(card);
    const room = { width: viewport.width - 64, height: viewport.height - 96 };
    state.scale = Math.min(1, Math.max(0.62, Math.min(room.width / branch.width, Math.max(0.8, room.height / branch.height))));
    const focus = branch.width * state.scale <= room.width ? branch : own;
    state.panX = viewport.width / 2 - (focus.left + focus.width / 2) * state.scale;
    const spare = viewport.height - branch.height * state.scale;
    state.panY = Math.max(48, spare * 0.35) - own.top * state.scale;
    glideCamera();
  });
}

// Opening view: the waiting shelf and the top priority row, readable, from the left edge.
function homeView() {
  const viewport = elements.viewport.getBoundingClientRect();
  const width = elements.graphLayer.offsetWidth;
  state.scale = Math.min(1, Math.max(0.75, viewport.width / width));
  state.panX = Math.max(0, (viewport.width - width * state.scale) / 2);
  state.panY = 0;
  applyCamera();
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

async function addRootTask() {
  openNewDraft("Task", null, false);
}

function selectionIds() {
  const ids = new Set(state.multiSelectedIds);
  if (state.selectedNodeId) ids.add(state.selectedNodeId);
  return [...ids].filter((id) => nodeById(id));
}

async function deleteSelected() {
  const ids = selectionIds();
  if (!ids.length) return;
  let deleted = 0;
  for (const id of ids) {
    try {
      const response = await request("SG_DELETE_NODE", { nodeId: id });
      rememberDelete(undoStack, response.undo);
      deleted += 1;
    } catch (error) {
      showToast(error.message, true);
    }
  }
  state.selectedNodeId = null;
  state.multiSelectedIds.clear();
  state.editingNodeId = null;
  await loadState();
  if (deleted) showToast(`已删除 ${deleted} 个节点 · Ctrl+Z 可撤回`);
}

async function acceptSelected() {
  const ids = selectionIds();
  if (!ids.length) return;
  const changes = ids.filter(id => nodeById(id)).map(nodeId => ({
    nodeId, accepted: !nodeById(nodeId).user?.accepted
  }));
  await acceptance.change(ids, changes.some(item => item.accepted), { changes });
}

async function collapseSelected() {
  const ids = selectionIds();
  if (!ids.length) return;
  for (const id of ids) toggleFoldState(id);
  await persistCollapseState();
  renderGraph();
  showToast(`已折叠/展开 ${ids.length} 个节点`);
}

async function moveSelected(direction) {
  const ids = selectionIds();
  if (!ids.length) return;
  const coreDirection = direction === "left" ? "up" : "down";
  for (const id of ids) {
    try {
      await request("SG_MOVE_NODE", { nodeId: id, direction: coreDirection });
    } catch (error) {
      showToast(error.message, true);
    }
  }
  await loadState();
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
    selectNode(undo.nodeId);
    showToast("删除已撤回");
  } catch (error) {
    showToast(error.message, true);
  }
}

function displayedSiblingIds(parentId) {
  const nodes = graphNodes().filter(
    (node) => effectiveParentId(node) === (parentId || null)
  );
  const priorityRanks = new Map(
    (state.graph?.priority?.orderedTaskIds || [])
      .filter((id) => openIds().has(id))
      .map((id, index) => [id, index])
  );
  return sortedLayoutNodes(nodes, buildPriorityRanks(nodes, priorityRanks))
    .map((node) => node.id);
}

function buildNodeDropPayload(sourceId, targetId, position) {
  const target = nodeById(targetId);
  const parentId =
    position === "inside" ? targetId : effectiveParentId(target) || null;
  const payload = {
    nodeId: sourceId,
    targetId,
    position,
    mutationKey: parentId || "__root__",
    mutationVersion: `${String(Date.now()).padStart(13, "0")}:${crypto.randomUUID()}`
  };
  if (position !== "inside") {
    const ids = displayedSiblingIds(parentId).filter((id) => id !== sourceId);
    const targetIndex = ids.indexOf(targetId);
    if (targetIndex < 0) throw new Error("目标节点已不在当前同级行");
    ids.splice(targetIndex + (position === "after" ? 1 : 0), 0, sourceId);
    payload.orderedSiblingIds = ids;
  }
  return payload;
}

async function settleStructureDrop(token, response = null) {
  const pending = pendingStructureDrops.get(token);
  if (!pending) return;
  clearTimeout(pending.verifyTimer);
  const hasNewer = [...pendingStructureDrops.keys()].some((value) => value > token);
  pendingStructureDrops.delete(token);
  await loadState(true).catch(() => {});
  if (!hasNewer) {
    showToast(
      response?.priorityChanged
        ? "左右顺序与任务优先级已保存"
        : "节点位置已保存"
    );
  }
}

async function failStructureDrop(token) {
  const pending = pendingStructureDrops.get(token);
  if (!pending) return;
  clearTimeout(pending.verifyTimer);
  const hasNewer = [...pendingStructureDrops.keys()].some((value) => value > token);
  pendingStructureDrops.delete(token);
  await loadState(true).catch(() => {});
  if (!hasNewer) showToast("顺序未保存，已恢复后台状态", true);
}

async function verifyStructureDrop(token) {
  const pending = pendingStructureDrops.get(token);
  if (!pending) return;
  const receipt = await request("SG_GET_DROP_RECEIPT", { key: pending.payload.mutationKey }).catch(() => ({}));
  const storedVersion = receipt.version || "";
  if (
    storedVersion &&
    storedVersion >= pending.payload.mutationVersion
  ) {
    await settleStructureDrop(token);
  } else if ([...pendingStructureDrops.keys()].some((value) => value > token)) {
    pendingStructureDrops.delete(token);
  } else {
    await failStructureDrop(token);
  }
}

async function retryStructureDrop(token) {
  const pending = pendingStructureDrops.get(token);
  if (!pending || pending.retried) return;
  pending.retried = true;
  try {
    const response = await request("SG_REPARENT_NODE", pending.payload);
    await settleStructureDrop(token, response);
  } catch (error) {
    if (error?.code === "SG_REQUEST_TIMEOUT" && error.pendingResponse) {
      error.pendingResponse
        .then((response) => settleStructureDrop(token, response))
        .catch(() => {});
      pending.verifyTimer = setTimeout(() => {
        verifyStructureDrop(token).catch(() => failStructureDrop(token));
      }, 30000);
      return;
    }
    pending.verifyTimer = setTimeout(() => {
      verifyStructureDrop(token).catch(() => failStructureDrop(token));
    }, 800);
  }
}

async function performDrop(sourceId, targetId, position) {
  const target = nodeById(targetId);
  if (!target || sourceId === targetId) return;
  const token = ++structureDropToken;
  let payload;
  let optimistic;
  try {
    payload = buildNodeDropPayload(sourceId, targetId, position);
    optimistic = applyManualNodeDrop(structuredClone(state.graph), payload);
  } catch (error) {
    showToast(error.message, true);
    return;
  }
  pendingStructureDrops.set(token, { payload, retried: false, verifyTimer: null });
  ++stateLoadGeneration;
  state.graph = optimistic.graph;
  state.collapsed.delete(optimistic.parentId);
  state.autoCollapsed.delete(optimistic.parentId);
  await chrome.storage.local.set({
    [COLLAPSED_KEY]: [...state.collapsed],
    [AUTOCOLLAPSED_KEY]: [...state.autoCollapsed]
  });
  render();
  selectNode(sourceId);
  showToast(
    position === "inside"
      ? "已移动为子节点，正在保存"
      : "已调整左右顺序，正在保存"
  );
  try {
    const response = await request("SG_REPARENT_NODE", payload);
    await settleStructureDrop(token, response);
  } catch (error) {
    if (error?.code === "SG_REQUEST_TIMEOUT" && error.pendingResponse) {
      error.pendingResponse
        .then((response) => settleStructureDrop(token, response))
        .catch(() => {});
      retryStructureDrop(token).catch(() => {});
      return;
    }
    await failStructureDrop(token);
  }
}

import { installNodeDrag } from "./node-drag.js";
installNodeDrag({
  viewport: elements.viewport, state, drop: performDrop,
  canStart: () => !acceptance.busy && !priorityOrderSaving,
  pan: (dx, dy) => { state.panX += dx; state.panY += dy; applyCamera(); },
  finish: () => {
    if (reloadAfterDrag) { reloadAfterDrag = false; loadState(true).catch(console.error); }
  }
});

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
    const parent = nodeById(state.layoutParents.get(node.id));
    if (parent) selectNode(parent.id);
    return;
  }
  if (direction === "child") {
    const child = (children.get(node.id) || []).find(item => state.layoutParents.has(item.id));
    if (child) selectNode(child.id);
    return;
  }
  const parentId = effectiveParentId(node);
  const siblings = sortedNodes(
    graphNodes().filter(
      (item) => effectiveParentId(item) === (parentId || null)
    )
  );
  const index = siblings.findIndex((item) => item.id === node.id);
  const target = direction === "previous" ? siblings[index - 1] : siblings[index + 1];
  if (target) selectNode(target.id);
}

function elementBox(element) {
  const rect = element.getBoundingClientRect();
  const layerRect = elements.graphLayer.getBoundingClientRect();
  return {
    left: (rect.left - layerRect.left) / state.scale,
    top: (rect.top - layerRect.top) / state.scale,
    width: rect.width / state.scale,
    height: rect.height / state.scale
  };
}

function svgPath(className, d) {
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("class", className);
  path.setAttribute("d", d);
  return path;
}

function curveBetween(from, to) {
  const startX = from.left + from.width / 2;
  const startY = from.top + from.height;
  const endX = to.left + to.width / 2;
  const endY = to.top;
  const bend = Math.max(28, (endY - startY) * 0.46);
  return `M ${startX} ${startY} C ${startX} ${startY + bend}, ${
    endX
  } ${endY - bend}, ${endX} ${endY}`;
}

// A hoisted waiting branch keeps its parent rail, but the parent now sits below
// it: leave the parent's top edge and enter the card from its bottom edge.
function curveFromBelow(from, to) {
  const startX = from.left + from.width / 2;
  const startY = from.top;
  const endX = to.left + to.width / 2;
  const endY = to.top + to.height;
  const bend = Math.max(28, (startY - endY) * 0.46);
  return `M ${startX} ${startY} C ${startX} ${startY - bend}, ${
    endX
  } ${endY + bend}, ${endX} ${endY}`;
}

// 11-20: parent and child side by side (the waiting shelf is one row) used to
// get a bottom→top S-curve that dived under both cards and crossed its
// neighbours. Same-row pairs get an arch over the top instead, dot on the child.
function curveSameRow(from, to) {
  const startX = from.left + from.width / 2, startY = from.top;
  const endX = to.left + to.width / 2, endY = to.top;
  const lift = Math.min(110, Math.max(36, Math.abs(endX - startX) * 0.18));
  const top = Math.min(startY, endY) - lift;
  return `M ${startX} ${startY} C ${startX} ${top}, ${endX} ${top}, ${endX} ${endY}`;
}

// A child on a wrapped row is reached through the gap beside its column and entered from the left,
// so the line never runs behind the cards above it.
function curveToWrapped(from, to, rowTop) {
  const startX = from.left + from.width / 2, startY = from.top + from.height;
  const gutter = to.left - 9, bus = rowTop - 16, endY = to.top + 26;
  const bend = Math.max(14, (bus - startY) * 0.6);
  return `M ${startX} ${startY} C ${startX} ${startY + bend}, ${gutter} ${bus - bend}, ${gutter} ${bus} L ${gutter} ${
    endY - 8} Q ${gutter} ${endY}, ${to.left} ${endY}`;
}

function parentCurve(from, to, rowTop = to.top) {
  if (to.top > rowTop + 8 && rowTop > from.top) return { hoisted: false, d: curveToWrapped(from, to, rowTop) };
  const sameRow = from.top < to.top + to.height && to.top < from.top + from.height;
  if (sameRow) return { hoisted: false, d: curveSameRow(from, to) };
  const hoisted = to.top < from.top;
  return { hoisted, d: hoisted ? curveFromBelow(from, to) : curveBetween(from, to) };
}

// Cache relation geometry across updates. Selection refreshes labels immediately;
// height-only changes then adjust affected branches through ResizeObserver.
let relationGeometry = { graph: null, nodes: null, edges: null };
let viewportSize = { width: elements.viewport.clientWidth, height: elements.viewport.clientHeight };
new ResizeObserver(([entry]) => {
  const previous = viewportSize;
  viewportSize = { width: entry.contentRect.width, height: entry.contentRect.height };
  const selected = entryCache.get(state.selectedNodeId)?.anchor.firstElementChild;
  if (selected && state.didInitialFit && viewportSize.width < previous.width) {
    const viewport = elements.viewport.getBoundingClientRect();
    const card = selected.getBoundingClientRect();
    const left = card.left - viewport.left, right = card.right - viewport.left;
    // Keep a previously visible selection readable when the canvas narrows.
    // A task the user deliberately panned away from stays off screen.
    if (left >= 0 && right <= previous.width && card.width + 32 <= viewportSize.width &&
        right > viewportSize.width - 16) {
      state.panX -= right - viewportSize.width + 16;
      applyCamera();
    }
  }
  updateViewportPaint();
}).observe(elements.viewport);

function invalidateRelationGeometry(detail = { reason: "layout" }) {
  performance.clearMarks("sg:geometry-invalidation");
  performance.mark("sg:geometry-invalidation", { detail });
  relationGeometry = { graph: null, nodes: null, edges: null };
  elements.relationLabelLayer.replaceChildren();
}

const relationLabels = {
  derived_from: "源自",
  supports: "支持",
  contradicts: "冲突",
  resolves: "解决",
  related_to: "相关",
  depends_on: "前置"
};

function relationEndpoints(from, to, dependency) {
  let startX = from.left + from.width / 2, startY = from.top + from.height / 2;
  let endX = to.left + to.width / 2, endY = to.top + to.height / 2;
  if (dependency) {
    if (Math.abs(endX - startX) >= Math.abs(endY - startY)) {
      const direction = Math.sign(endX - startX) || 1;
      startX += direction * (from.width / 2 + 3);
      endX -= direction * (to.width / 2 + 5);
    } else {
      const direction = Math.sign(endY - startY);
      startY += direction * (from.height / 2 + 3);
      endY -= direction * (to.height / 2 + 5);
    }
  }
  return { startX, startY, endX, endY };
}

function measureRelationGeometry() {
  updateRelationSize();

  const nodeElements = new Map(
    [...document.querySelectorAll(".mind-node[data-node-id]")].map(
      (element) => [element.dataset.nodeId, element]
    )
  );
  // Finish all layout reads before writing any SVG paths. Interleaving them
  // forced one synchronous layout per edge on large graphs.
  const layerRect = elements.graphLayer.getBoundingClientRect();
  const boxes = new Map([...nodeElements].map(([id, element]) => {
    const rect = element.getBoundingClientRect();
    // ResizeObserver may deliver its notification after this measurement.
    // Record the measured border box so that notification cannot invalidate
    // geometry we have already rebuilt for exactly the same layout.
    cardSizes.set(element, { width: rect.width / state.scale, height: rect.height / state.scale });
    const entry = element.closest(".mind-entry");
    const layoutParent = entry?.parentElement.closest(".mind-entry")?.dataset.entryId || "";
    return [id, { element, layoutParent, shelf: Boolean(entry?.closest(".graph-shelf")),
      laned: Boolean(entry?.parentElement.querySelector(":scope > .lane-head")),
      left: (rect.left - layerRect.left) / state.scale,
      top: (rect.top - layerRect.top) / state.scale,
      width: rect.width / state.scale, height: rect.height / state.scale }];
  }));
  const pathFragment = document.createDocumentFragment();
  const definitions = document.createElementNS(SVG_NS, "defs");
  const marker = document.createElementNS(SVG_NS, "marker");
  marker.id = "task-dependency-arrow";
  marker.setAttribute("viewBox", "0 0 10 10");
  marker.setAttribute("refX", "9");
  marker.setAttribute("refY", "5");
  marker.setAttribute("markerWidth", "7");
  marker.setAttribute("markerHeight", "7");
  marker.setAttribute("orient", "auto");
  const arrow = document.createElementNS(SVG_NS, "path");
  arrow.setAttribute("d", "M 0 0 L 10 5 L 0 10 z");
  arrow.setAttribute("fill", "#9b6519");
  arrow.setAttribute("stroke", "none");
  marker.append(arrow);
  // 11-20: a parent→child line ends in a small dot on the child, so it never
  // reads like a 前置 arrow.
  const dot = document.createElementNS(SVG_NS, "marker");
  dot.id = "task-child-dot";
  dot.setAttribute("viewBox", "0 0 10 10");
  dot.setAttribute("refX", "5");
  dot.setAttribute("refY", "5");
  dot.setAttribute("markerWidth", "8");
  dot.setAttribute("markerHeight", "8");
  const circle = document.createElementNS(SVG_NS, "circle");
  circle.setAttribute("cx", "5"); circle.setAttribute("cy", "5"); circle.setAttribute("r", "4");
  circle.setAttribute("class", "relation-child-dot");
  dot.append(circle);
  // 11-20 v2: a hollow ring marks the 上级 end; lit copies follow the highlight colours.
  const ring = dot.cloneNode(true);
  ring.id = "task-parent-ring";
  ring.firstChild.setAttribute("class", "relation-parent-ring");
  ring.firstChild.setAttribute("r", "3.2");
  const litDot = dot.cloneNode(true);
  litDot.id = "task-child-dot-lit";
  litDot.firstChild.setAttribute("class", "relation-child-dot lit");
  const litArrow = marker.cloneNode(true);
  litArrow.id = "task-dependency-arrow-lit";
  litArrow.firstChild.setAttribute("class", "lit");
  definitions.append(marker, dot, ring, litDot, litArrow);
  pathFragment.append(definitions);
  const paths = [];
  const addPath = (path, from, to, secondary = null) => {
    path.dataset.from = from.element.dataset.nodeId;
    path.dataset.to = to.element.dataset.nodeId;
    pathFragment.append(path);
    const left = Math.min(from.left, to.left);
    const top = Math.min(from.top, to.top) - 28;
    paths.push({ element: path, from, to, secondary, left, top,
      width: Math.max(from.left + from.width, to.left + to.width) - left,
      height: Math.max(from.top + from.height, to.top + to.height) - top });
  };
  const firstRow = new Map();
  for (const [id, box] of boxes) {
    const parent = state.layoutParents.get(id);
    if (parent) firstRow.set(parent, Math.min(firstRow.get(parent) ?? Infinity, box.top));
  }
  for (const [id, to] of boxes) {
    const parentId = state.layoutParents.get(id), from = boxes.get(parentId);
    if (!from || from.shelf !== to.shelf) continue;
    const { hoisted, d } = parentCurve(from, to, firstRow.get(parentId));
    // 分了段的卡靠小标题就看得出归谁，线只在鼠标放上去时亮，不然全从别的卡背后穿过去。
    const parentPath = svgPath(`relation-parent${hoisted ? " relation-hoisted" : ""}${to.laned ? " relation-laned" : ""}`, d);
    parentPath.setAttribute("marker-end", "url(#task-child-dot)");
    parentPath.setAttribute("marker-start", "url(#task-parent-ring)");
    addPath(parentPath, from, to);
  }

  const secondary = [];
  for (const edge of Object.values(state.graph.edges || {})) {
    if (edge.type === "parent_of") continue;
    // depends_on is stored as 后做 → 先做; draw it 先做 → 后做 so the arrow
    // points at the task that has to wait.
    const flip = edge.type === "depends_on";
    const from = boxes.get(flip ? edge.to : edge.from);
    const to = boxes.get(flip ? edge.from : edge.to);
    if (!from || !to || from.shelf !== to.shelf) continue;
    const { startX, startY, endX, endY } = relationEndpoints(from, to, edge.type === "depends_on");
    const d = `M ${startX} ${startY} Q ${(startX + endX) / 2} ${
      Math.min(startY, endY) - 28
    }, ${endX} ${endY}`;
    const line = { edge, startX, startY, endX, endY };
    const path = svgPath(`relation-secondary relation-${edge.type.replace("_", "")}`, d);
    if (edge.type === "depends_on") path.setAttribute("marker-end", "url(#task-dependency-arrow)");
    addPath(path, from, to, line);
    secondary.push(line);
  }
  elements.relationLayer.append(pathFragment);
  return { graph: state.graph, edgeSource: state.graph.edges, nodes: boxes, edges: secondary, paths };
}

function updateRelationSize() {
  const width = elements.graphLayer.offsetWidth, height = elements.graphLayer.offsetHeight;
  elements.relationLayer.setAttribute("width", width);
  elements.relationLayer.setAttribute("height", height);
  elements.relationLayer.setAttribute("viewBox", `0 0 ${width} ${height}`);
}

// Labels live in their own layer so refreshing them never rebuilds the edges.
function renderRelationLabels() {
  elements.relationLabelLayer.replaceChildren();
  if (!relationGeometry.edges) return;
  for (const { edge, startX, startY, endX, endY } of relationGeometry.edges) {
    // 前置 lines always say what they are; other relation labels only on selection.
    if (
      edge.type !== "depends_on" &&
      state.selectedNodeId !== edge.from &&
      state.selectedNodeId !== edge.to
    ) {
      continue;
    }
    const label = document.createElementNS(SVG_NS, "text");
    label.setAttribute("class", "relation-label");
    label.setAttribute("x", (startX + endX) / 2);
    label.setAttribute("y", (startY + endY) / 2 - 7);
    label.textContent = relationLabels[edge.type] || edge.type;
    label.dataset.from = edge.from; label.dataset.to = edge.to;
    elements.relationLabelLayer.append(label);
  }
  applyRelationFocus();
}

// 11-20 v2: lines overlap on a busy canvas, so who-points-to-whom is shown on demand.
// Hover (or select) a card → only its lines stay lit and flow 上级/先做 → 下级/后做,
// the rest fade, and every linked card wears a pill: 上级 / 下级 / 先做 / 后做.
let relationHoverId = null, relationFocusFrame = 0;
const relationTagged = new Set();
function applyRelationFocus() {
  const id = relationHoverId || state.selectedNodeId || null;
  for (const element of relationTagged) { delete element.dataset.rel; delete element.dataset.relSelf; }
  relationTagged.clear();
  for (const element of elements.relationLayer.querySelectorAll(".lit")) element.classList.remove("lit");
  const lit = id ? (relationGeometry.paths || []).filter(path => path.element.dataset.from === id || path.element.dataset.to === id) : [];
  for (const layer of [elements.relationLayer, elements.relationLabelLayer]) layer.classList.toggle("focused", lit.length > 0);
  if (!lit.length) return;
  for (const path of lit) {
    path.element.classList.add("lit");
    const outgoing = path.element.dataset.from === id;
    const type = path.secondary?.edge.type;
    if (type && type !== "depends_on") continue;
    const other = (outgoing ? path.to : path.from).element;
    other.dataset.rel = type ? (outgoing ? "after" : "before") : (outgoing ? "child" : "parent");
    relationTagged.add(other);
  }
  for (const label of elements.relationLabelLayer.querySelectorAll("text"))
    label.classList.toggle("lit", label.dataset.from === id || label.dataset.to === id);
  const self = (relationGeometry.nodes?.get(id) || {}).element;
  if (self) { self.dataset.relSelf = ""; relationTagged.add(self); }
}
function setRelationHover(id) {
  if (id === relationHoverId) return;
  relationHoverId = id;
  cancelAnimationFrame(relationFocusFrame);
  relationFocusFrame = requestAnimationFrame(applyRelationFocus);
}
elements.graphLayer.addEventListener("pointerover", event => {
  setRelationHover(event.target.closest?.(".mind-node[data-node-id]")?.dataset.nodeId || null);
});
elements.graphLayer.addEventListener("pointerleave", () => setRelationHover(null));

function drawConnections() {
  if (deferGraphWork("graph:connections", drawConnections)) return;
  if (!state.graph || elements.camera.hidden) return;
  if (relationGeometry.edgeSource !== state.graph.edges || !relationGeometry.edges) {
    invalidateRelationGeometry();
    elements.relationLayer.replaceChildren();
    relationGeometry = measureRelationGeometry();
  }
  relationGeometry.graph = state.graph;
  renderRelationLabels();
  updateViewportPaint();
}

// Visibility preserves the exact flex layout and drag hitboxes. Only paint is
// culled; cached world coordinates keep camera frames free of card layout reads.
function updateViewportPaint() {
  if (!relationGeometry.nodes) return;
  const margin = 400 / state.scale;
  const view = {
    left: -state.panX / state.scale - margin,
    top: -state.panY / state.scale - margin,
    right: (viewportSize.width - state.panX) / state.scale + margin,
    bottom: (viewportSize.height - state.panY) / state.scale + margin
  };
  const activeCard = document.activeElement?.closest(".mind-node");
  const update = box => {
    const visible = intersectsViewport(box, view) ||
      box.element === activeCard;
    if (box.visible === visible) return;
    box.visible = visible;
    const visibility = visible ? "" : "hidden";
    if (box.element.style.visibility !== visibility) box.element.style.visibility = visibility;
  };
  for (const box of relationGeometry.nodes.values()) update(box);
  for (const box of relationGeometry.paths || []) update(box);
}

function applyCamera() {
  elements.camera.style.transform = `translate(${state.panX}px, ${state.panY}px) scale(${state.scale})`;
  const label = `${Math.round(state.scale * 100)}%`;
  if (elements.zoomValue.textContent !== label) elements.zoomValue.textContent = label;
  updateViewportPaint();
}

let cameraFrame = null;
function scheduleCamera() {
  if (cameraFrame !== null) return;
  cameraFrame = requestAnimationFrame(() => { cameraFrame = null; applyCamera(); });
}

function setZoom(nextScale, clientX, clientY, scheduled = false) {
  const scale = Math.min(1.8, Math.max(0.28, nextScale));
  const rect = elements.viewport.getBoundingClientRect();
  const pointX = clientX ?? rect.left + rect.width / 2;
  const pointY = clientY ?? rect.top + rect.height / 2;
  const localX = (pointX - rect.left - state.panX) / state.scale;
  const localY = (pointY - rect.top - state.panY) / state.scale;
  state.panX = pointX - rect.left - localX * scale;
  state.panY = pointY - rect.top - localY * scale;
  state.scale = scale;
  if (scheduled) scheduleCamera(); else applyCamera();
}

function fitGraph() {
  if (!graphNodes().length) return;
  const viewport = elements.viewport.getBoundingClientRect();
  const width = elements.graphLayer.offsetWidth;
  const height = elements.graphLayer.offsetHeight;
  const scale = Math.min(
    1.15,
    Math.max(0.28, (viewport.width - 70) / width, 0.28),
    Math.max(0.28, (viewport.height - 70) / height, 0.28)
  );
  state.scale = scale;
  state.panX = (viewport.width - width * scale) / 2;
  state.panY = (viewport.height - height * scale) / 2;
  applyCamera();
}

function formatDuration(milliseconds) {
  if (!milliseconds) return "—";
  if (milliseconds < 1000) return `${Math.round(milliseconds)} ms`;
  return `${(milliseconds / 1000).toFixed(milliseconds < 10000 ? 1 : 0)} s`;
}

function renderMetrics() {
  const metrics = state.graph?.semantic?.metrics || {};
  const calls = Number(metrics.totalCalls) || 0;
  const intervalCount = Number(metrics.intervalCount) || 0;
  elements.metricActive.textContent = String(metrics.activeCalls || 0);
  elements.metricCalls.textContent = String(calls);
  elements.metricTokens.textContent = new Intl.NumberFormat("zh-CN", {
    notation: Number(metrics.totalTokens) > 9999 ? "compact" : "standard",
    maximumFractionDigits: 1
  }).format(metrics.totalTokens || 0);
  elements.metricDuration.textContent = formatDuration(
    calls ? (metrics.totalDurationMs || 0) / calls : 0
  );
  elements.metricInterval.textContent = formatDuration(
    intervalCount ? (metrics.totalIntervalMs || 0) / intervalCount : 0
  );
  elements.metricFailures.textContent = String(metrics.failedCalls || 0);
  elements.recentCalls.replaceChildren();
  (metrics.recent || []).slice(0, 5).forEach((call) => {
    const row = createElement(
      "div",
      `recent-call${call.status === "error" ? " error" : ""}`
    );
    row.append(
      createElement("strong", "", call.model || call.provider || "语义模型"),
      createElement("span", "", `${call.totalTokens || 0} token`),
      createElement("span", "", formatDuration(call.durationMs))
    );
    elements.recentCalls.append(row);
  });
  renderManualOrganizeStatus();
}

function setManualOrganizeStatus(element, status, text, title = "") {
  element.className = `manual-organize-status ${status}`;
  element.textContent = text;
  element.title = title;
}

function renderManualOrganizeStatus() {
  const semantic = state.graph?.semantic || {};
  const metrics = semantic.metrics || {};
  const pending = Object.values(state.conversations).reduce(
    (sum, conversation) => sum + Number(conversation.pendingCount || 0),
    0
  ) + Number(state.inbox?.pendingCount || 0);
  const activeCalls = Number(metrics.activeCalls || 0);
  const semanticFailed = semanticFailedNow(semantic);
  if (semanticFailed) {
    const error = cleanText(semantic.lastError) || "模型调用失败";
    setManualOrganizeStatus(
      elements.quickOrganizeStatus,
      "error",
      `快速整理本次失败 · ${error}`,
      error
    );
  } else if (activeCalls > 0) {
    setManualOrganizeStatus(
      elements.quickOrganizeStatus,
      "running",
      `快速整理中 · ${activeCalls} 个请求进行中 · ${pending} 条待解析`
    );
  } else if (pending) {
    setManualOrganizeStatus(
      elements.quickOrganizeStatus,
      "running",
      `等待后台整理 · ${pending} 条待解析`
    );
  } else if (semantic.lastRunAt) {
    setManualOrganizeStatus(
      elements.quickOrganizeStatus,
      "complete",
      `快速整理已完成 · ${formatCapturedAt(semantic.lastRunAt)}`
    );
  } else {
    setManualOrganizeStatus(
      elements.quickOrganizeStatus,
      "idle",
      "快速整理尚未开始"
    );
  }

  const reorganization = state.graph?.reorganization || {};
  if (reorganization.status === "analyzing") {
    setManualOrganizeStatus(
      elements.manualReorganizationStatus,
      "running",
      `15 轮整理中${reorganization.batchCount ? ` · 第 ${reorganization.currentBatch || 0}/${reorganization.batchCount} 批` : ""} · ${formatCapturedAt(reorganization.startedAt)} 开始`
    );
  } else if (reorganization.status === "blocked") {
    setManualOrganizeStatus(elements.manualReorganizationStatus, "error",
      `${reorganization.blockedSources || 1} 份 Agent 正文整理失败 · 可重试失败正文`);
  } else if (reorganization.status === "paused") {
    setManualOrganizeStatus(elements.manualReorganizationStatus, "idle",
      "Agent 正文整理已暂停 · 可手动快速整理");
  } else if (reorganization.status === "waiting_content") {
    setManualOrganizeStatus(elements.manualReorganizationStatus, "idle",
      "等待 Agent 正文补整理后重整");
  } else if (reorganization.status === "error" || reorganization.lastError) {
    const error = cleanText(reorganization.lastError) || "模型调用失败";
    const batch = reorganization.batchCount
      ? ` · 共 ${reorganization.batchCount} 批${reorganization.failedBatch ? `，失败第 ${reorganization.failedBatch} 批` : ""}`
      : "";
    const retry = reorganization.retryable === false ? " · 不可重试" : " · 可重试";
    setManualOrganizeStatus(
      elements.manualReorganizationStatus,
      "error",
      `15 轮整理已停止${batch}${retry} · ${error}`,
      error
    );
  } else if (reorganization.historyPending) {
    setManualOrganizeStatus(
      elements.manualReorganizationStatus,
      "idle",
      "等待 Agent 正文补整理后重整"
    );
  } else if (reorganization.lastRunAt) {
    setManualOrganizeStatus(
      elements.manualReorganizationStatus,
      "complete",
      `15 轮整理已完成 · ${formatCapturedAt(reorganization.lastRunAt)}` +
        (reorganization.movedNodeIds ? ` · 移动 ${reorganization.movedNodeIds.length} 张卡片` : "")
    );
  } else {
    setManualOrganizeStatus(
      elements.manualReorganizationStatus,
      "idle",
      "15 轮整理尚未开始"
    );
  }
}
function formatCapturedAt(value) {
  if (!value) return "刚刚";
  return new Intl.DateTimeFormat("zh-CN", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  }).format(new Date(value));
}

function renderPriorityRail() {
  renderGraph();
}

// One row of the priority list. Dragging a row is the user's explicit order
// instruction: it is pinned on the node so the next AI review keeps the slot
// instead of re-sorting it away.
function createPriorityRow(item, index, ordered) {
  const card = createElement("article", `priority-item ${item.importanceTier || "unreviewed"}`);
  card.dataset.nodeId = item.id;
  card.draggable = false;
  card.title = "上下拖动调整全局优先顺序，不改变父子关系";
  const rank = createElement("span", "priority-rank", item.inactive ? "—" : String(index + 1));
  const copy = createElement("div", "priority-body");
  copy.append(
    createElement("h4", "", item.title),
    createElement("p", "priority-project", item.project)
  );
  const meta = createElement("div", "priority-meta");
  if (item.inboxLinked) meta.append(createElement("span", "priority-badge", "收件箱"));
  if (item.inactive) {
    meta.append(createElement("span", "priority-badge",
      item.inboxState === "excluded" ? "AI 已排除" : "已完成／已验收"));
  } else if (item.unreviewed) {
    meta.append(createElement("span", "priority-badge", "待评估"));
  } else meta.append(
    createElement("span", "priority-badge", tierBadgeLabel(item.importanceTier)),
    createElement("span", "priority-badge", item.urgencyTier === "high" ? "紧急" : "非紧急")
  );
  if (item.waiting) meta.append(createElement("span", "priority-badge", "等待中"));
  if (item.userRank != null) {
    const pin = createElement("button", "priority-pin", priorityOrderSaving ? "保存中…" : "已固定");
    pin.disabled = priorityOrderSaving;
    pin.type = "button";
    pin.title = "顺序由你固定，AI 不会改动。点击交还给 AI 自动排序";
    pin.addEventListener("click", (event) => {
      event.stopPropagation();
      updatePriorityOrder({ releaseNodeIds: [item.id] }).catch((error) => showToast(error.message, true));
    });
    meta.append(pin);
  }
  copy.append(meta, createElement("p", "priority-reason", item.reason));
  card.append(rank, copy);
  if (item.unreviewed || item.inactive) {
    card.title = "点击查看任务与完整分支";
    card.addEventListener("click", () => {
      revealCurrentNode(nodeById(item.id)).catch(error => showToast(error.message, true));
    });
  } else installPriorityRowDrag(card, item, ordered.filter(row => !row.unreviewed && !row.inactive));
  return card;
}

function tierBadgeLabel(tier) {
  return { extreme: "极高优先级", high: "高重要", medium: "中重要", low: "低重要" }[tier] || "待评估";
}

// Pointer-based priority drag. Native HTML5 drag worked with synthetic
// DragEvents but was unreliable with a real mouse in extension pages.
let priorityDragId = null;
let priorityDropCard = null;
let priorityDropAfter = false;
let priorityDragSession = null;
let priorityDragFrame = null;

function clearPriorityDropMarker() {
  priorityDropCard?.classList.remove(
    "priority-drop-before",
    "priority-drop-after"
  );
  priorityDropCard = null;
}

function priorityStructureDrop(nodeId, targetId, position) {
  const node = nodeById(nodeId);
  const target = nodeById(targetId);
  if (
    !node ||
    !target ||
    effectiveType(node) !== "Task" ||
    effectiveType(target) !== "Task" ||
    effectiveParentId(node) !== effectiveParentId(target)
  ) {
    return null;
  }
  const parentId = effectiveParentId(target) || null;
  const ids = displayedSiblingIds(parentId).filter((id) => id !== nodeId);
  const targetIndex = ids.indexOf(targetId);
  if (targetIndex < 0) return null;
  ids.splice(targetIndex + (position === "after" ? 1 : 0), 0, nodeId);
  return {
    nodeId,
    targetId,
    position,
    orderedSiblingIds: ids
  };
}

function endPriorityPointerDrag(commit) {
  const session = priorityDragSession;
  if (!session) return;
  priorityDragSession = null;
  if (priorityDragFrame) cancelAnimationFrame(priorityDragFrame);
  priorityDragFrame = null;
  session.card.classList.remove("dragging");
  document.body.classList.remove("sg-priority-dragging");
  const targetCard = priorityDropCard;
  const after = priorityDropAfter;
  clearPriorityDropMarker();
  priorityDragId = null;
  endGraphInteraction("priority");
  if (!session.active || !commit || !targetCard) {
    loadState().catch(console.error);
    return;
  }
  const ids = [...session.orderedIds];
  const from = ids.indexOf(session.nodeId);
  const targetId = targetCard.dataset.nodeId;
  if (from < 0 || !targetId || targetId === session.nodeId) return;
  const [moved] = ids.splice(from, 1);
  const target = ids.indexOf(targetId);
  if (target < 0) return;
  ids.splice(target + (after ? 1 : 0), 0, moved);
  updatePriorityOrder({
    orderedTaskIds: ids,
    structureDrop: priorityStructureDrop(
      moved,
      targetId,
      after ? "after" : "before"
    )
  })
    .catch((error) => showToast(error.message, true));
}

function paintPriorityPointerDrag() {
  priorityDragFrame = null;
  const session = priorityDragSession;
  if (!session?.active) return;
  const { rail, railRect, rows } = session;
  let scrollDelta = 0;
  if (rail && railRect) {
    const edge = 38;
    const delta = session.y < railRect.top + edge
      ? -12
      : session.y > railRect.bottom - edge
        ? 12
        : 0;
    const next = Math.max(0, Math.min(session.maxScroll, rail.scrollTop + delta));
    scrollDelta = next - rail.scrollTop;
    if (scrollDelta) rail.scrollTop = next;
  }
  const offset = session.scrollTop - (rail?.scrollTop || 0);
  let target = null, targetRect = null, distance = Infinity;
  for (const { row, rect } of rows) {
    const score = Math.abs(session.y - (rect.top + offset + rect.height / 2));
    if (score < distance) {
      target = row; targetRect = rect; distance = score;
    }
  }
  if (!target) return;
  const after = session.y > targetRect.top + offset + targetRect.height / 2;
  if (priorityDropCard !== target || priorityDropAfter !== after) {
    clearPriorityDropMarker();
    priorityDropCard = target;
    priorityDropAfter = after;
    target.classList.add(after ? "priority-drop-after" : "priority-drop-before");
  }
  if (scrollDelta) {
    priorityDragFrame = requestAnimationFrame(paintPriorityPointerDrag);
  }
}

function openNewDraft(type, parentId, waiting) {
  if (state.newWaitingDraft || state.editingNodeId) {
    showToast("请先保存或取消当前编辑", true);
    return;
  }
  const draft = createWaitingTaskDraft(type, parentId, waiting);
  state.newWaitingDraft = draft;
  state.viewFilter = "open";
  elements.viewFilter.value = "open";
  try { localStorage.setItem("ctg:view-filter", "open"); } catch {}
  state.graph = {
    ...state.graph,
    nodes: { ...state.graph.nodes, [draft.id]: draft }
  };
  // A draft can be outside the visible tree or opened while the canvas is hidden.
  beginGraphInteraction("quick-editor");
  if (!quickEditor.open(draft.id)) {
    removeWaitingTaskDraft();
    endGraphInteraction("quick-editor");
  }
}

function handlePriorityPointerMove(event) {
  const session = priorityDragSession;
  if (!session || (event.type !== "mousemove" && session.pointerId !== event.pointerId)) return;
  session.x = event.clientX;
  session.y = event.clientY;
  if (!session.active) {
    if (Math.hypot(
      session.x - session.startX,
      session.y - session.startY
    ) < 5) return;
    session.rail = elements.priorityList.closest(".priority-rail");
    session.railRect = session.rail?.getBoundingClientRect();
    session.scrollTop = session.rail?.scrollTop || 0;
    session.maxScroll = session.rail ? session.rail.scrollHeight - session.rail.clientHeight : 0;
    session.rows = [...elements.priorityList.querySelectorAll(".priority-item[data-node-id]")]
      .filter(row => row.dataset.nodeId !== session.nodeId)
      .map(row => ({ row, rect: row.getBoundingClientRect() }));
    session.active = true;
    priorityDragId = session.nodeId;
    ++stateLoadGeneration;
    session.card.classList.add("dragging");
    document.body.classList.add("sg-priority-dragging");
  }
  event.preventDefault();
  if (!priorityDragFrame) {
    priorityDragFrame = requestAnimationFrame(paintPriorityPointerDrag);
  }
}
window.addEventListener("pointermove", handlePriorityPointerMove, true);
window.addEventListener("mousemove", handlePriorityPointerMove, true);

function handlePriorityPointerUp(event) {
  if (!priorityDragSession ||
      (event.type !== "mouseup" && priorityDragSession.pointerId !== event.pointerId)) return;
  event.preventDefault();
  if (priorityDragSession.active) {
    priorityDragSession.x = event.clientX;
    priorityDragSession.y = event.clientY;
    if (priorityDragFrame) cancelAnimationFrame(priorityDragFrame);
    paintPriorityPointerDrag();
  }
  endPriorityPointerDrag(true);
}
window.addEventListener("pointerup", handlePriorityPointerUp, true);
window.addEventListener("mouseup", handlePriorityPointerUp, true);
window.addEventListener("pointercancel", () => endPriorityPointerDrag(false), true);
window.addEventListener("blur", () => endPriorityPointerDrag(false));
document.addEventListener("keydown", (event) => {
  handleDeleteShortcut(event, {
    blocked: elements.settingsDrawer.hidden === false || !!state.editingNodeId,
    selected: selectionIds().length > 0, remove: deleteSelected, undo: undoDelete,
  });
}, true);

document.addEventListener("keydown", (event) => {
  if (priorityDragSession && event.key === "Escape") {
    event.preventDefault();
    event.stopImmediatePropagation();
    endPriorityPointerDrag(false);
  }
}, true);

function reorderRenderedGraphForPriority() {
  const entries = [
    ...elements.graphLayer.querySelectorAll(".mind-entry[data-entry-id]")
  ];
  if (!entries.length) return false;
  const nodes = entries
    .map((entry) => nodeById(entry.dataset.entryId))
    .filter(Boolean);
  const priorityRanks = new Map(
    (state.graph?.priority?.orderedTaskIds || [])
      .filter((id) => openIds().has(id))
      .map((id, index) => [id, index])
  );
  const resolvedRanks = buildPriorityRanks(nodes, priorityRanks);
  // Top-level cards live in one row per tier; a card whose tier changed must
  // move rows, which only a full render does.
  const tierRows = [...elements.graphLayer.querySelectorAll(".graph-stack > .graph-tier-row")];
  for (const row of tierRows)
    for (const entry of row.children) {
      const tier = state.taskPresentation?.get(entry.dataset.entryId)?.tier || "none";
      if (row.dataset.tier !== (["extreme", "high", "medium", "low"].includes(tier) ? tier : "none")) return false;
    }
  const containers = [
    ...elements.graphLayer.querySelectorAll(".mind-children"),
    ...tierRows
  ];
  for (const container of containers) {
    const directEntries = [...container.children].filter(
      (child) => child.classList?.contains("mind-entry")
    );
    // 整理过的一段段不按 AI 排名走，挪动只会把小标题和卡片拆开。
    if (directEntries.length < 2 || container.querySelector(":scope > .lane-head")) continue;
    const byId = new Map(
      directEntries.map((entry) => [entry.dataset.entryId, entry])
    );
    const sorted = sortedLayoutNodes(
      directEntries
        .map((entry) => nodeById(entry.dataset.entryId))
        .filter(Boolean),
      resolvedRanks
    );
    for (const node of sorted) {
      const entry = byId.get(node.id);
      if (entry) container.append(entry);
    }
  }
  lastGraphVisualSignature = graphRebuildSignature();
  invalidateRelationGeometry();
  requestAnimationFrame(drawConnections);
  return true;
}

function installPriorityRowDrag(card, item, ordered) {
  const controls = "button, input, textarea, select, a, [role='button'], [contenteditable='true']";
  card.addEventListener("pointerdown", (event) => {
    if (
      event.button !== 0 ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      priorityOrderSaving ||
      event.target.closest(controls)
    ) return;
    priorityDragSession = {
      pointerId: event.pointerId,
      nodeId: item.id,
      card,
      orderedIds: ordered.map((entry) => entry.id),
      startX: event.clientX,
      startY: event.clientY,
      x: event.clientX,
      y: event.clientY,
      active: false
    };
    beginGraphInteraction("priority");
    event.preventDefault();
  });
}

function applyPriorityOrderResponse(response, release, notify = true) {
  const confirmedNodes = { ...state.graph.nodes };
  for (const [nodeId, user] of Object.entries(response.nodeUsers || {})) {
    if (confirmedNodes[nodeId]) {
      confirmedNodes[nodeId] = {
        ...confirmedNodes[nodeId],
        user: structuredClone(user)
      };
    }
  }
  state.graph = {
    ...state.graph,
    nodes: confirmedNodes,
    priority: response.priority
  };
  priorityOrderSaving = false;
  renderPriorityRail();
  if (response.structureSynced || !reorderRenderedGraphForPriority()) renderGraph();
  if (notify) {
    showToast(release ? "已交还给 AI 自动排序" : "顺序已固定，AI 会保留你的排列");
  }
}

// Pin the visible order without discarding tasks outside the current view.
// The visible rail follows the gesture immediately. A slow worker confirmation
// must not hold the list in "保存中" or emit a delayed-warning toast.
async function updatePriorityOrder(payload) {
  if (priorityOrderSaving || !state.graph?.priority) return;
  const saveToken = ++prioritySaveToken;
  const previous = state.graph;
  const ids = payload.orderedTaskIds || payload.releaseNodeIds;
  const release = Boolean(payload.releaseNodeIds);
  let optimisticBase = previous;
  if (payload.structureDrop) {
    try {
      optimisticBase = applyUserNodeDrop(
        structuredClone(previous),
        payload.structureDrop
      ).graph;
    } catch {
      payload = { ...payload, structureDrop: null };
    }
  }
  const nodes = { ...optimisticBase.nodes };
  const items = { ...optimisticBase.priority.items };
  ids.forEach((id, index) => {
    if (items[id]) items[id] = { ...items[id], userRank: release ? null : index };
    if (nodes[id]) {
      const user = { ...nodes[id].user };
      if (release) delete user.priorityRank;
      else user.priorityRank = index;
      nodes[id] = { ...nodes[id], user };
    }
  });
  const listed = new Set(ids);
  const priority = { ...optimisticBase.priority, items };
  if (!release) {
    priority.orderedTaskIds = [
      ...ids, ...(priority.orderedTaskIds || []).filter((id) => !listed.has(id))
    ];
  }
  priorityOrderSaving = true;
  ++stateLoadGeneration;
  state.graph = { ...optimisticBase, nodes, priority };
  // The rail should follow the pointer immediately, but rebuilding the whole
  // canvas here makes a simple list drop feel frozen on large graphs. The graph
  // is redrawn once after the backend confirms the final order.
  renderPriorityRail();
  let response;
  try {
    response = await request("SG_SET_PRIORITY_ORDER", payload);
  } catch (error) {
    if (error?.code === "SG_REQUEST_TIMEOUT" && error.pendingResponse) {
      priorityOrderSaving = false;
      renderPriorityRail();
      error.pendingResponse.then((lateResponse) => {
        if (prioritySaveToken !== saveToken) return;
        applyPriorityOrderResponse(lateResponse, release, false);
      }).catch(() => {
        if (prioritySaveToken !== saveToken) return;
        loadState().catch(() => {});
        showToast("顺序未保存，已恢复后台状态", true);
      });
      return;
    }
    // Restore only this operation's fields, preserving unrelated local edits.
    const restoredNodes = { ...state.graph.nodes };
    for (const id of ids) {
      if (!restoredNodes[id]) continue;
      const user = { ...restoredNodes[id].user };
      if (Object.hasOwn(previous.nodes[id]?.user || {}, "priorityRank")) {
        user.priorityRank = previous.nodes[id].user.priorityRank;
      } else delete user.priorityRank;
      restoredNodes[id] = { ...restoredNodes[id], user };
    }
    state.graph = { ...state.graph, nodes: restoredNodes, priority: previous.priority };
    priorityOrderSaving = false;
    render();
    showToast(`顺序未保存：${error.message}`, true);
    await loadState().catch(() => {});
    return;
  }
  if (prioritySaveToken !== saveToken) return;
  applyPriorityOrderResponse(response, release);
}

// Being excluded only removes a Task from the current list, so it must stay
// visible and reversible. Without this the user could never see or undo an AI
// exclusion.
function renderExcludedRail(items, openIds) {
  const priority = state.graph?.priority || {};
  const excluded = (priority.excludedTaskIds || [])
    .map((id) => items[id])
    .filter((item) => item && item.decision === "exclude");
  elements.excludedSection.hidden = excluded.length === 0;
  elements.excludedCount.textContent = String(excluded.length);
  elements.excludedList.replaceChildren();
  for (const item of excluded) {
    const card = createElement("article", "priority-item excluded");
    const copy = createElement("div");
    copy.append(
      createElement("h4", "", item.title),
      createElement("p", "priority-project", item.project)
    );
    const meta = createElement("div", "priority-meta");
    const userBadge = priorityBadge(item.userPriority);
    if (userBadge) meta.append(userBadge);
    if (!openIds.has(item.id)) {
      meta.append(createElement("span", "priority-badge", "不在当前对话"));
    }
    copy.append(meta, createElement("p", "priority-reason", item.reason));
    const restore = createElement("button", "priority-restore", "恢复");
    restore.type = "button";
    restore.title = "恢复此任务：AI 之后不会再次自动排除它";
    restore.addEventListener("click", () => {
      restoreExcludedTask(item.id).catch((error) => showToast(error.message, true));
    });
    card.append(copy, restore);
    elements.excludedList.append(card);
  }
}

async function restoreExcludedTask(nodeId) {
  const item = state.graph?.priority?.items?.[nodeId];
  if (item) {
    state.graph.priority.items = { ...state.graph.priority.items,
      [nodeId]: { ...item, decision: "keep", decisionOverride: "", userKept: true } };
  }
  state.graph.priority.excludedTaskIds = (state.graph.priority.excludedTaskIds || [])
    .filter((id) => id !== nodeId);
  if (!state.graph.priority.orderedTaskIds.includes(nodeId)) {
    state.graph.priority.orderedTaskIds = [...state.graph.priority.orderedTaskIds, nodeId];
  }
  if (state.graph.nodes[nodeId]) {
    state.graph.nodes = { ...state.graph.nodes, [nodeId]: {
      ...state.graph.nodes[nodeId], user: { ...state.graph.nodes[nodeId].user, keep: true },
    } };
  }
  renderPriorityRail();
  renderReviewRail();
  showToast("已恢复此任务；AI 之后不会再次自动排除它");
  try {
    await request("SG_RESTORE_EXCLUDED_TASK", { nodeId });
  } catch (error) {
    showToast(`恢复未保存：${error.message}`, true);
    await loadState().catch(() => {});
  }
}

// For work the user finished outside Session Graph: the backend accepts the task,
// withdraws its queued executions and clears its open questions in one step.
function manualCompleteButton(nodeId) {
  const button = createElement("button", "manual-complete", "我已自己完成");
  button.type = "button";
  button.title = "你已经在别处做完了：撤掉排队和待回答问题，任务进完成历史（可恢复）";
  button.addEventListener("click", async () => {
    button.disabled = true;
    // Hide the card at once; the backend write and queue cleanup take seconds.
    const card = button.closest("article");
    if (card) card.hidden = true;
    const count = elements.questionCount;
    if (card && count && /^\d+$/.test(count.textContent)) count.textContent = String(Math.max(0, Number(count.textContent) - 1));
    try {
      const result = await request("SG_COMPLETE_MANUALLY", { nodeId });
      // pending: done locally and questions cleared, remote withdrawal still retrying.
      showToast(result?.pending
        ? "已完成，队列清理待重试；可在完成历史恢复"
        : "已标记为你自己完成，排队和提问已撤掉；可在完成历史恢复");
      await loadState();
    } catch (error) {
      if (card) card.hidden = false;
      await loadState().catch(() => {});
      showToast(error.message, true);
      button.disabled = false;
    }
  });
  return button;
}

function appendQuestionAnswer(container, question) {
  const answer = document.createElement("textarea");
  answer.value = decisionDrafts.get(question.id) ?? question.answer ?? "";
  answer.oninput = () => decisionDrafts.set(question.id, answer.value);
  answer.placeholder = question.taskId ? "补充目标、对象或完成标准" : "你的排序偏好";
  answer.setAttribute("aria-label", question.question);
  answer.addEventListener("focus", () => beginGraphInteraction(`question:${question.id}`));
  answer.addEventListener("blur", () => endGraphInteraction(`question:${question.id}`));
  const submit = createElement("button", "question-submit", "提交回答");
  submit.type = "button";
  submit.addEventListener("click", async () => {
    submit.disabled = true;
    try {
      await request("SG_ANSWER_PRIORITY_QUESTION", { questionId: question.id, answer: answer.value });
      decisionDrafts.delete(question.id);
      await loadState();
      showToast(question.taskId ? "回答已保存到任务资料，尚未提交执行" : "回答已保存");
    } catch (error) {
      showToast(error.message, true);
    } finally {
      submit.disabled = false;
    }
  });
  container.append(answer, submit);
}

// 2026-11-20: only moves worth telling the user (rank jump >= 5, into/out of 高优先, removed,
// new in 高优先); each can carry the user's own judgment, which later reviews learn from.
// 2026-11-20 later: the user narrowed it to "moved AND landed in the top 5" only.
// 2026-11-20 晚：重整把卡移进/移出高优先级（sg-core kind:"move"）也显示，其它移动只计数。
const PRIORITY_KIND_LABEL = { "into-top5": "进入前 5", "into-high": "移进高优先", "out-of-high": "移出高优先" };
const TIER_LABEL = { extreme: "极高", high: "高", medium: "中", low: "低" };
const priorityFeedbackDrafts = new Map();
let priorityChangesSignature = "";
// Decided here from from/to, so older stored changes and other backend kinds follow the same rule.
function legacyChangeKind(change) {
  if (change.kind === "move") {
  const top = tier => tier === "high" || tier === "extreme";
  const into = top(change.toTier) || top(change.toParent?.tier);
  const was = top(change.fromTier) || top(change.fromParent?.tier);
    return into ? "into-high" : was ? "out-of-high" : null;
  }
  const to = Number(change.to);
  if (change.to === null || !(to >= 1 && to <= 5)) return null;
  return change.from === null || change.from === undefined || Number(change.from) > 5 ? "into-top5" : null;
}
// The review stores the title it saw; a session card may have been named since (ui-reads nameUntitled).
const UNNAMED_TITLES = new Set(["", "未命名节点", "未命名会话", "claude", "codex", "agy", "pi", "omp", "opencode", "gemini"]);
function priorityChangeTitle(change) {
  const node = state.graph?.nodes?.[change.taskId];
  const title = node ? effectiveTitle(node) : String(change.title || "").trim();
  return UNNAMED_TITLES.has(title.toLowerCase()) ? "还没起名的会话" : title;
}

function renderPriorityChanges(priority) {
  const list = elements.priorityChanges;
  const all = priority.changes || [];
  const shown = all.map(change => ({ change, kind: legacyChangeKind(change) })).filter(row => row.kind);
  const hidden = (Number(priority.suppressedChanges) || 0) + all.filter(change => !legacyChangeKind(change)
    && !(change.from === null && change.to === null)).length;
  const signature = JSON.stringify([priority.reviewCount, hidden, shown.map(({ change }) => [change.id, change.feedback || ""])]);
  // Rebuilding while the user types would wipe the box; only redraw when the list itself changed.
  if (signature === priorityChangesSignature && list.childElementCount) return;
  priorityChangesSignature = signature;
  list.replaceChildren();
  for (const { change, kind } of shown.slice(0, 12)) {
    const card = createElement("article", "priority-change");
    card.dataset.kind = kind;
    const head = createElement("div", "change-head");
    head.append(createElement("span", "change-kind", PRIORITY_KIND_LABEL[kind] || "变化"),
      createElement("strong", "", priorityChangeTitle(change)));
    const tiers = change.fromTier || change.toTier
      ? ` · ${TIER_LABEL[change.fromTier] || "—"}→${TIER_LABEL[change.toTier] || "—"}` : "";
    // Parent titles: prefer the card's current name (the move may have renamed it in the same round).
    const parentTitle = parent => {
      const node = parent?.id && state.graph?.nodes?.[parent.id];
      return (node ? effectiveTitle(node) : parent?.title) || "顶层";
    };
    const sameParent = change.fromParent?.id === change.toParent?.id;
    const where = change.kind === "move"
      ? (sameParent ? `在「${parentTitle(change.toParent)}」下${tiers}`
        : `${parentTitle(change.fromParent)} → ${parentTitle(change.toParent)}${tiers}`).replace("—→", "无→")
      : `${change.from === null ? "新增" : `第 ${change.from} 位`} → ${change.to === null ? "排除" : `第 ${change.to} 位`}${tiers}`;
    card.append(head,
      createElement("p", "change-position", where),
      createElement("p", "", change.reason || "模型未提供理由"));
    if (change.id && change.taskId) card.append(priorityFeedbackBox(change));
    list.append(card);
  }
  if (!list.childElementCount) {
    list.append(createElement("p", "rail-empty", priority.lastRunAt
      ? `本轮没有任务新进前 5，也没有进出高优先${hidden ? `（另有 ${hidden} 条小变化，不显示）` : ""}。`
      : "还没有排序评审记录。"));
  } else if (hidden) {
    list.append(createElement("p", "rail-empty change-hidden", `另有 ${hidden} 条小变化（没进前 5、没进出高优先），不显示。`));
  }
}
function priorityFeedbackBox(change) {
  const box = createElement("div", "change-feedback");
  const saved = change.feedback || "";
  const input = createElement("textarea");
  input.rows = 2;
  input.maxLength = 500;
  input.placeholder = change.kind === "move"
    ? "这次移动对吗？写一句判断或改进建议，以后重整会参考"
    : "你觉得这次调得对吗？写一句判断或改进建议，以后排序会参考";
  input.value = priorityFeedbackDrafts.get(change.id) ?? saved;
  const save = createElement("button", "", saved ? "更新" : "记下");
  save.type = "button";
  const status = createElement("small", "", saved ? "已记下，以后排序会参考" : "");
  const sync = () => { save.disabled = input.value.trim() === saved.trim(); };
  input.addEventListener("input", () => {
    if (input.value === saved) priorityFeedbackDrafts.delete(change.id); else priorityFeedbackDrafts.set(change.id, input.value);
    sync();
  });
  save.onclick = async () => {
    save.disabled = true;
    status.textContent = "正在保存…";
    try {
      await request("SG_PRIORITY_FEEDBACK", { changeId: change.id, taskId: change.taskId, text: input.value.trim() });
      priorityFeedbackDrafts.delete(change.id);
      status.textContent = input.value.trim() ? "已记下，以后排序会参考" : "已删除这条建议";
    } catch (error) {
      status.textContent = "";
      showToast(error.message, true);
      sync();
    }
  };
  sync();
  box.append(input, createElement("div", "change-feedback-actions"));
  box.lastChild.append(status, save);
  return box;
}

function renderReviewRail() {
  const priority = state.graph?.priority || {};
  elements.reviewModel.textContent = priority.lastModel || "未运行";
  elements.reviewSummary.textContent = priority.lastRunAt
    ? `最近评审 ${formatCapturedAt(priority.lastRunAt)} · 第 ${priority.reviewCount || 0} 次`
    : "每次评审的移动和理由会显示在这里。";
  renderPriorityChanges(priority);

  const questions = decisionQueue(state.graph, state.inbox, state.taskquay);
  elements.questionCount.textContent = String(questions.length);
  const toggleCount = document.querySelector("#review-toggle-count");
  toggleCount.textContent = String(questions.length);
  toggleCount.hidden = !questions.length;
  elements.priorityQuestionList.replaceChildren();
  for (const question of questions) {
    const card = createElement("article", "priority-question");
    card.dataset.decisionId = question.id;
    card.dataset.decisionKind = question.kind;
    card.append(createElement("strong", "", question.title || "需要确认"));
    card.append(createElement("p", "", question.question));
    if (question.nodeId && nodeById(question.nodeId)) card.append(manualCompleteButton(question.nodeId));
    if (question.recommendation) {
      card.append(createElement("small", "", `推荐：${question.recommendation}`));
    }
    if (question.kind === "excluded") {
      card.append(createElement("small", "", `理由：${question.reason}`));
      const restore = createElement("button", "", "恢复，要做");
      restore.type = "button";
      restore.title = "放回任务面板和优先级排序；AI 之后不会再自动排除它";
      restore.onclick = () => restoreExcludedTask(question.nodeId).catch(error => showToast(error.message, true));
      card.append(restore); elements.priorityQuestionList.append(card); continue;
    }
    appendQuestionAnswer(card, question);
    elements.priorityQuestionList.append(card);
  }
  if (!questions.length) {
    elements.priorityQuestionList.append(createElement("p", "rail-empty", "暂无 AI 排除的任务。"));
  }
}

function renderInboxRail() {
  const items = state.inbox?.items || [];
  const index = inboxTaskIndex(state.graph);
  const groups = partitionInboxItems(state.graph, items, index);
  elements.priorityCount.textContent = String(groups.active.length);
  elements.priorityStatus.textContent = `待处理 ${groups.active.length} 条 · 已完成 ${groups.history.length} 条`;
  const phoneCount = items.filter(item => item.source === "minimalist").length;
  document.querySelector("#inbox-summary").textContent = `当前 ${groups.active.length} 条 · 完成历史 ${groups.history.length} 条 · 极简待办 ${phoneCount} 条`;
  elements.inboxList.replaceChildren();
  elements.inboxHistoryList.replaceChildren();
  const otherList = document.querySelector("#inbox-other-list");
  otherList.replaceChildren();
  document.querySelector("#inbox-other-count").textContent = String(groups.other.length);
  elements.inboxHistoryCount.textContent = String(groups.history.length);
  for (const item of [...items].sort((a,b) => Number(b.capturedAt || 0) - Number(a.capturedAt || 0))) {
    const itemState = inboxItemState(state.graph, item, index);
    const history = itemState === "completed";
    const card = createElement("article", "inbox-item");
    card.dataset.inboxId = item.id;
    if (item.capturePending) {
      card.dataset.captureState = item.captureState;
      const status = createElement("p", "inbox-item-association",
        item.captureError ? `待导入 · ${item.captureError}` : "已本地收下 · 待导入任务");
      const retry = createElement("button", "inbox-item-action", "重试导入");
      retry.type = "button";
      retry.onclick = () => {
        retry.disabled = true;
        request("SG_RESUME_CAPTURES").catch(error => showToast(error.message, true)).finally(() => { retry.disabled = false; });
      };
      card.append(createElement("time", "", formatCapturedAt(item.capturedAt)),
        createElement("p", "", item.text), status, retry);
      elements.inboxList.append(card);
      continue;
    }
    const actions = createElement("div", "inbox-item-actions");
    const edit = createElement("button", "inbox-item-action", "编辑");
    edit.type = "button";
    edit.addEventListener("click", () => {
      editInboxItem(item).catch((error) => showToast(error.message, true));
    });
    const remove = createElement("button", "inbox-item-action danger-quiet", "删除");
    remove.type = "button";
    remove.addEventListener("click", () => {
      deleteInboxItem(item).catch((error) => showToast(error.message, true));
    });
    actions.append(edit, remove);
    const linked = inboxTaskNodes(state.graph, item.id, index);
    const target = linked[0] || index.get(item.id)?.sources.find(node => !isNodeHidden(node));
    const reveal = createElement("button", "inbox-item-action", "查看任务与分支");
    reveal.type = "button";
    reveal.disabled = !target;
    reveal.addEventListener("click", () => {
      revealCurrentNode(target, { history }).catch(error => showToast(error.message, true));
    });
    actions.append(reveal);
    const statusLabels = { active: "当前任务", waiting: "等待中", completed: "已完成／已验收", excluded: "AI 已排除", hidden: "已隐藏" };
    const association = createElement("p", "inbox-item-association",
      linked.length ? linked.map(node => {
        const status = inboxNodeState(state.graph, node);
        const label = status === "active" && !state.graph.priority?.items?.[node.id] ? "待评估" : statusLabels[status];
        return `${label} · ${effectiveTitle(node)}`;
      }).join("；") : history ? "已完成／已验收 · 原文保留" : "原文已保存 · 尚无可用任务");
    const closed = ["completed", "excluded", "hidden"].includes(itemState);

    const meta = createElement("div", "inbox-item-meta");
    const time = createElement("time", "", formatCapturedAt(item.capturedAt));
    meta.append(time);
    if (item.source === "minimalist") meta.append(createElement("span", "priority-badge", "极简待办"));
    const badge = priorityBadge(item.priority, { prefix: "" });
    if (badge) meta.append(badge);
    // The picker reflects the stored value; changing it here also updates the
    // Task the entry already produced, without waiting for a new review.
    const picker = createPriorityPicker({
      value: item.priority,
      label: `收件箱 优先级：${item.text.slice(0, 20)}`,
      onChange: (value) => {
        setInboxPriority(item, value).catch((error) => showToast(error.message, true));
      }
    });
    picker.element.classList.add("compact");

    card.append(meta, createElement("p", "", item.text), association);
    card.append(picker.element, actions);
    if (item.captureBackup && !["done", "unconfigured"].includes(item.captureBackup.state)) {
      card.append(createElement("p", "inbox-item-association", `Markdown 备份：${item.captureBackup.error}`));
      const retryBackup = createElement("button", "inbox-item-action", "重试备份");
      retryBackup.type = "button";
      retryBackup.onclick = () => request("SG_RESUME_CAPTURES").catch(error => showToast(error.message, true));
      card.append(retryBackup);
    }
    (history ? elements.inboxHistoryList : groups.other.includes(item) ? otherList : elements.inboxList).append(card);
  }
  if (!groups.active.length) {
    elements.inboxList.append(createElement("p", "rail-empty", "当前没有未完成的 收件箱 任务。"));
  }
  if (!groups.history.length) {
    elements.inboxHistoryList.append(createElement("p", "rail-empty", "还没有完成历史。"));
  }
}

async function setInboxPriority(item, priority) {
  const before = normalizeUserPriority(item.priority);
  item.priority = normalizeUserPriority(priority);
  try {
    await request("SG_SET_INBOX_PRIORITY", { id: item.id, priority: item.priority });
    renderInboxRail();
    showToast(
      item.priority
        ? `已设为手动${item.priority === "high" ? "高" : item.priority === "medium" ? "中" : "低"}优先级`
        : "已改为不指定优先级"
    );
  } catch (error) {
    item.priority = before;
    renderInboxRail();
    showToast(`优先级未保存：${error.message}`, true);
  }
}

async function editInboxItem(item) {
  const text = prompt("编辑 收件箱", item.text);
  if (text === null || text === item.text) return;
  if (!text.length) {
    showToast("收件箱 内容不能为空", true);
    return;
  }
  const result = await request("SG_ADD_INBOX", {
    id: item.id,
    text,
    capturedAt: item.capturedAt,
    backupFileName: item.backupFileName,
    source: item.source
  });
  state.inbox.items = (state.inbox?.items || []).map((current) =>
    current.id === item.id ? result.item : current
  );
  renderInboxRail();
  showToast("收件箱 已更新");
}

async function deleteInboxItem(item) {
  if (!confirm("删除这条 收件箱？")) return;
  await request("SG_DELETE_INBOX", { id: item.id });
  state.inbox.items = (state.inbox?.items || []).filter(
    (current) => current.id !== item.id
  );
  renderInboxRail();
  showToast("收件箱 已删除");
}

function setActiveRail(name) {
  state.activeRail = "inbox";
  elements.inboxPanel.hidden = false;
  if (name === "inbox") elements.quickInboxText.focus({ preventScroll: true });
}

let workPanelSignatures = {};
function renderWorkPanels() {
  if (!state.graph) return;
  if (deferGraphWork("graph:render", render)) return;
  const tree = graphTreeIdentity(state.graph);
  const priority = state.graph.priority || {};
  const prioritySignature = tree + JSON.stringify([
    priority.status, priority.lastRunAt, priority.lastError,
  ]);
  const reviewSignature = JSON.stringify([
    priority.lastModel, priority.lastRunAt, priority.reviewCount,
    priority.changes, priority.questions, tree, state.inbox, state.taskquay, [...aiExcludedTaskIds(state.graph)],
  ]);
  if (workPanelSignatures.review !== reviewSignature) renderReviewRail();
  workPanelSignatures = { priority: prioritySignature, review: reviewSignature };
}

async function revealCurrentNode(node, { history = false } = {}) {
  if (!node) return;
  state.viewFilter = history ? "all" : "open";
  // Turning on 显示已验收 here used to stick and flood the tree with every
  // completed Inbox task. Open just this one branch instead.
  state.peekNodeId = history ? node.id : null;
  elements.viewFilter.value = state.viewFilter;
  expandAncestors(node.id);
  renderGraph();
  selectNode(node.id);
  requestAnimationFrame(() => centerOnNode(node.id));
}

document.querySelector("#inbox-show-current").addEventListener("click", async () => {
  await loadState(true);
  setActiveRail("priority");
  state.viewFilter = "open";
  state.showAccepted = false;
  state.peekNodeId = null;
  elements.viewFilter.value = "open";
  renderGraph();
  requestAnimationFrame(fitGraph);
});

// Optimistic: the flag, the band and the top-of-canvas shelf flip at once and
// the toast reports success immediately, so the click never sits in a saving
// limbo. The write continues in the background; only a rejected write rolls the
// local flag back and says so.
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
  pendingWaiting.set(nodeId, {
    waiting,
    waitingAt: waiting ? Date.now() : null,
    token
  });
  if (!waiting && state.waitingExpanded.delete(nodeId)) persistCollapseState();
  state.graph = patchUserNode(state.graph, nodeId, { waiting });
  // Let the worker persist while this document updates the local layout.
  const saving = request("SG_PATCH_NODE", { nodeId, patch: { waiting } });
  renderGraph();
  showToast(waiting ? "已标记等待反馈" : "已取消等待");
  let deferWaitingSettlement = false;
  try {
    await saving;
  } catch (error) {
    if (error?.code === "SG_REQUEST_TIMEOUT" && error.pendingResponse) {
      // The local state is already correct. Release the click lock now; a
      // delayed worker result settles this operation later without showing the
      // delayed-confirmation warning or blocking another click for 45 seconds.
      state.waitingBusy.delete(nodeId);
      deferWaitingSettlement = true;
      error.pendingResponse.then(() => {
        if (waitingRequestTokens.get(nodeId) !== token) return;
        pendingWaiting.delete(nodeId);
        waitingRequestTokens.delete(nodeId);
        loadState().catch(() => {});
      }).catch(() => {
        if (waitingRequestTokens.get(nodeId) !== token) return;
        pendingWaiting.delete(nodeId);
        waitingRequestTokens.delete(nodeId);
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
        renderGraph();
        showToast("等待标记未保存，已回退", true);
      });
      return;
    }
    if (waitingRequestTokens.get(nodeId) !== token) return;
    pendingWaiting.delete(nodeId);
    waitingRequestTokens.delete(nodeId);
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
    renderGraph();
    showToast(`等待标记未保存，已回退：${error.message}`, true);
    return;
  } finally {
    if (!deferWaitingSettlement && waitingRequestTokens.get(nodeId) === token) {
      pendingWaiting.delete(nodeId);
      waitingRequestTokens.delete(nodeId);
    }
    state.waitingBusy.delete(nodeId);
  }
}

function waitingInOpenConversation(node) {
  return openIds().has(node.id);
}

// Expand every collapsed ancestor so the target node is actually rendered.
// A folded waiting branch hides its whole subtree, so its own record opens too.
function expandAncestors(nodeId) {
  let changed = false;
  let current = state.graph.nodes[nodeId];
  const seen = new Set();
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    // An open neighbour would tuck this card away behind the pill.
    const row = state.layoutParents.get(current.id);
    for (const id of row ? [...state.expandedContainers, ...state.waitingExpanded] : []) {
      if (id === current.id || state.layoutParents.get(id) !== row) continue;
      state.expandedContainers.delete(id);
      state.waitingExpanded.delete(id);
      changed = true;
    }
    const parentId = effectiveParentId(current);
    if (!parentId) break;
    if (state.collapsed.delete(parentId)) changed = true;
    if (state.autoCollapsed.delete(parentId)) changed = true;
    if (!state.expandedContainers.has(parentId)) {
      state.expandedContainers.add(parentId);
      changed = true;
    }
    if (state.waitingRootIds.has(parentId) &&
        !state.waitingExpanded.has(parentId)) {
      state.waitingExpanded.add(parentId);
      changed = true;
    }
    current = state.graph.nodes[parentId];
  }
  return changed;
}

// Center a node on the transformed canvas using the camera, which is the only
// pan mechanism that works inside `.camera` (scrollIntoView does not).
function centerOnNode(nodeId) {
  const element = document.querySelector(
    `.mind-node[data-node-id="${CSS.escape(nodeId)}"]`
  );
  if (!element) return false;
  const rect = element.getBoundingClientRect();
  const viewport = elements.viewport.getBoundingClientRect();
  state.panX += viewport.left + viewport.width / 2 - (rect.left + rect.width / 2);
  state.panY += viewport.top + viewport.height / 2 - (rect.top + rect.height / 2);
  applyCamera();
  return true;
}

// 2026-12-11: graph-find.js asks the tree to center a search hit.
window.addEventListener("sg-find-center", event => { centerOnNode(event.detail?.nodeId); });
// 当前筛选下整棵树的节点（含折叠起来没画出来的），给 graph-find.js 搜。
window.sgFindScope = () => applyStatusFilter(visibleNodesForFilter(graphNodes()))
  .map(node => ({ id: node.id, type: effectiveType(node), title: effectiveTitle(node) || "", status: effectiveStatus(node) || "" }));

// 搜索结果点一下：展开祖先、选中并居中。当前筛选下画不出来（不在「进行中」范围或已验收）就退到「全部」只开这一枝。
window.addEventListener("sg-find-reveal", event => {
  const detail = event.detail || {};
  const node = state.graph?.nodes?.[detail.nodeId];
  if (!node) { detail.result = "missing"; return; }
  if (isNodeHidden(node)) { detail.result = "hidden"; return; }
  detail.result = "ok";
  if (detail.keepFilter) {
    // 当前树里的命中：不动筛选，只展开它的上级、选中并居中。
    expandAncestors(node.id);
    renderGraph();
    selectNode(node.id);
    requestAnimationFrame(() => centerOnNode(node.id));
    return;
  }
  const shown = () => document.querySelector(`.mind-node[data-node-id="${CSS.escape(node.id)}"]`);
  revealCurrentNode(node, { history: Boolean(detail.completed) }).then(() => {
    requestAnimationFrame(() => {
      if (!shown()) revealCurrentNode(node, { history: true }).catch(error => showToast(error.message, true));
    });
  }).catch(error => showToast(error.message, true));
});

async function revealWaitingNode(node) {
  const expanded = expandAncestors(node.id);
  await persistWaitingNav();
  const rendered = document.querySelector(
    `.mind-node[data-node-id="${CSS.escape(node.id)}"]`
  );
  if (!rendered || expanded) {
    // Widen the filter only for a card the current one leaves out; "all" brings every finished card back.
    if (!state.layoutParents.has(node.id)) {
      state.viewFilter = "all";
      elements.viewFilter.value = state.viewFilter;
      try {
        localStorage.setItem("ctg:view-filter", state.viewFilter);
      } catch {}
    }
    renderGraph();
  }
  selectNode(node.id);
  requestAnimationFrame(() => {
    if (centerOnNode(node.id)) return;
    state.didInitialFit = false;
    fitGraph();
  });
}

function waitingScopeLabel(node) {
  if (waitingInOpenConversation(node)) return "当前对话";
  const conversationId = effectiveMessageRefs(node)[0]?.conversationId;
  if (!conversationId || conversationId === "ctg-inbox") return "手动任务";
  return state.conversations?.[conversationId]?.title || "其他对话";
}

function persistWaitingNav() {
  return chrome.storage.local
    .set({
      [COLLAPSED_KEY]: [...state.collapsed],
      [AUTOCOLLAPSED_KEY]: [...state.autoCollapsed]
    })
    .catch(() => {});
}

async function saveQuickInbox() {
  const text = elements.quickInboxText.value;
  if (!text.trim()) {
    showToast("请输入要保存的 收件箱 内容", true);
    elements.quickInboxText.focus();
    return;
  }
  elements.saveQuickInbox.disabled = true;
  const id = state.pendingInboxId || newQuickInboxId();
  state.pendingInboxId = id;
  if (pendingInboxSaves.has(id)) {
    elements.saveQuickInbox.disabled = false;
    showToast("这条 收件箱 仍在保存，已显示在队尾");
    return;
  }
  const item = { id, text, priority: quickInboxPriority.value(),
    executionRoute: "assist",
    capturedAt: Date.now(), source: "full-graph", backupFileName: "" };
  const previousItem = state.inbox.items.find(entry => entry.id === id);
  const nodeId = `inbox_task_${id}`, hadNode = Boolean(state.graph.nodes[nodeId]);
  pendingInboxSaves.set(id, { item, previousItem, hadNode });
  ++stateLoadGeneration;
  state.inbox = overlayPendingInbox(state.inbox);
  state.graph = projectInboxTasks(state.graph, state.inbox);
  renderWorkPanels(); renderGraph();
  setQuickInboxDraftStatus("正在保存；任务已显示在队尾，等待 AI 整理");
  const confirmSave = async result => {
    pendingInboxSaves.delete(id);
    state.inbox = { ...state.inbox, items: [result.item, ...state.inbox.items.filter(entry => entry.id !== id)] };
    if (result.nodes?.length) state.graph = { ...state.graph, nodes: {
      ...state.graph.nodes, ...Object.fromEntries(result.nodes.map(node => [node.id, node])),
    } };
    state.graph = projectInboxTasks(state.graph, state.inbox);
    renderWorkPanels(); renderGraph();
    if (elements.quickInboxText.value === text) {
      clearTimeout(quickInboxDraftTimer);
      quickInboxDraftTimer = null;
      await quickInboxWrite.catch(() => {});
      await chrome.storage.local.remove(QUICK_INBOX_DRAFT_KEY).catch(error => {
        showToast(`收件箱 已保存；草稿清理失败：${error.message}`, true);
      });
      elements.quickInboxText.value = "";
      state.pendingInboxId = "";
      quickInboxPriority.set("");
      elements.saveQuickInbox.textContent = "保存到 收件箱";
    } else if (state.pendingInboxId === id) {
      state.pendingInboxId = "";
      quickInboxWrite = quickInboxWrite.catch(() => {}).then(() => writeQuickInboxDraft(elements.quickInboxText.value));
    }
    setQuickInboxDraftStatus("收件箱 已保存，未评审任务先排在队尾");
  };
  const rejectSave = error => {
    pendingInboxSaves.delete(id);
    state.inbox = { ...state.inbox, items: state.inbox.items.filter(entry => entry.id !== id) };
    if (previousItem) state.inbox.items.unshift(previousItem);
    if (!hadNode && state.graph.nodes[nodeId]?.source?.inboxId === id) {
      const nodes = { ...state.graph.nodes }; delete nodes[nodeId];
      state.graph = { ...state.graph, nodes };
    }
    renderWorkPanels(); renderGraph();
    setQuickInboxDraftStatus("保存失败；原文保留在输入框");
    showToast(`${error.message}；原文仍在输入框`, true);
  };
  let backupFileName = "";
  let backupError = null;
  try {
    clearTimeout(quickInboxDraftTimer);
    quickInboxDraftTimer = null;
    await quickInboxWrite;
    const result = await request("SG_ADD_INBOX", {
      id,
      text,
      priority: item.priority,
      executionRoute: item.executionRoute,
      capturedAt: item.capturedAt,
      backupFileName: "",
      source: "full-graph"
    });
    await confirmSave(result);

    if (supportsDirectoryBackup()) {
      try {
        if (!state.backupDirectory) {
          state.backupDirectory = await getBackupDirectory();
        }
        if (state.backupDirectory && !isDownloadBackup(state.backupDirectory)) {
          backupFileName = await writeMarkdownBackup(
            state.backupDirectory,
            id,
            text
          );
          await request("SG_ADD_INBOX", {
            id,
            text,
            capturedAt: Date.now(),
            backupFileName,
            source: "full-graph"
          });
        }
      } catch (error) {
        backupError = error;
      }
    }

    if (backupError) {
      showToast(`收件箱 已保存；Markdown 备份失败：${backupError.message}`, true);
    } else {
      showToast(backupFileName ? `收件箱 已保存 · ${backupFileName}` : "收件箱 已保存");
    }
  } catch (error) {
    if (error.pendingResponse) {
      setQuickInboxDraftStatus("后台仍在保存；任务已显示，原文已保留");
      error.pendingResponse.then(confirmSave).catch(rejectSave);
    } else rejectSave(error);
  } finally {
    elements.saveQuickInbox.disabled = false;
  }
}
function renderPreferenceDiff() {
  const pending = state.graph?.priority?.pendingPreferenceDiff;
  elements.priorityDiffSection.hidden = !pending;
  if (!pending) {
    elements.priorityDiff.replaceChildren();
    return;
  }
  elements.priorityDiffSummary.textContent = pending.summary || "AI 建议更新优先级偏好";
  elements.priorityDiffReason.textContent = pending.reason || "";
  elements.priorityDiff.replaceChildren();
  const before = String(pending.before || "").split("\n");
  // Match the non-destructive append performed by the worker.
  const after = (String(pending.before || "") + "\n\n补充建议：\n" + String(pending.after || "").trim()).split("\n");
  elements.applyPriorityDiff.textContent = "保留原文并追加建议";
  const length = Math.max(before.length, after.length);
  for (let index = 0; index < length; index += 1) {
    if (before[index] === after[index]) {
      const line = createElement("div", "diff-line", `  ${before[index] || ""}`);
      elements.priorityDiff.append(line);
      continue;
    }
    if (before[index] !== undefined) {
      elements.priorityDiff.append(
        createElement("div", "diff-line remove", `- ${before[index]}`)
      );
    }
    if (after[index] !== undefined) {
      elements.priorityDiff.append(
        createElement("div", "diff-line add", `+ ${after[index]}`)
      );
    }
  }
}

function renderBackupDirectoryStatus() {
  if (!supportsDirectoryBackup()) {
    elements.chooseBackupDirectory.disabled = true;
    elements.chooseBackupDirectory.textContent = "Markdown 备份不可用";
    elements.backupDirectoryStatus.textContent = "收件箱 自动保存到扩展本地存储";
    return;
  }
  elements.chooseBackupDirectory.disabled = false;
  elements.chooseBackupDirectory.textContent = "选择 Markdown 备份目录";
  elements.backupDirectoryStatus.textContent =
    state.backupDirectory && !isDownloadBackup(state.backupDirectory)
      ? `已选择：${state.backupDirectory.name}`
      : "尚未选择";
}

function renderPrioritySettings() {
  const backupPath = document.querySelector("#priority-backup-path");
  backupPath.textContent = state.priorityPreferencesFile?.path || "notes\\session-priority（连接后台后同步）";
  backupPath.disabled = !state.priorityPreferencesFile;
  if (!state.priorityPreferencesDirty && document.activeElement !== elements.priorityPreferences) {
    elements.priorityPreferences.value = state.priorityPreferences;
  }
  const count = state.graph?.priority?.reviewCount || 0;
  elements.priorityReviewCount.textContent = count ? `已评审 ${count} 次` : "未评审";
  const reorganization = state.graph?.reorganization || {};
  const replyCount = Number(reorganization.replyCount || 0);
  const nextThreshold = (Math.floor(replyCount / REORGANIZATION_REPLY_INTERVAL) + 1) *
    REORGANIZATION_REPLY_INTERVAL;
  elements.reorganizationCounter.textContent =
    reorganization.pendingThreshold
      ? `已达到 ${reorganization.pendingThreshold}，等待重整`
      : `${replyCount} / ${nextThreshold}`;
  renderPreferenceDiff();
  renderBackupDirectoryStatus();
}

function renderReorganizationForm() {
  const settings = state.modelSettings?.reorganization;
  if (!settings) return;
  const provider = settings.provider;
  elements.reorganizationProvider.value = provider;
  elements.reorganizationEndpointSettings.hidden = provider === "browser";
  elements.reorganizationStatus.textContent =
    provider === "browser"
      ? "使用 Chrome Prompt API。"
      : "周期重整使用独立模型配置；每 15 个全局已完成 Assistant 回复触发。";
  if (provider === "browser") return;
  const config = settings[provider];
  elements.reorganizationBaseUrl.value = config.baseUrl;
  elements.reorganizationModel.value = config.model;
  elements.reorganizationApiKeys.value = config.apiKeys.join("\n");
  elements.reorganizationReasoning.value = config.reasoningMode;
  elements.reorganizationTemperature.value = config.temperature;
  elements.reorganizationMaxConcurrency.value = String(config.maxConcurrency);
  elements.reorganizationStrictSchema.checked = config.strictSchema;
}

function saveVisibleReorganizationDraft() {
  const provider = state.modelSettings?.reorganization?.provider;
  if (!provider || !["api", "local"].includes(provider)) return;
  const keys = elements.reorganizationApiKeys.value
    .split(/\r?\n/)
    .map((value) => value.trim())
    .filter(Boolean);
  state.modelSettings.reorganization[provider] = {
    ...state.modelSettings.reorganization[provider],
    baseUrl: elements.reorganizationBaseUrl.value.trim(),
    model: elements.reorganizationModel.value.trim(),
    apiKeys: keys,
    reasoningMode: elements.reorganizationReasoning.value,
    temperature: elements.reorganizationTemperature.value.trim(),
    strictSchema: elements.reorganizationStrictSchema.checked,
    maxConcurrency: Number(elements.reorganizationMaxConcurrency.value)
  };
}

function saveVisibleEndpointDraft() {
  const provider = state.modelSettings?.provider;
  if (!["api", "local"].includes(provider)) return;
  state.modelSettings[provider] = {
    baseUrl: elements.modelBaseUrl.value.trim(),
    model: elements.modelName.value.trim(),
    apiKeys: elements.modelApiKeys.value
      .split(/\r?\n/)
      .map((value) => value.trim())
      .filter(Boolean),
    reasoningMode: elements.modelReasoning.value,
    temperature: elements.modelTemperature.value.trim(),
    strictSchema: elements.modelStrictSchema.checked,
    maxConcurrency: Number(elements.modelMaxConcurrency.value)
  };
}

function detectedPreset(config) {
  if (
    config.model === "gemini-3.6-flash" &&
    config.reasoningMode === "low" &&
    config.strictSchema &&
    config.maxConcurrency === 2
  ) {
    return "gemini-3.6-flash";
  }
  if (
    config.model === "deepseek-v4-flash" &&
    config.reasoningMode === "disabled" &&
    config.temperature === "0.1" &&
    config.strictSchema &&
    config.maxConcurrency === 1 &&
    config.baseUrl === "https://token.sensenova.cn/v1"
  ) {
    return "sensenova-dsv4f";
  }
  if (
    config.model === "gemini-3.7-flash-high" &&
    config.reasoningMode === "high" &&
    config.strictSchema &&
    config.baseUrl === "http://127.0.0.1:49153/v1"
  ) {
    return "gemini-3.7-flash-high";
  }
  if (
    config.model === "gemini-3.1-pro-preview" &&
    config.reasoningMode === "low" &&
    config.strictSchema
  ) {
    return "gemini-3.1-pro-preview";
  }
  return "";
}

function renderModelForm() {
  const settings = state.modelSettings;
  const provider = settings.provider;
  elements.modelProvider.value = provider;
  elements.endpointSettings.hidden = provider === "browser";
  elements.testModel.textContent =
    provider === "browser" ? "检查 / 启用" : "测试连接";
  elements.modelConfigStatus.textContent =
    provider === "browser"
      ? "使用 Chrome Prompt API；不可用时请选择 API 或本地模型。"
      : "支持 OpenAI 兼容的 /v1/chat/completions 接口。";

  // The fast pass ignores these stored fields (FAST_PASS_VERTEX_ONLY), so
  // showing them read like the lane in use. Hide them and name the real lane.
  const fixedLane = FAST_PASS_VERTEX_ONLY && provider === "api";
  elements.endpointSettings.hidden = provider === "browser" || fixedLane;
  elements.testModel.hidden = fixedLane;
  if (fixedLane) {
    elements.modelConfigStatus.textContent =
      `快速整理固定走 Vertex 赠金：本机 8767 中转 · ${FAST_PASS_LANE.model}（思考 ${FAST_PASS_LANE.reasoningMode}）。` +
      "旧的 8080 设置已不再使用，所以不显示。";
  }
  if (provider !== "browser") {
    const config = settings[provider];
    elements.modelPreset.value = detectedPreset(config);
    elements.modelBaseUrl.value = config.baseUrl;
    elements.modelName.value = config.model;
    elements.modelApiKeys.value = config.apiKeys.join("\n");
    elements.modelReasoning.value = config.reasoningMode;
    elements.modelTemperature.value = config.temperature;
    elements.modelMaxConcurrency.value = String(config.maxConcurrency);
    elements.modelStrictSchema.checked = config.strictSchema;
    elements.modelBaseUrl.placeholder =
      provider === "local"
        ? "http://127.0.0.1:11434/v1"
        : "https://api.openai.com/v1";
    elements.modelName.placeholder =
      provider === "local" ? "例如 qwen2.5:7b" : "例如 gpt-4.1-mini";
  }
}

function applyModelPreset() {
  const preset = elements.modelPreset.value;
  if (preset === "gemini-3.6-flash") {
    elements.modelBaseUrl.value =
      "https://generativelanguage.googleapis.com/v1beta/openai";
    elements.modelName.value = "gemini-3.6-flash";
    elements.modelReasoning.value = "low";
    elements.modelTemperature.value = "";
    elements.modelStrictSchema.checked = true;
    elements.modelMaxConcurrency.value = "2";
  }
  if (preset === "sensenova-dsv4f") {
    elements.modelBaseUrl.value = "https://token.sensenova.cn/v1";
    elements.modelName.value = "deepseek-v4-flash";
    elements.modelReasoning.value = "disabled";
    elements.modelTemperature.value = "0.1";
    elements.modelStrictSchema.checked = true;
    elements.modelMaxConcurrency.value = "1";
  }
  if (preset === "gemini-3.7-flash-high") {
    elements.modelBaseUrl.value = "http://127.0.0.1:49153/v1";
    elements.modelName.value = "gemini-3.7-flash-high";
    elements.modelReasoning.value = "high";
    elements.modelTemperature.value = "";
    elements.modelStrictSchema.checked = true;
    elements.modelMaxConcurrency.value = "2";
  }
  if (preset === "gemini-3.1-pro-preview") {
    elements.modelBaseUrl.value =
      "https://generativelanguage.googleapis.com/v1beta/openai";
    elements.modelName.value = "gemini-3.1-pro-preview";
    elements.modelReasoning.value = "low";
    elements.modelTemperature.value = "";
    elements.modelStrictSchema.checked = true;
    elements.modelMaxConcurrency.value = "1";
  }
}

async function openSettings() {
  state.modelSettings = await semanticAdapter.getSettings();
  try {
    state.backupDirectory = await getBackupDirectory();
  } catch {
    state.backupDirectory = null;
  }
  renderModelForm();
  renderReorganizationForm();
  renderPrioritySettings();
  renderMetrics();
  void renderDailyUsage(document.querySelector("#daily-usage"));
  void renderRoleModels(document.querySelector("#role-models"));
  elements.settingsDrawer.hidden = false;
  elements.closeSettings.focus();
}

function closeSettings() {
  elements.settingsButton.focus();
  elements.settingsDrawer.hidden = true;
}

function modelSettingsFromForm() {
  saveVisibleEndpointDraft();
  saveVisibleReorganizationDraft();
  return state.modelSettings;
}

async function requestModelPermission(settings) {
  const origin = semanticAdapter.permissionOrigin(settings);
  if (!origin) return;
  const granted = await chrome.permissions.request({ origins: [origin] });
  if (!granted) {
    throw new Error("未授予该模型地址的访问权限");
  }
}

async function testModelConnection() {
  elements.testModel.disabled = true;
  try {
    const settings = modelSettingsFromForm();
    await requestModelPermission(settings);
    if (settings.provider === "browser") {
      const current = await semanticAdapter.testConnection(settings);
      if (current.state === "downloadable") {
        await semanticAdapter.prepare({
          onProgress(progress) {
            elements.testModel.textContent = `下载 ${Math.round(progress * 100)}%`;
          }
        });
      }
    }
    const result = await semanticAdapter.testConnection(settings);
    if (!["available", "configured"].includes(result.state)) {
      throw new Error(result.label || "模型不可用");
    }
    elements.modelConfigStatus.textContent = result.label;
    showToast(result.label);
  } catch (error) {
    elements.modelConfigStatus.textContent = error.message;
    showToast(error.message, true);
  } finally {
    elements.testModel.disabled = false;
    elements.testModel.textContent =
      state.modelSettings.provider === "browser"
        ? "检查 / 启用"
        : "测试连接";
  }
}

async function saveModelSettings(event) {
  event.preventDefault();
  elements.modelForm
    .querySelectorAll("button")
    .forEach((button) => (button.disabled = true));
  try {
    const settings = modelSettingsFromForm();
    await requestModelPermission(settings);
    await requestModelPermission(settings.reorganization);
    state.modelSettings = await semanticAdapter.saveSettings(settings);
    await request("SG_RUN_PENDING_SEMANTIC");
    renderModelForm();
    renderReorganizationForm();
    showToast("模型设置已保存，待解析增量已提交");
  } catch (error) {
    showToast(error.message, true);
  } finally {
    elements.modelForm
      .querySelectorAll("button")
      .forEach((button) => (button.disabled = false));
  }
}
async function saveReorganizationSettings(event) {
  event.preventDefault();
  elements.reorganizationForm
    .querySelectorAll("button")
    .forEach((button) => (button.disabled = true));
  try {
    saveVisibleEndpointDraft();
    saveVisibleReorganizationDraft();
    await requestModelPermission(state.modelSettings.reorganization);
    state.modelSettings = await semanticAdapter.saveSettings(state.modelSettings);
    renderReorganizationForm();
    showToast("周期重整模型设置已保存");
  } catch (error) {
    showToast(error.message, true);
  } finally {
    elements.reorganizationForm
      .querySelectorAll("button")
      .forEach((button) => (button.disabled = false));
  }
}

async function testReorganizationConnection() {
  elements.reorganizationStatus.textContent = "正在测试周期重整模型…";
  elements.runReorganization.disabled = true;
  try {
    saveVisibleReorganizationDraft();
    await requestModelPermission(state.modelSettings.reorganization);
    const result = await semanticAdapter.testConnection(
      state.modelSettings.reorganization
    );
    if (!["available", "configured"].includes(result.state)) {
      throw new Error(result.label || "周期重整模型不可用");
    }
    elements.reorganizationStatus.textContent = result.label;
    showToast(result.label);
  } catch (error) {
    elements.reorganizationStatus.textContent = error.message;
    showToast(error.message, true);
  } finally {
    elements.runReorganization.disabled = false;
  }
}

async function runQuickOrganizeNow() {
  elements.runQuickOrganize.disabled = true;
  elements.runQuickOrganize.textContent = "正在提交…";
  setManualOrganizeStatus(
    elements.quickOrganizeStatus,
    "running",
    "快速整理已提交，等待后台开始"
  );
  try {
    await request("SG_RUN_PENDING_SEMANTIC");
    await loadState();
    showToast("快速整理已提交");
  } catch (error) {
    setManualOrganizeStatus(
      elements.quickOrganizeStatus,
      "error",
      `快速整理提交失败 · ${error.message}`,
      error.message
    );
    showToast(error.message, true);
  } finally {
    elements.runQuickOrganize.disabled = false;
    elements.runQuickOrganize.textContent = "快速整理一次";
  }
}

async function runReorganizationNow() {
  elements.runReorganization.disabled = true;
  elements.runReorganization.textContent = "15 轮整理中…";
  setManualOrganizeStatus(
    elements.manualReorganizationStatus,
    "running",
    "15 轮整理正在启动"
  );
  try {
    const result = await request("SG_RUN_REORGANIZATION", { force: true });
    await loadState();
    if (result.status === "completed") {
      showToast(
        result.pendingThreshold
          ? `本次重整已完成，已保留待处理阈值 ${result.pendingThreshold}`
          : "周期全局重整已完成"
      );
    } else if (result.status === "already_running") {
      showToast("周期全局重整正在进行中");
    } else if (result.reason === "no_nodes") {
      showToast("当前没有未完成任务可重整");
    } else if (["content_pending", "content_failed", "content_paused"].includes(result.reason)) {
      const text = {
        content_pending: "正在补读 Agent 正文，完成后自动重整",
        content_failed: "Agent 正文读取或整理失败，恢复后再重整",
        content_paused: "Agent 正文自动整理已关闭，开启或手动补整理后再重整",
      }[result.reason];
      setManualOrganizeStatus(elements.manualReorganizationStatus,
        result.reason === "content_failed" ? "error" : "idle", text);
      showToast(text, result.reason === "content_failed");
    } else {
      showToast("当前没有需要执行的周期重整");
    }
  } catch (error) {
    setManualOrganizeStatus(
      elements.manualReorganizationStatus,
      "error",
      `15 轮整理已停止 · ${error.message}`,
      error.message
    );
    showToast(error.message, true);
  } finally {
    elements.runReorganization.disabled = false;
    elements.runReorganization.textContent = "15 轮整理一次";
  }
}

async function savePriorityPreferences() {
  elements.savePriorityPreferences.disabled = true;
  try {
    const result = await request("SG_SAVE_PRIORITY_PREFERENCES", {
      preferenceText: elements.priorityPreferences.value
    });
    state.priorityPreferences = result.preferenceText;
    state.priorityPreferencesDirty = false;
    await loadState();
    elements.priorityPreferencesStatus.textContent = "已保存，正在重新评审";
    showToast("优先级偏好已保存");
  } catch (error) {
    elements.priorityPreferencesStatus.textContent = error.message;
    showToast(error.message, true);
  } finally {
    elements.savePriorityPreferences.disabled = false;
  }
}

document.querySelector("#export-priority-backup").addEventListener("click", async () => {
  try {
    const result = await request("SG_BACKUP_PRIORITY");
    state.priorityPreferencesFile = result.file;
    renderPrioritySettings();
    showToast(result.file ? "偏好文件已同步；旧版仅在实际修改时按时间备份" : "已在扩展内静默保留，后台连接后可同步文件");
  } catch (error) { showToast(error.message, true); }
});
elements.priorityPreferences.addEventListener("input", () => { state.priorityPreferencesDirty = true; });
document.querySelector("#priority-backup-path").addEventListener("click", async () => {
  try { await request("SG_SHOW_PRIORITY_BACKUP"); }
  catch (error) { showToast(error.message, true); }
});
document.querySelector("#import-priority-backup").addEventListener("change", async event => {
  const file = event.target.files?.[0];
  if (!file) return;
  if (file.size > 1024 * 1024) { showToast("备份文本超过 1 MB，未导入", true); return; }
  try {
    elements.priorityPreferences.value = await file.text();
    state.priorityPreferencesDirty = true;
    elements.priorityPreferences.focus();
    elements.priorityPreferencesStatus.textContent = "已载入备份，点击保存偏好完成恢复";
  } catch (error) { showToast(error.message, true); }
  event.target.value = "";
});

async function applyPriorityDiff() {
  elements.applyPriorityDiff.disabled = true;
  try {
    const result = await request("SG_APPLY_PRIORITY_DIFF");
    state.priorityPreferences = result.preferenceText;
    await loadState();
    showToast("优先级规则 Diff 已 Apply");
  } catch (error) {
    showToast(error.message, true);
  } finally {
    elements.applyPriorityDiff.disabled = false;
  }
}

async function dismissPriorityDiff() {
  try {
    await request("SG_DISMISS_PRIORITY_DIFF");
    await loadState();
    showToast("已暂不采用这次规则修改");
  } catch (error) {
    showToast(error.message, true);
  }
}

async function chooseBackupDirectory() {
  if (!supportsDirectoryBackup()) return;
  elements.chooseBackupDirectory.disabled = true;
  try {
    state.backupDirectory = await pickBackupDirectory();
    renderBackupDirectoryStatus();
    showToast("Markdown 备份目录已保存");
  } catch (error) {
    if (error?.name !== "AbortError") showToast(error.message, true);
  } finally {
    elements.chooseBackupDirectory.disabled = !supportsDirectoryBackup();
  }
}

async function rebuildRelations() {
  elements.rebuildRelations.disabled = true;
  elements.rebuildRelations.textContent = "正在重建关系…";
  try {
    await request("SG_REBUILD_AUTO_RELATIONS");
    showToast("AUTO 关系已重建，USER 结构保持不变");
  } catch (error) {
    showToast(error.message, true);
  } finally {
    elements.rebuildRelations.disabled = false;
    elements.rebuildRelations.textContent = "AI 重建整图关系";
  }
}

elements.zoomOut.addEventListener("click", () => setZoom(state.scale - 0.1));
elements.zoomIn.addEventListener("click", () => setZoom(state.scale + 0.1));
elements.fitGraph.addEventListener("click", fitGraph);
elements.settingsButton.addEventListener("click", () => {
  openSettings().catch((error) => showToast(error.message, true));
});
elements.viewFilter.addEventListener("change", () => {
  state.viewFilter = elements.viewFilter.value || "all";
  state.peekNodeId = null;
  try {
    localStorage.setItem("ctg:view-filter", state.viewFilter);
  } catch {}
  state.didInitialFit = false;
  renderGraph();
});
elements.toggleAccepted.addEventListener("click", () => {
  state.showAccepted = !state.showAccepted;
  state.peekNodeId = null;
  renderGraph();
});

elements.closeSettings.addEventListener("click", closeSettings);
// The review rail stays out of the way until asked for; its button carries the number waiting for a decision.
const reviewRail = document.querySelector("#review-rail"), reviewToggle = document.querySelector("#review-toggle");
reviewToggle.addEventListener("click", () => {
  reviewRail.hidden = !reviewRail.hidden;
  reviewToggle.setAttribute("aria-expanded", String(!reviewRail.hidden));
});
elements.emptyAdd.addEventListener("click", addRootTask);
elements.modelProvider.addEventListener("change", () => {
  saveVisibleEndpointDraft();
  state.modelSettings.provider = elements.modelProvider.value;
  renderModelForm();
});
elements.modelPreset.addEventListener("change", applyModelPreset);
elements.testModel.addEventListener("click", testModelConnection);
elements.modelForm.addEventListener("submit", saveModelSettings);
elements.rebuildRelations.addEventListener("click", rebuildRelations);
document.querySelector("#retry-failed-content").addEventListener("click", async event => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    const result = await request("SG_RETRY_FAILED_CONTENT");
    await loadState();
    showToast(result.count ? `已恢复 ${result.count} 份失败正文，完成后自动重整` : "没有可恢复的失败正文");
  } catch (error) { showToast(error.message, true); }
  finally { button.disabled = false; }
});
elements.openCapturePage.addEventListener("click", () => {
  chrome.tabs.create({ url: chrome.runtime.getURL("capture.html") });
});
elements.saveQuickInbox.addEventListener("click", () => {
  saveQuickInbox().catch((error) => showToast(error.message, true));
});
elements.quickInboxText.addEventListener("input", () => {
  scheduleQuickInboxDraft(elements.quickInboxText.value);
});
elements.quickInboxText.addEventListener("keydown", (event) => {
  if (event.ctrlKey && event.key === "Enter") {
    event.preventDefault();
    saveQuickInbox().catch((error) => showToast(error.message, true));
  }
});
elements.reorganizationProvider.addEventListener("change", () => {
  saveVisibleReorganizationDraft();
  state.modelSettings.reorganization.provider = elements.reorganizationProvider.value;
  renderReorganizationForm();
});
elements.reorganizationForm.addEventListener("submit", saveReorganizationSettings);
elements.testReorganization.addEventListener("click", testReorganizationConnection);
elements.runQuickOrganize.addEventListener("click", runQuickOrganizeNow);
elements.runReorganization.addEventListener("click", runReorganizationNow);
elements.savePriorityPreferences.addEventListener("click", () => {
  savePriorityPreferences().catch((error) => showToast(error.message, true));
});
elements.applyPriorityDiff.addEventListener("click", () => {
  applyPriorityDiff().catch((error) => showToast(error.message, true));
});
elements.dismissPriorityDiff.addEventListener("click", () => {
  dismissPriorityDiff().catch((error) => showToast(error.message, true));
});
elements.chooseBackupDirectory.addEventListener("click", () => {
  chooseBackupDirectory().catch((error) => showToast(error.message, true));
});

let wheelEndTimer = null;
elements.viewport.addEventListener(
  "wheel",
  (event) => {
    event.preventDefault();
    beginGraphInteraction("wheel");
    clearTimeout(wheelEndTimer);
    wheelEndTimer = setTimeout(() => endGraphInteraction("wheel"), 160);
    if (event.ctrlKey || event.metaKey) {
      const factor = Math.exp(-event.deltaY * 0.002);
      setZoom(state.scale * factor, event.clientX, event.clientY, true);
    } else {
      state.panX -= event.deltaX;
      state.panY -= event.deltaY;
      scheduleCamera();
    }
  },
  { passive: false }
);

elements.viewport.addEventListener("pointerdown", (event) => {
  if (
    event.button !== 0 ||
    event.target.closest(".mind-node, button, input, select, textarea")
  ) {
    return;
  }
  if (event.shiftKey) {
    state.marquee = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      additive: true,
      baseIds: new Set(state.multiSelectedIds),
      boxes: nodeBoxes()
    };
    beginGraphInteraction("canvas");
    elements.viewport.setPointerCapture(event.pointerId);
    return;
  }
  panning = {
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    panX: state.panX,
    panY: state.panY
  };
  beginGraphInteraction("canvas");
  elements.viewport.setPointerCapture(event.pointerId);
  elements.viewport.classList.add("panning");
});

let marqueeBox = null;
let marqueeFrame = null;
function paintMarquee() {
  marqueeFrame = null;
  const rect = state.marquee?.rect;
  if (!rect) return;
  if (!marqueeBox) {
    marqueeBox = createElement("div", "marquee-box");
    elements.viewport.append(marqueeBox);
  }
  marqueeBox.style.left = `${rect.left}px`;
  marqueeBox.style.top = `${rect.top}px`;
  marqueeBox.style.width = `${rect.right - rect.left}px`;
  marqueeBox.style.height = `${rect.bottom - rect.top}px`;
  updateMarqueeSelection(rect);
}

elements.viewport.addEventListener("pointermove", (event) => {
  if (state.marquee && state.marquee.pointerId === event.pointerId) {
    state.marquee.rect = {
      left: Math.min(state.marquee.startX, event.clientX),
      top: Math.min(state.marquee.startY, event.clientY),
      right: Math.max(state.marquee.startX, event.clientX),
      bottom: Math.max(state.marquee.startY, event.clientY)
    };
    if (marqueeFrame === null) marqueeFrame = requestAnimationFrame(paintMarquee);
    return;
  }
  if (!panning || panning.pointerId !== event.pointerId) return;
  state.panX = panning.panX + event.clientX - panning.startX;
  state.panY = panning.panY + event.clientY - panning.startY;
  scheduleCamera();
});

function stopPanning(event) {
  if (state.marquee && state.marquee.pointerId === event.pointerId) {
    if (marqueeFrame !== null) cancelAnimationFrame(marqueeFrame);
    paintMarquee();
    state.marquee = null;
    if (marqueeBox) {
      marqueeBox.remove();
      marqueeBox = null;
    }
    if (state.multiSelectedIds.size) {
      showToast(`已选中 ${state.multiSelectedIds.size} 个节点`);
    }
    endGraphInteraction("canvas");
    return;
  }
  if (!panning || panning.pointerId !== event.pointerId) return;
  panning = null;
  elements.viewport.classList.remove("panning");
  endGraphInteraction("canvas");
}

elements.viewport.addEventListener("pointerup", stopPanning);
elements.viewport.addEventListener("pointercancel", stopPanning);
elements.viewport.addEventListener("lostpointercapture", stopPanning);
window.addEventListener("blur", () => stopPanning({
  pointerId: state.marquee?.pointerId ?? panning?.pointerId
}));

document.addEventListener("keydown", (event) => {
  if (
    event.target.closest("button, [role='button'], input, textarea, select, form, [contenteditable]:not([contenteditable='false']), [role='textbox'], dialog, [role='dialog']") ||
    elements.settingsDrawer.hidden === false
  ) {
    return;
  }
  if ((event.ctrlKey || event.metaKey) && event.key === "0") {
    event.preventDefault();
    fitGraph();
    return;
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
    event.preventDefault();
    undoDelete();
    return;
  }
  if (event.key === "Enter") {
    event.preventDefault();
    // 11-20: Enter with nothing selected no longer creates an empty 新任务.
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
  if (event.key.toLowerCase() === "a" && state.multiSelectedIds.size) {
    event.preventDefault();
    acceptSelected();
    return;
  }
  if (event.key.toLowerCase() === "c" && state.multiSelectedIds.size) {
    event.preventDefault();
    collapseSelected();
    return;
  }
  if (event.key === "Escape") {
    if (state.editingNodeId) {
      cancelEdit();
    } else {
      state.selectedNodeId = null;
      state.multiSelectedIds.clear();
      syncSelectionClasses();
    }
  }
  if (event.key === "ArrowUp") {
    event.preventDefault();
    state.multiSelectedIds.size ? moveSelected("up") : moveSelection("parent");
  }
  if (event.key === "ArrowDown") {
    event.preventDefault();
    state.multiSelectedIds.size
      ? moveSelected("down")
      : moveSelection("child");
  }
  if (event.key === "ArrowLeft") {
    event.preventDefault();
    state.multiSelectedIds.size
      ? moveSelected("left")
      : moveSelection("previous");
  }
  if (event.key === "ArrowRight") {
    event.preventDefault();
    state.multiSelectedIds.size
      ? moveSelected("right")
      : moveSelection("next");
  }
});

window.addEventListener("resize", () => requestAnimationFrame(drawConnections));

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local") return;
  const folding = [COLLAPSED_KEY, AUTOCOLLAPSED_KEY];
  if (!folding.some(key => changes[key])) return;
  if (changes[COLLAPSED_KEY]) state.collapsed = new Set(changes[COLLAPSED_KEY].newValue || []);
  if (changes[AUTOCOLLAPSED_KEY]) state.autoCollapsed = new Set(changes[AUTOCOLLAPSED_KEY].newValue || []);
  if (!document.hidden) renderGraph();
});

function deepLinkNodeId() {
  if (!location.hash.startsWith("#node=")) return "";
  try {
    return decodeURIComponent(location.hash.slice("#node=".length));
  } catch {
    return "";
  }
}

async function initialize() {
  const stored = await chrome.storage.local.get([
    COLLAPSED_KEY,
    AUTOCOLLAPSED_KEY, "ctg:taskquay:v1"
  ]);
  state.taskquay = stored["ctg:taskquay:v1"] || {};
  state.collapsed = new Set(stored[COLLAPSED_KEY] || []);
  state.autoCollapsed = new Set(stored[AUTOCOLLAPSED_KEY] || []);
  // Every visit starts folded: a branch opened yesterday must not greet the user as a wall of cards.
  state.expandedContainers = new Set();
  // Waiting branches always start collapsed on a fresh load. An older build
  // persisted the expansion, so that stale key is dropped instead of restored.
  state.waitingExpanded = new Set();
  chrome.storage.local.remove(WAITING_EXPANDED_KEY).catch(() => {});
  try {
    localStorage.removeItem("ctg:status-filter");
    localStorage.removeItem("ctg:task-filter");
    const saved = JSON.parse(localStorage.getItem(TASK_FILTER_KEY) || "{}");
    for (const [group] of TASK_FILTER_GROUPS) {
      if (Array.isArray(saved[group])) state.taskFilter[group] = saved[group].filter(v => typeof v === "string");
    }
  } catch {}
  await loadQuickInboxDraft();
  await loadState(true);
  dataView.connect();
  elements.viewFilter.value = state.viewFilter;
  elements.taskFilterToggle.addEventListener("click", () => {
    elements.taskFilterPanel.hidden = !elements.taskFilterPanel.hidden;
    elements.taskFilterToggle.setAttribute("aria-expanded", String(!elements.taskFilterPanel.hidden));
  });
  document.addEventListener("pointerdown", event => {
    if (elements.taskFilterPanel.hidden || event.target.closest?.("#status-filter")) return;
    elements.taskFilterPanel.hidden = true;
    elements.taskFilterToggle.setAttribute("aria-expanded", "false");
  }, true);
  // Home always starts with live sources. History is an explicit in-page view.
  renderGraph();
  applyCamera();
  const deepLinkId = deepLinkNodeId();
  if (deepLinkId && !state.graph.nodes[deepLinkId]) {
    state.viewFilter = "all";
    elements.viewFilter.value = "all";
    await loadState(true);
  }
  if (deepLinkId && state.graph.nodes[deepLinkId]) {
    await revealWaitingNode(state.graph.nodes[deepLinkId]);
    return;
  }
  const initialIds = new Set(visibleNodesForFilter(graphNodes()).map(n => n.id));
  const focusId = highestPriorityNodeId(state.graph, initialIds) ||
    (initialIds.has(effectiveFocusNodeId(state.graph)) ? effectiveFocusNodeId(state.graph) : null);
  if (focusId && !state.selectedNodeId) {
    state.selectedNodeId = focusId;
    selectNode(focusId);
  }
  // Background/minimized pages may never get an animation frame. 收件箱 task
  // hydration must still run, so schedule it after the initial render directly.
  setTimeout(() => { loadState().catch(console.error); }, 0);
}

// A second deep link (for example from a reused tab) must reveal the same way.
window.addEventListener("hashchange", async () => {
  const id = deepLinkNodeId();
  if (id && !state.graph?.nodes?.[id]) {
    state.viewFilter = "all";
    elements.viewFilter.value = "all";
    await loadState(true).catch(console.error);
  }
  const node = state.graph?.nodes?.[id];
  if (node && !isNodeHidden(node)) revealWaitingNode(node);
});

import { installHerdrPanel } from "./herdr-panel.js";
// Rarely used entries live behind "更多" so the bar keeps only daily actions.
for (const id of ["agent-sessions-button"]) {
  const button = document.getElementById(id);
  if (button) elements.toolbarMoreMenu.append(button);
}
elements.toolbarMoreMenu.addEventListener("click", event => {
  if (event.target.closest("button")) elements.toolbarMore.open = false;
});
document.addEventListener("pointerdown", event => {
  if (elements.toolbarMore.open && !elements.toolbarMore.contains(event.target)) elements.toolbarMore.open = false;
});
import { installVikunjaStatus } from "./vikunja-status.js";
installVikunjaStatus(elements.graphLayer, () => {
  invalidateRelationGeometry();
  drawConnections();
});
window.addEventListener("pagehide", () => dataView.stop(), { once: true });

initialize().catch((error) => {
  showToast(error.message, true);
  console.error(error);
});
