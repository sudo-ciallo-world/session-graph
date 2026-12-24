import { readLocal, writeLocal as persistLocal, writeGraphRuntime as persistRuntime, AGENT_SESSIONS_KEY, ACTIVE_GRAPH_KEY, encodeGraphSnapshot,
  agentSessionsSignature, isOwnGraphWrite } from "./graph-storage.js";
import { activeGraph } from "./active-graph.js";
import { createKeepAwake } from "./tab-keep-awake.js";
import { createGraphMemory, cloneGraphValue } from "./graph-memory.js";
import { singleFlight, visitRecords } from "./state-read-budget.js";
import { pruneCompletedQuestions, taskFinished } from "./completion-core.js";
import { legacyClosureCandidates, restoreLegacyClosures } from "./agent-closure-recovery.js";
import { priorityTaskIds, updatePriorityCoverage, priorityRetryDue } from "./priority-coverage.js";
import { WEB_CHAT_PATTERNS, webConversationId, webSource } from "./web-source.js";
// Only for writes that touch nothing but runtime roots (semantic status/metrics,
// reorganization state) on a graph fresh from reloadGraph(): nodes and edges
// must be exactly what this context last stored. Anything else colder is
// checked by the storage layer, which falls back to the full write.
const writeGraphRuntime = values => writeLocal(values, persistRuntime);
async function writeLocal(values, persist = persistLocal) {
  if (values["ctg:graph:v2"]?.nodes) {
    pruneCompletedQuestions(values["ctg:graph:v2"]);
    updatePriorityCoverage(values["ctg:graph:v2"]);
  }
  const started = Date.now(), costStart = performance.now(), costLabel = activeWrite?.label || "outside-queue";
  const persisted = await persist(values);
  if (values["ctg:graph:v2"]?.nodes) {
    const elapsed = performance.now() - costStart;
    if (persist === persistLocal) tally(workerStats.stores, `full-path ${costLabel}`, elapsed);
    if (persisted?.structural) tally(workerStats.stores, `full-store ${costLabel}`, elapsed);
  }
  if (activeWrite) activeWrite.runtimeOnly = activeWrite.runtimeOnly !== false && persisted?.runtimeOnly === true;
  const kinds = Object.keys(values).map(key => key.replace(/:[^:]*[0-9a-f-]{16,}.*$/i, ":*")).sort().join(",");
  tally(workerStats.stores, `${activeWrite?.label || "outside-queue"} ${kinds}`, Date.now() - started);
  if (activeWrite) activeWrite.stored = (activeWrite.stored || 0) + 1;
  if (values["ctg:graph:v2"]?.nodes) graphMemory.commit(values["ctg:graph:v2"]);
  else if (values[AGENT_SESSIONS_KEY]) graphMemory.commitSessions(values[AGENT_SESSIONS_KEY]);
}
import {
  activateTask,
  applyUserNodeDrop,
  applySemanticPatch,
  captureDeleteUndo,
  cleanText,
  createUserNode,
  deleteUserNode,
  effectiveMessageRefs,
  modelMessageRefs,
  effectiveOrder,
  effectiveParentId,
  effectiveStatus,
  effectiveSummary,
  effectiveTitle,
  effectiveType,
  emptyGraph,
  isNodeHidden,
  isNodeInFocusScope,
  mergeUserNodes,
  moveUserNode,
  normalizeGraph,
  nextActionableTaskId,
  openConversationNodeIds,
  inboxConversationNodeIds,
  currentConversationIds,
  isNodeInActiveTaskScope,
  isNodeInWaitingScope,
  effectiveUserPriority,
  isUserKept,
  normalizeUserPriority,
  patchUserNode,
  reparentUserNode,
  restoreDeletedNode,
  setFocusNode,
  isManualDesktopTask
} from "./graph-core.js";
import {
  PRIORITY_SETTINGS_KEY,
  applyManualNodeDrop,
  applyPriorityQuestionAnswer,
  applyPriorityReview,
  applyReorganization,
  hasUserStructureOverride,
  normalizePrioritySettings,
  recomputePriorityOrder,
  batchTaskMetadata
} from "./priority-core.js";
import { semanticAdapter } from "./semantic-adapter.js";
import { messageSignature, signatureMatches, compactEvidenceSignatures } from "./evidence-summary.js";
import { evidencePrunable, pruneEvidenceText, prunedMessageUnchanged } from "./evidence-retention.js";
import { createSemanticWorkQueue, inboxContextNodes, boundSemanticInput, contextEdges } from "./semantic-work.js";
import { createSemanticCallRegistry, recoverSemanticState, withModelDeadline } from "./semantic-lifecycle.js";
import { initializeAgentContent, pendingContentMessages, contentBatch, contentBatchIsCurrent,
  assertContentReferences, assertContentGraphScope, commitContentBatch, pruneContentRecords, contentStatus, sourceEvidence,
  recoverContentFailure } from "./agent-content.js";
import { tabConversationId, isDormantTab, liveConversationId, liveConversationTabs, reconcileTabsKey,
  focusedConversationId, dormantConversationIds } from "./tab-presence.js";
import { openSourceConversationIds, agentResultCompleted } from "./conversation-presence.js";
import { AGENT_SETTINGS_KEY, hydrateAgentSession, reconcileAgentPresence, isAgentConversation,
  isAgentTaskMessage, agentTaskConversationId, agentEvidenceChanged,
  childAgentConversationIds, hasChildAgentTraces, purgeChildAgentSessions } from "./herdr-source.js";
import { installHerdrSources } from "./herdr-source-bridge.js";
import { extractSourceSteps } from "./source-steps.js";
import { supplementTaskMessageRefs } from "./task-message-evidence.js";
import {
  boundReorganizationInput, reorganizationVersion, assertFreshReorganization,
  reorganizationAutoVersions, changedAutoNodeIds,
  reorganizationRetryDelay, recordReorganizationFailure, recordCompletedAssistantReplies,
  scheduleReplyThreshold, refreshReorganizationBudget, dropMissingReorganizationRefs,
} from "./reorganization-safety.js";
import { REORGANIZATION_FULL_INTERVAL, owningTaskId, taskSignatures, fullReorganizationDue, seedReorganizationScope,
  changedTaskIds, recordTaskSignatures, focusedPatch, LOOSE_SCOPE } from "./reorganization-scope.js";
import { partitionReorganizationInput, reorganizationInputBytes,
  requestReorganizationBatches, finalReorganizationReviewInputs, priorityOrderInput,
  orderedPriorityReview, activeReorganizationInput, concurrentReorganizationRequests,
  retryReorganizationRequest } from "./reorganization-batches.js";
import { refreshGoalChannels, withGoalChannels } from "./goal-channels.js";

const GRAPH_KEY = "ctg:graph:v2";
const AUTOCOLLAPSED_KEY = "ctg:ui:autocollapsed:v1";
const EVIDENCE_PREFIX = "ctg:evidence:";
const INBOX_KEY = "ctg:inbox:v1";
const INBOX_CONVERSATION_ID = "ctg-inbox";
const FULL_GRAPH_MENU_ID = "ctg-open-full-graph";

function normalizeInbox(value) {
  return {
    version: 1,
    items: Array.isArray(value?.items)
      ? value.items.filter((item) => item && typeof item.text === "string")
      : []
  };
}

// The Inbox item carries the priority the user picked while capturing. Empty
// means "no priority assigned" and lets the AI review decide on its own.
function normalizeInboxPriority(value) {
  return normalizeUserPriority(value);
}
import { EXECUTION_ROUTES, executionRoute } from "./task-routing-core.js";
import { completeMinimalistItem, inboxTaskIndex } from "./inbox-task.js";
import { CAPTURE_PREFIX, CAPTURE_ALARM, captureStatusKey, receiptKey, createCaptureConsumer, readCaptureRecords, overlayCaptureItems } from "./capture-receipts.js";
import { writeConfiguredCaptureBackup } from "./capture-storage.js";
import { installCaptureSurface } from "./capture-surface.js";
import { editResultKey, assertEditorBase } from "./editor-contract.js";

const captureSurface = installCaptureSurface();
const captureConsumer = createCaptureConsumer({
  storage: chrome.storage.local,
  backupReceipt: writeConfiguredCaptureBackup,
  updateStatus: (id, update) => enqueueWrite(async () => {
    const key = captureStatusKey(id), current = (await readLocal(key))[key] || {};
    await writeLocal({ [key]: update(current) });
  }, { priority: "interactive", label: "capture-status" }),
  importReceipt: receipt => enqueueWrite(async () => {
    const statusKey = captureStatusKey(receipt.id);
    const status = (await readLocal(statusKey))[statusKey] || {};
    if (["cancelled", "imported"].includes(status.state)) return;
    const inbox = normalizeInbox((await readLocal(INBOX_KEY))[INBOX_KEY]);
    const graph = await reloadGraph();
    const existing = inbox.items.find(item => item.id === receipt.id);
    const sourceExists = inboxTaskIndex(graph).has(receipt.id) || graph.nodes[`inbox_task_${receipt.id}`];
    if (!existing && sourceExists) {
      await writeLocal({ [statusKey]: { ...status, state: "cancelled", error: "" } });
      return;
    }
    if (!existing) await addInboxItemInWrite(receipt);
    else await hydrateInboxState(inbox);
    await writeLocal({ [statusKey]: { ...status, state: "imported", importedAt: Date.now(), error: "" } });
    notifyStateChanged(null);
  }, { priority: "interactive", label: "capture-receipt-import" }),
});
chrome.commands.onCommand.addListener(command => {
  if (command === "capture-inbox") captureSurface.open().catch(console.error);
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && Object.keys(changes).some(key => key.startsWith(CAPTURE_PREFIX)))
    captureConsumer.resume().catch(console.error);
});
chrome.alarms.create(CAPTURE_ALARM, { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === CAPTURE_ALARM) captureConsumer.resume().catch(console.error);
});
setTimeout(() => captureConsumer.resume().catch(console.error), 0);

function addInboxItem(payload = {}) {
  return enqueueWrite(() => addInboxItemInWrite(payload), { priority: "interactive", label: "inbox-capture" });
}

async function addInboxItemInWrite(payload = {}) {
  if (typeof payload.text !== "string" || !payload.text.trim()) {
    throw new Error("Inbox 内容不能为空");
  }
  const stored = await readLocal(INBOX_KEY);
  const inbox = normalizeInbox(stored[INBOX_KEY]);
  const id = String(payload.id || `inbox-${Date.now()}`);
  const existing = inbox.items.find((current) => current.id === id);
  const item = {
    id,
    text: payload.text,
    capturedAt: Number(payload.capturedAt) || Date.now(),
    source: String(payload.source || "raycast"),
    ...(payload.entry || existing?.entry ? { entry: payload.entry || existing.entry } : {}),
    backupFileName: String(payload.backupFileName || ""),
    priority: normalizeInboxPriority(payload.priority),
    executionMode: (payload.executionMode ?? existing?.executionMode) === "direct" ? "direct" : "discuss",
    executionRoute: Object.hasOwn(EXECUTION_ROUTES, payload.executionRoute) ? payload.executionRoute :
      existing?.executionRoute || ((payload.executionMode ?? existing?.executionMode) === "direct" ? "agent" : "assist")
  };
  if (existing?.completion) item.completion = existing.completion;
  if (payload.listKey || existing?.listKey) item.listKey = payload.listKey || existing.listKey;
  const existingIndex = inbox.items.findIndex((current) => current.id === id);
  if (existingIndex >= 0) {
    item.processedSignature = existing.processedSignature || "";
    // An edit that does not mention a priority keeps the stored one.
    if (payload.priority === undefined) {
      item.priority = normalizeInboxPriority(existing.priority);
    }
    inbox.items[existingIndex] = item;
  } else {
    inbox.items.unshift(item);
  }
  await hydrateInboxState(inbox, { [INBOX_KEY]: inbox });
  if (!existing || payload.executionRoute !== undefined || payload.executionMode !== undefined) {
    let graph = await reloadGraph();
    for (const node of inboxTaskNodes(graph, id)) {
      if (!node.user?.executionRoute || !existing) {
        graph = patchUserNode(graph, node.id, { executionRoute: item.executionRoute });
      }
    }
    await writeLocal({ [GRAPH_KEY]: graph });
    graphInitPromise = Promise.resolve(graph);
  }
  if (existing && existing.text !== item.text) {
    // A title edited on the phone arrives as the same id with new text: the
    // task it created follows; a title the user set in the graph still wins.
    const graph = await reloadGraph();
    let retitled = false;
    for (const node of inboxTaskNodes(graph, id)) {
      if (node.source?.createdBy !== "inbox" || node.source.inboxId !== id || !node.auto) continue;
      node.auto.title = item.text.slice(0, 120);
      node.auto.summary = item.text;
      retitled = true;
    }
    if (retitled) {
      await writeLocal({ [GRAPH_KEY]: graph });
      graphInitPromise = Promise.resolve(graph);
    }
  }
  if (item.priority) await applyInboxPriorityToGraph(id, item.priority);
  scheduleInboxSemantic(50);
  notifyStateChanged(null);
  const graph = await reloadGraph();
  await writeLocal({ [INBOX_KEY]: inbox });
  return { ok: true, item, nodes: inboxTaskNodes(graph, id) };
}

// Runs inside the existing write queue. Raw text is available to Prompt
// generation immediately, even when semantic processing is offline or pending.
async function hydrateInboxState(inbox, extraWrites = {}) {
  const graph = await reloadGraph();
  const completedNodeIds = [];
  let migratedCompletion = false;
  for (const item of inbox.items) {
    if (item.completion?.source !== "minimalist_snapshot" || item.completion.acceptanceSynced) continue;
    const result = completeMinimalistItem(graph, inbox, {
      id: item.id, source: item.source, listKey: item.completion.listKey,
      snapshotRevision: item.completion.revision, completedAt: item.completion.at,
    });
    completedNodeIds.push(...result.completedNodeIds);
    migratedCompletion ||= result.changed;
  }
  const { created } = hydrateInboxTasks(graph, inbox.items);
  const key = evidenceStorageKey(INBOX_CONVERSATION_ID);
  const stored = await readLocal(key);
  const evidence = stored[key] || { id: INBOX_CONVERSATION_ID, messages: {} };
  evidence.messages ||= {};
  let evidenceChanged = false;
  for (const item of inbox.items) {
    const previous = evidence.messages[item.id];
    if (previous?.source?.text === item.text) continue;
    evidence.messages[item.id] = {
      ...previous, id: item.id,
      source: { ...previous?.source, role: "user", text: item.text },
    };
    evidenceChanged = true;
  }
  const writes = { ...extraWrites };
  if (created.length || migratedCompletion) writes[GRAPH_KEY] = graph;
  if (migratedCompletion) writes[INBOX_KEY] = inbox;
  Object.assign(writes, await minimalistAcceptanceWrites(graph, completedNodeIds));
  if (evidenceChanged) writes[key] = evidence;
  if (Object.keys(writes).length) await writeLocal(writes);
  if (created.length || migratedCompletion) graphInitPromise = Promise.resolve(graph);
}

async function setInboxItemPriority(payload = {}) {
  const id = String(payload.id || "");
  if (!id) throw new Error("Inbox 条目 ID 不能为空");
  return enqueueWrite(async () => {
    const stored = await readLocal(INBOX_KEY);
    const inbox = normalizeInbox(stored[INBOX_KEY]);
    const item = inbox.items.find((current) => current.id === id);
    if (!item) throw new Error("这条 Inbox 已不存在");
    item.priority = normalizeInboxPriority(payload.priority);
    await writeLocal({ [INBOX_KEY]: inbox });
    await applyInboxPriorityToGraph(id, item.priority);
    schedulePriorityReview(120);
    notifyStateChanged(null);
    return { ok: true, item };
  });
}

// A Task the semantic pass created from an Inbox entry still cites that entry,
// so the user's picked priority survives both capture orderings: set before the
// parse (applied on creation) and set after the parse (applied here).
async function applyInboxPriorityToGraph(inboxId, priority) {
  const graph = await reloadGraph();
  let changed = false;
  for (const node of inboxTaskNodes(graph, inboxId)) {
    if (normalizeUserPriority(node.user?.priority) === priority) continue;
    patchUserNode(graph, node.id, { priority });
    changed = true;
  }
  if (!changed) return false;
  recomputePriorityOrder(graph);
  await writeLocal({ [GRAPH_KEY]: graph });
  graphInitPromise = Promise.resolve(graph);
  return true;
}

async function deleteInboxItem(payload = {}) {
  const id = String(payload.id || "");
  if (!id) {
    throw new Error("Inbox 条目 ID 不能为空");
  }
  return enqueueWrite(async () => {
    const stored = await readLocal([INBOX_KEY, receiptKey(id), captureStatusKey(id)]);
    const inbox = normalizeInbox(stored[INBOX_KEY]);
    inbox.items = inbox.items.filter((item) => item.id !== id);
    await writeLocal({ [INBOX_KEY]: inbox, ...(stored[receiptKey(id)] ? {
      [captureStatusKey(id)]: { ...stored[captureStatusKey(id)], state: "cancelled", error: "", cancelledAt: Date.now() },
    } : {}) });
    notifyStateChanged(null);
    return { ok: true };
  }, { priority: "interactive", label: "inbox-delete" });
}

async function minimalistAcceptanceWrites(graph, nodeIds) {
  if (!nodeIds.length) return {};
  const stored = await readLocal([AUTOCOLLAPSED_KEY, ACCEPTED_KEY]);
  const result = updateAcceptance(graph, [...new Set(nodeIds)].map(nodeId => ({ nodeId, accepted: true })), {
    autoCollapsed: stored[AUTOCOLLAPSED_KEY], owners: stored[ACCEPTED_KEY],
  });
  return { [AUTOCOLLAPSED_KEY]: result.autoCollapsed, [ACCEPTED_KEY]: result.owners };
}

function completeInboxItem(payload) {
  return enqueueWrite(async () => {
    const graph = await reloadGraph();
    const inbox = normalizeInbox((await readLocal(INBOX_KEY))[INBOX_KEY]);
    const result = completeMinimalistItem(graph, inbox, payload);
    if (result.changed) {
      const acceptance = await minimalistAcceptanceWrites(result.graph, result.completedNodeIds);
      await writeLocal({ [GRAPH_KEY]: result.graph, [INBOX_KEY]: inbox, ...acceptance });
      graphInitPromise = Promise.resolve(result.graph);
      notifyStateChanged(null);
    }
    return { ok: true, completedNodeIds: result.completedNodeIds };
  }, { priority: "interactive", label: "minimalist-completion" });
}
const LEGACY_INDEX_KEY = "sg:index";
const LEGACY_SESSION_PREFIX = "sg:session:";
const CHATGPT_URL_PATTERNS = WEB_CHAT_PATTERNS;


import { recordReplyChecks, pruneClosedReplyChecks, dismissReplyCheck, dismissVisitedWebReply, suspendReplyChecks } from "./reply-checks.js";
const interactiveWriteQueue = [];
const normalWriteQueue = [];
let writeQueueRunning = false;
let activeWrite = null;
// Last few writes that waited or ran long; shipped with the sidebar heartbeat for diagnosis.
const slowWrites = [];
// Cumulative diagnostics since worker start (diff two heartbeats to get a rate).
const workerStats = { since: Date.now(), jobs: {}, stores: {}, graphLoads: { count: 0, ms: 0 }, messages: {} };
function tally(table, key, ms = 0) {
  const row = table[key] ||= { count: 0, ms: 0 };
  row.count++; row.ms += ms;
}
let graphInitPromise = null;
const graphMemory = createGraphMemory(async () => {
  const started = Date.now();
  try {
    if (!graphInitPromise) return await loadGraph();
    const stored = await readLocal(GRAPH_KEY);
    return normalizeGraph(stored[GRAPH_KEY] || await loadGraph());
  } finally {
    workerStats.graphLoads.count++; workerStats.graphLoads.ms += Date.now() - started;
  }
}, { ownWrite: isOwnGraphWrite, onCopy: (kind, ms) =>
  tally(workerStats.stores, `full-copy:${kind} ${activeWrite?.label || "outside-queue"}`, ms) });
chrome.storage.onChanged.addListener(graphMemory.acceptChanges);
const keepAwake = createKeepAwake({ readReplyChecks: async () => (await graphMemory.presence()).replyChecks });
let offscreenPromise = null;
const semanticTimers = new Map();
const semanticRunning = new Set();
const semanticWork = createSemanticWorkQueue(2);
const semanticCalls = createSemanticCallRegistry();
const semanticOwner = crypto.randomUUID();
let priorityTimer = null;
let priorityRunning = false;
let reorganizationRunning = false;
let reorganizationTimer = null;

function evidenceStorageKey(conversationId) {
  return `${EVIDENCE_PREFIX}${conversationId}`;
}

function legacySessionKey(sessionId) {
  return `${LEGACY_SESSION_PREFIX}${sessionId}`;
}

function emptyEvidence(id) {
  return {
    id,
    source: {
      conversationId: id.startsWith("tab-") ? null : id,
      url: "",
      title: "",
      createdAt: Date.now(),
      lastSeen: null
    },
    auto: {
      title: "未命名会话",
      updatedAt: Date.now()
    },
    openTabs: {},
    messages: {},
    nextOrder: 0,
    semantic: {
      processedSignatures: {},
      lastRunAt: null
    }
  };
}

function normalizeEvidence(value, id) {
  const evidence =
    value && typeof value === "object" ? value : emptyEvidence(id);
  evidence.id = id;
  evidence.source = evidence.source || {};
  evidence.auto = evidence.auto || {};
  evidence.openTabs = evidence.openTabs || {};
  evidence.messages = evidence.messages || {};
  evidence.semantic = evidence.semantic || {};
  evidence.semantic.processedSignatures =
    evidence.semantic.processedSignatures || {};
  compactEvidenceSignatures(evidence);
  evidence.nextOrder = Number.isFinite(evidence.nextOrder)
    ? evidence.nextOrder
    : Object.keys(evidence.messages).length;
  return evidence;
}

function drainWriteQueue() {
  if (writeQueueRunning) return;
  writeQueueRunning = true;
  (async () => {
    while (interactiveWriteQueue.length || normalWriteQueue.length) {
      const job = interactiveWriteQueue.shift() || normalWriteQueue.shift();
      activeWrite = {
        label: job.label,
        queuedAt: job.queuedAt,
        startedAt: Date.now()
      };
      try {
        job.resolve(await job.operation());
      } catch (error) {
        job.reject(error);
      } finally {
        const endedAt = Date.now(), waitMs = activeWrite.startedAt - job.queuedAt,
          runMs = endedAt - activeWrite.startedAt;
        tally(workerStats.jobs, job.label, runMs);
        if (waitMs >= 3000 || runMs >= 3000) {
          slowWrites.push({ label: job.label, waitMs, runMs, stored: activeWrite.stored || 0, at: endedAt });
          if (slowWrites.length > 12) slowWrites.shift();
        }
        activeWrite = null;
      }
    }
  })().finally(() => {
    writeQueueRunning = false;
    if (interactiveWriteQueue.length || normalWriteQueue.length) {
      drainWriteQueue();
    }
  });
}

function enqueueWrite(operation, options = {}) {
  const priority = options.priority === "interactive"
    ? interactiveWriteQueue
    : normalWriteQueue;
  // Unlabeled writes are named after their caller so slow-write diagnostics show the source.
  const label = String(options.label || callerLabel());
  const promise = new Promise((resolve, reject) => {
    priority.push({
      operation,
      resolve,
      reject,
      label,
      queuedAt: Date.now()
    });
  });
  drainWriteQueue();
  return promise;
}

function callerLabel() {
  const lines = String(new Error().stack || "").split("\n");
  const at = lines.findIndex(line => /\benqueueWrite\b/.test(line));
  const frame = at >= 0 ? lines[at + 1] || "" : "";
  // Anonymous callers have no name; their file:line still identifies them.
  const name = frame.match(/at (?:async )?([\w$.<>]+) \(/)?.[1];
  const line = frame.match(/\/([\w.-]+\.js):(\d+):\d+\)?\s*$/);
  return `bg:${name || "anon"}${line ? `@${line[1]}:${line[2]}` : ""}`;
}

function writeQueueStatus() {
  return {
    active: activeWrite
      ? {
          ...activeWrite,
          ageMs: Date.now() - activeWrite.startedAt
        }
      : null,
    interactivePending: interactiveWriteQueue.length,
    normalPending: normalWriteQueue.length,
    slow: slowWrites.slice(),
    stats: workerStats
  };
}

function isChatGptUrl(url = "") {
  return /^https:\/\/(chatgpt\.com|chat\.openai\.com|claude\.ai)\//.test(url);
}
function conversationIdFromUrl(url = "") {
  return webConversationId(url);
}

function usablePageTitle(value) {
  const title = cleanText(value);
  if (
    !title ||
    title === "ChatGPT" ||
    title === "Claude" ||
    title === "请稍候…" ||
    title === "Just a moment..."
  ) {
    return "";
  }
  return title;
}

function legacyNodeToMessage(node, order) {
  if (!node?.source?.messageId) {
    return null;
  }
  return {
    id: node.source.messageId,
    source: {
      conversationId: node.source.conversationId || null,
      conversationUrl: node.source.conversationUrl || "",
      messageId: node.source.messageId,
      role: node.source.role || "unknown",
      text: String(node.source.text || ""),
      parentId: node.source.parentId || null,
      locator: node.source.locator || null,
      capturedAt: node.source.capturedAt || Date.now()
    },
    auto: {
      order: Number.isFinite(node.auto?.order) ? node.auto.order : order,
      streaming: Boolean(node.auto?.streaming),
      updatedAt: node.auto?.updatedAt || Date.now()
    }
  };
}

async function migrateLegacyGraph() {
  const legacyStored = await readLocal(LEGACY_INDEX_KEY);
  const legacyIndex = legacyStored[LEGACY_INDEX_KEY];
  if (!legacyIndex?.sessionIds?.length) {
    const graph = emptyGraph();
    await writeLocal({ [GRAPH_KEY]: graph });
    return graph;
  }

  const graph = emptyGraph();
  graph.tabToConversation = { ...(legacyIndex.tabToSession || {}) };
  graph.conversationIds = [...legacyIndex.sessionIds];
  const sessionKeys = legacyIndex.sessionIds.map(legacySessionKey);
  const sessions = await readLocal(sessionKeys);
  const writes = { [GRAPH_KEY]: graph };

  for (const sessionId of legacyIndex.sessionIds) {
    const legacy = sessions[legacySessionKey(sessionId)];
    const evidence = emptyEvidence(sessionId);
    evidence.source = {
      ...evidence.source,
      ...(legacy?.source || {})
    };
    evidence.auto = {
      ...evidence.auto,
      ...(legacy?.auto || {})
    };
    evidence.openTabs = { ...(legacy?.openTabs || {}) };

    const legacyNodes = Object.values(legacy?.nodes || {}).sort(
      (a, b) => (a.auto?.order || 0) - (b.auto?.order || 0)
    );
    legacyNodes.forEach((node, order) => {
      const message = legacyNodeToMessage(node, order);
      if (!message) return;
      evidence.messages[message.id] = message;
      evidence.nextOrder = Math.max(evidence.nextOrder, order + 1);
    });

    const completed = Object.values(evidence.messages)
      .filter((message) => !message.auto.streaming)
      .sort((a, b) => a.auto.order - b.auto.order);
    completed.slice(0, -2).forEach((message) => {
      evidence.semantic.processedSignatures[message.id] =
        messageSignature(message);
    });
    writes[evidenceStorageKey(sessionId)] = evidence;
  }

  await writeLocal(writes);
  await chrome.storage.local.remove([LEGACY_INDEX_KEY, ...sessionKeys]);
  return graph;
}

async function initializeGraph() {
  const stored = await readLocal(GRAPH_KEY);
  if (stored[GRAPH_KEY]) {
    const graph = normalizeGraph(stored[GRAPH_KEY]);
    const raw = await chrome.storage.local.get(GRAPH_KEY);
    if (raw[GRAPH_KEY]?.agentSessionsStorageVersion !== 1) await writeLocal({ [GRAPH_KEY]: graph });
    const contexts = await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] });
    if (contexts.length) await chrome.runtime.sendMessage({ type: "SG_OFFSCREEN_OWNER", owner: semanticOwner }).catch(() => {});
    if (recoverSemanticState(graph)) {
      await writeLocal({ [GRAPH_KEY]: graph });
      queueMicrotask(() => runAllPendingSemantic().catch(console.error));
    }
    if (refreshReorganizationBudget(graph.reorganization)) {
      await writeLocal({ [GRAPH_KEY]: graph });
    }
    const reorganizationDelay = reorganizationRetryDelay(graph.reorganization);
    if (reorganizationDelay !== null) await scheduleReorganizationRetry(Math.max(1200, reorganizationDelay));
    if (priorityRetryDue(graph)) {
      await writeLocal({ [GRAPH_KEY]: graph });
      queueMicrotask(() => schedulePriorityReview(500));
    }
    return graph;
  }
  return migrateLegacyGraph();
}

async function loadGraph() {
  if (!graphInitPromise) {
    graphInitPromise = initializeGraph().catch((error) => {
      graphInitPromise = null;
      throw error;
    });
  }
  return await graphInitPromise;
}

async function reloadGraph(mode) {
  return mode === "runtime" ? graphMemory.rootDraft() : graphMemory.read();
}

async function loadEvidence(conversationId) {
  const key = evidenceStorageKey(conversationId);
  const stored = await readLocal(key);
  return normalizeEvidence(stored[key], conversationId);
}

function mergeEvidence(oldEvidence, newEvidence, newId) {
  const merged = normalizeEvidence(newEvidence, newId);
  const oldValue = normalizeEvidence(oldEvidence, oldEvidence.id);
  merged.source = {
    ...oldValue.source,
    ...merged.source,
    conversationId: newId
  };
  merged.auto = { ...oldValue.auto, ...merged.auto };
  merged.openTabs = { ...oldValue.openTabs, ...merged.openTabs };
  merged.messages = { ...oldValue.messages, ...merged.messages };
  merged.semantic.processedSignatures = {
    ...oldValue.semantic.processedSignatures,
    ...merged.semantic.processedSignatures
  };
  merged.nextOrder = Math.max(oldValue.nextOrder, merged.nextOrder);
  return merged;
}

async function resolveEvidence(graph, tabId, payload) {
  const previousId = graph.tabToConversation[String(tabId)] || null;
  const requestedId = payload.conversationId || previousId || `tab-${tabId}`;
  const removals = [];
  let evidence = await loadEvidence(requestedId);

  if (previousId && previousId !== requestedId) {
    const oldEvidence = await loadEvidence(previousId);
    evidence = mergeEvidence(oldEvidence, evidence, requestedId);
    graph.conversationIds = graph.conversationIds.filter(
      (id) => id !== previousId
    );
    if (graph.bindings[previousId] && !graph.bindings[requestedId]) {
      graph.bindings[requestedId] = graph.bindings[previousId];
    }
    delete graph.bindings[previousId];
    removals.push(evidenceStorageKey(previousId));
  }

  graph.tabToConversation[String(tabId)] = requestedId;
  if (!graph.conversationIds.includes(requestedId)) {
    graph.conversationIds.push(requestedId);
  }

  return { evidence, conversationId: requestedId, removals };
}

function upsertMessages(evidence, messages, isSnapshot) {
  const wasEmpty = Object.keys(evidence.messages).length === 0;
  const changedIds = new Set();

  for (const message of messages) {
    if (!message?.id || !message.role) {
      continue;
    }

    const existing = evidence.messages[message.id];
    if (prunedMessageUnchanged(existing, message)) continue;
    const record = existing || {
      id: message.id,
      source: {},
      auto: { order: evidence.nextOrder++ }
    };
    const before = existing ? messageSignature(existing) : "";
    record.source = {
      conversationId: evidence.source.conversationId,
      conversationUrl: message.url || evidence.source.url,
      messageId: message.id,
      role: message.role,
      text: String(message.text || ""),
      parentId: message.parentId || null,
      locator: message.locator || null,
      capturedAt: message.capturedAt || Date.now()
    };
    record.auto = {
      ...record.auto,
      streaming: Boolean(message.streaming),
      updatedAt: Date.now()
    };
    delete record.auto.prunedSignature;
    delete record.auto.prunedAt;
    evidence.messages[message.id] = record;
    if (before !== messageSignature(record)) {
      changedIds.add(message.id);
    }
  }

  const ordered = Object.values(evidence.messages).sort(
    (a, b) => a.auto.order - b.auto.order
  );

  if (isSnapshot && wasEmpty) {
    ordered.slice(0, -2).forEach((message) => {
      evidence.semantic.processedSignatures[message.id] =
        messageSignature(message);
      changedIds.delete(message.id);
    });
    ordered.slice(-2).forEach((message) => changedIds.add(message.id));
  } else if (isSnapshot) {
    ordered
      .filter(
        (message) =>
          !signatureMatches(evidence.semantic.processedSignatures[message.id], message)
      )
      .slice(-4)
      .forEach((message) => changedIds.add(message.id));
  }

  evidence.auto.updatedAt = Date.now();
  return [...changedIds]
    .map((id) => evidence.messages[id])
    .filter(Boolean);
}

function semanticDelay(changedMessages) {
  if (
    changedMessages.some(
      (message) =>
        message.source.role === "assistant" && !message.auto.streaming
    )
  ) {
    return 900;
  }
  if (
    changedMessages.some(
      (message) => message.source.role === "user" && !message.auto.streaming
    )
  ) {
    return 1600;
  }
  return 3600;
}

function scheduleSemantic(conversationId, delay) {
  void chrome.alarms.create(`ctg-semantic:${conversationId}`, { when: Date.now() + Math.max(1000, delay) });
  clearTimeout(semanticTimers.get(conversationId));
  const timer = setTimeout(() => {
    semanticTimers.delete(conversationId);
    runSemanticParse(conversationId).catch(console.error);
  }, delay);
  semanticTimers.set(conversationId, timer);
}

function scheduleInboxSemantic(delay) {
  clearTimeout(semanticTimers.get(INBOX_CONVERSATION_ID));
  const timer = setTimeout(() => {
    semanticTimers.delete(INBOX_CONVERSATION_ID);
    runInboxSemantic().catch(console.error);
  }, delay);
  semanticTimers.set(INBOX_CONVERSATION_ID, timer);
}

async function handleContentUpdate(payload, sender, messageType) {
  const tabId = sender.tab?.id;
  if (!Number.isInteger(tabId)) {
    throw new Error("缺少来源标签页");
  }

  return enqueueWrite(async () => {
    // A queued visibility/meta message may arrive after removal/navigation.
    // Never let its captured sender metadata resurrect the old open marker.
    const liveTab = await chrome.tabs.get(tabId).catch(() => null);
    if (!liveTab || isDormantTab(liveTab) ||
        liveConversationId(liveTab) !== (payload.conversationId || null)) {
      return { ok: true, ignored: true };
    }
    const graph = await reloadGraph();
    const openBefore = openConversationIds(graph);
    const previousId = graph.tabToConversation[String(tabId)] || null;
    const requestedId =
      typeof payload.conversationId === "string" && payload.conversationId.length
        ? payload.conversationId
        : null;
    const hadConversation = requestedId && graph.conversationIds.includes(requestedId);
    let detachedEvidence = null;

    if (
      previousId &&
      (!requestedId ||
        (previousId !== requestedId && !previousId.startsWith("tab-")))
    ) {
      detachedEvidence = await detachTabFromConversation(
        graph,
        tabId,
        previousId
      );
    }

    if (!requestedId) {
      if (!detachedEvidence) {
        return { ok: true, conversationId: null };
      }
      const writes = { [GRAPH_KEY]: graph };
      if (detachedEvidence) {
        writes[evidenceStorageKey(previousId)] = detachedEvidence;
      }
      await writeLocal(writes);
      graphInitPromise = Promise.resolve(graph);
      const openAfter = openConversationIds(graph);
      if (
        openBefore.size !== openAfter.size ||
        [...openBefore].some((id) => !openAfter.has(id))
      ) {
        schedulePriorityReview(80);
      }
      if (detachedEvidence) notifyStateChanged(previousId);
      return { ok: true, conversationId: null };
    }

    const { evidence, conversationId, removals } = await resolveEvidence(
      graph,
      tabId,
      payload
    );
    const now = Date.now();
    const pageTitle = usablePageTitle(payload.title);

    evidence.source = {
      ...evidence.source,
      conversationId: payload.conversationId || evidence.source.conversationId,
      url: payload.url || sender.tab?.url || evidence.source.url,
      title: pageTitle || evidence.source.title,
      lastSeen: now
    };
    evidence.auto = {
      ...evidence.auto,
      title:
        pageTitle ||
        evidence.auto.title ||
        evidence.source.title ||
        "未命名会话",
      updatedAt: now
    };
    evidence.openTabs[String(tabId)] = {
      tabId,
      url: payload.url || sender.tab?.url || "",
      title: pageTitle || evidence.auto.title || sender.tab?.title || "",
      lastSeen: now,
      visible: payload.visible !== false
    };

    const replyChanged = recordReplyChecks(graph, evidence, Array.isArray(payload.messages) ? payload.messages : [],
      messageType === "SG_SESSION_SNAPSHOT" && payload.baseline !== false);
    const changedMessages = upsertMessages(
      evidence,
      Array.isArray(payload.messages) ? payload.messages : [],
      messageType === "SG_SESSION_SNAPSHOT"
    );
    const completedCountChanged = recordCompletedAssistantReplies(graph, conversationId, changedMessages);

    await syncAutoCollapse(graph, conversationId, false);

    if (!pageTitle && evidence.auto.title === "未命名会话") {
      const firstUser = Object.values(evidence.messages)
        .filter((message) => message.source.role === "user")
        .sort((a, b) => a.auto.order - b.auto.order)[0];
      if (firstUser) {
        const text = cleanText(firstUser.source.text);
        evidence.auto.title =
          text.length > 72 ? `${text.slice(0, 72)}…` : text;
      }
    }

    const graphChanged = !hadConversation || previousId !== conversationId ||
      replyChanged || completedCountChanged;
    const writes = { [evidenceStorageKey(conversationId)]: evidence };
    if (graphChanged) writes[GRAPH_KEY] = graph;
    if (detachedEvidence) {
      writes[evidenceStorageKey(previousId)] = detachedEvidence;
    }
    await writeLocal(writes);
    if (graphChanged) graphInitPromise = Promise.resolve(graph);
    keepAwake.noteMessages(conversationId, payload.messages);
    if (replyChanged) keepAwake.schedule();
    if (removals.length) {
      await chrome.storage.local.remove(removals);
    }

    const openAfter = openConversationIds(graph);
    if (
      openBefore.size !== openAfter.size ||
      [...openBefore].some((id) => !openAfter.has(id))
    ) {
      schedulePriorityReview(80);
    }
    if (changedMessages.length) {
      scheduleSemantic(
        conversationId,
        semanticDelay(changedMessages)
      );
    }
    if (completedCountChanged && graph.reorganization.pendingThreshold)
      void scheduleReorganizationRetry(1400);
    if (graphChanged) notifyStateChanged(conversationId);
    return { ok: true, conversationId };
  }, { label: "content-update" });
}

function nodeView(node) {
  return {
    id: node.id,
    type: effectiveType(node),
    title: effectiveTitle(node),
    summary: effectiveSummary(node),
    status: effectiveStatus(node),
    parent_id: effectiveParentId(node) || "",
    resume: node.auto?.resume || null,
    user_locked: Boolean(node.user?.locked),
    user_locked_fields: Object.keys(node.user?.lockedFields || {}),
    user_structure_fields: Object.keys(node.user || {}).filter(key =>
      ["parentId", "order", "title", "summary", "type", "status", "priority", "priorityRank"].includes(key)),
    accepted: node.user?.accepted === true,
    evidence_count: modelMessageRefs(effectiveMessageRefs(node)).length
  };
}

function openConversationIds(graph) {
  return openSourceConversationIds(graph, { dormant: true });
}

function subtreeIds(graph, rootId) {
  const childrenOf = new Map();
  for (const node of Object.values(graph.nodes)) {
    if (isNodeHidden(node)) continue;
    const parentId = effectiveParentId(node);
    if (!parentId || parentId === node.id) continue;
    if (!childrenOf.has(parentId)) childrenOf.set(parentId, []);
    childrenOf.get(parentId).push(node.id);
  }
  const ids = new Set([rootId]);
  const stack = [rootId];
  while (stack.length) {
    const id = stack.pop();
    for (const childId of childrenOf.get(id) || []) {
      if (!ids.has(childId)) {
        ids.add(childId);
        stack.push(childId);
      }
    }
  }
  return ids;
}

function buildLocalGraph(graph, conversationId, findingIds = []) {
  const binding = graph.bindings[conversationId] || {};
  const active = Object.values(graph.nodes)
    .filter(node => isNodeInActiveTaskScope(graph, node)).map(nodeView);
  // A conversation already bound to a live Task only sends that Task's branch
  // (plus its ancestors). An unbound one still needs the titles of every active
  // Task to reuse one instead of creating a duplicate.
  const bound = Boolean(binding.taskId) && active.some(node => node.id === binding.taskId);
  const nodes = inboxContextNodes(active,
    [binding.taskId, binding.branchId, ...findingIds].filter(Boolean), 160, { catalog: !bound });
  const included = new Set(nodes.map(node => node.id));

  return {
    scope: bound ? "task_branch" : "task_catalog",
    now: activeContextReferences(graph, graph.now),
    focus_node_id:
      [graph.view?.userFocusNodeId, graph.view?.autoFocusNodeId]
        .find((id) => included.has(id)) || "",
    binding: activeContextReferences(graph, binding),
    closed_tasks: bound ? [] : Object.values(graph.nodes)
      .filter(node => effectiveType(node) === "Task" && !isNodeHidden(node) &&
        !isNodeInActiveTaskScope(graph, node))
      .sort((a, b) => Number(b.auto?.updatedAt || 0) - Number(a.auto?.updatedAt || 0))
      .slice(0, 30)
      .map(node => ({ id: node.id, title: effectiveTitle(node),
        status: effectiveStatus(node), accepted: Boolean(node.user?.accepted) })),
    nodes,
    edges: contextEdges(Object.values(graph.edges), nodes)
      .map((edge) => ({
        from: edge.from,
        to: edge.to,
        type: edge.type
      }))
  };
}

function pendingMessages(evidence) {
  return pendingContentMessages(evidence);
}

function inboxSignature(item) {
  return String(item.text || "");
}

function pendingInboxItems(inbox) {
  return inbox.items.filter(
    (item) =>
      cleanText(item.text) &&
      item.processedSignature !== inboxSignature(item)
  );
}

// Copy a user-chosen Inbox priority onto the Task the semantic pass created for
// that entry. It is a synchronous graph edit, so it can run inside a write step.
function applyInboxPriorities(graph, items) {
  const priorities = new Map(
    (items || [])
      .filter((item) => normalizeInboxPriority(item.priority))
      .map((item) => [String(item.id), normalizeInboxPriority(item.priority)])
  );
  if (!priorities.size) return;
  for (const node of Object.values(graph.nodes)) {
    if (effectiveType(node) !== "Task") continue;
    for (const ref of effectiveMessageRefs(node)) {
      if (ref.conversationId !== INBOX_CONVERSATION_ID) continue;
      const priority = priorities.get(String(ref.messageId));
      if (!priority) continue;
      if (normalizeUserPriority(node.user?.priority) === priority) continue;
      patchUserNode(graph, node.id, { priority });
    }
  }
  recomputePriorityOrder(graph);
}

function semanticInput(graph, evidence, messages, chunks = null) {
  const localGraph = buildLocalGraph(graph, evidence.id,
    (chunks || []).flatMap(part => (part.previous_findings || []).map(fact => fact.node_id)));
  // Stable context first, new text last: Vertex only discounts a repeated
  // prefix, and new_messages differs on every call.
  return boundSemanticInput({
    instruction: "Return one small incremental Cognitive Task Graph patch.",
    local_graph: localGraph,
    conversation: {
      id: evidence.id,
      title: evidence.auto.title,
      url: evidence.source.url,
      current_binding: localGraph.binding
    },
    new_messages: chunks ? chunks.map(({ signature, ...part }) => part) : messages.map((message) => ({
      id: message.id,
      role: message.source.role,
      text: String(message.source.text || "")
    }))
  });
}

function inboxSemanticInput(graph, items) {
  const existingTasks = new Map(items.map(item => [
    item.id, inboxTaskNodes(graph, item.id).map(node => node.id),
  ]));
  const nodes = inboxContextNodes(Object.values(graph.nodes)
    .filter((node) => isNodeInActiveTaskScope(graph, node))
    .map(nodeView), [...existingTasks.values()].flat());
  const nodeIds = new Set(nodes.map((node) => node.id));
  return boundSemanticInput({
    instruction:
      "Integrate these Inbox entries into the global Cognitive Task Graph. Each entry includes existing_task_ids; update/reuse those Task identities instead of duplicating them. Preserve accepted, completed and excluded states and all manual structure. Create branch nodes only when needed.",
    conversation: {
      id: INBOX_CONVERSATION_ID,
      title: "Inbox",
      url: "",
      current_binding: null
    },
    local_graph: {
      now: activeContextReferences(graph, graph.now),
      focus_node_id:
        [graph.view?.userFocusNodeId, graph.view?.autoFocusNodeId]
          .find((id) => nodeIds.has(id)) || "",
      binding: {},
      nodes,
      edges: contextEdges(Object.values(graph.edges), nodes)
        .map((edge) => ({
          from: edge.from,
          to: edge.to,
          type: edge.type
        }))
    },
    // Last: it is the only part that changes between Inbox calls.
    new_messages: items.map((item) => ({
      id: item.id,
      role: "user",
      // The user may have picked a priority while capturing. The Graph stores it
      // on the resulting Task itself, but the model should see it too.
      priority: normalizeInboxPriority(item.priority),
      existing_task_ids: existingTasks.get(item.id),
      text: String(item.text || "").slice(0, 12000)
    }))
  });
}

async function ensureOffscreenDocument() {
  const documentUrl = chrome.runtime.getURL("offscreen.html");
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ["OFFSCREEN_DOCUMENT"],
    documentUrls: [documentUrl]
  });
  if (contexts.length) {
    return;
  }

  if (!offscreenPromise) {
    offscreenPromise = chrome.offscreen
      .createDocument({
        url: "offscreen.html",
        reasons: ["WORKERS"],
        justification: "运行语义模型，并由 Worker 独立同步本机 Agent 状态"
      })
      .finally(() => {
        offscreenPromise = null;
      });
  }
  await offscreenPromise;
}

// The fast pass may fall back to Vertex through the paired 8767 relay; the
// pairing token stays out of the saved model settings.
async function fastPassBackup(mode) {
  if (mode === "reorganization") return null;
  const cfg = (await readLocal("ctg:focusflow:v1"))["ctg:focusflow:v1"];
  if (!cfg?.token || cfg.focusflowSyncDisabled) return null;
  return { headers: { "X-Session-Graph-Token": cfg.token } };
}

// Fast-lane rest mirror (the breaker itself lives in semantic-adapter.js inside
// offscreen). While the lane rests, content/inbox/priority runs return before
// their "analyzing" write and before any failure write; their messages stay
// pending and one wake alarm restarts them when the rest ends.
const FAST_LANE_REST_KEY = "ctg:fast-lane-rest-until";
const FAST_LANE_WAKE_ALARM = "ctg-fast-lane-wake";
let fastLaneRestUntil = null;
async function fastLaneResting() {
  if (fastLaneRestUntil === null) {
    const stored = await chrome.storage.session?.get(FAST_LANE_REST_KEY).catch(() => ({}));
    fastLaneRestUntil = Number(stored?.[FAST_LANE_REST_KEY]) || 0;
  }
  return fastLaneRestUntil > Date.now();
}
function noteFastLaneRest(until) {
  until = Number(until) || 0;
  if (until <= Date.now() || until === fastLaneRestUntil) return;
  fastLaneRestUntil = until;
  void chrome.storage.session?.set({ [FAST_LANE_REST_KEY]: until }).catch(() => {});
  void chrome.alarms.create(FAST_LANE_WAKE_ALARM, { when: until + 5000 });
}
function deferForFastLane(conversationId) {
  if (conversationId) void chrome.alarms.create(`ctg-semantic:${conversationId}`,
    { when: fastLaneRestUntil + 5000 + Math.floor(Math.random() * 30000) });
  else void chrome.alarms.create(FAST_LANE_WAKE_ALARM, { when: fastLaneRestUntil + 5000 });
}
chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name !== FAST_LANE_WAKE_ALARM) return;
  fastLaneRestUntil = 0;
  scheduleInboxSemantic(1000);
  schedulePriorityReview(3000);
});

async function requestModelAnalysis(input, mode = "incremental") {
  if (mode !== "reorganization" && await fastLaneResting()) {
    const error = new Error(`快速整理通道暂停中，${new Date(fastLaneRestUntil).toLocaleTimeString()} 后自动重试`);
    error.code = "MODEL_LANE_RESTING";
    error.retryable = true;
    error.restUntil = fastLaneRestUntil;
    error.mode = mode;
    throw error;
  }
  const requestId = crypto.randomUUID();
  let settings;
  const response = await withModelDeadline(async () => {
    await ensureOffscreenDocument();
    settings = await semanticAdapter.getSettings();
    const backup = await fastPassBackup(mode).catch(() => null);
    return chrome.runtime.sendMessage({
      type: "SG_OFFSCREEN_ANALYZE",
      payload: { mode, input, settings: backup ? { ...settings, backup } : settings, requestId, owner: semanticOwner }
    });
  }, 16 * 60 * 1000, () => {
    void chrome.runtime.sendMessage({ type: "SG_OFFSCREEN_CANCEL", requestId }).catch(() => {});
  });
  if (!response?.ok) {
    const error = new Error(response?.error || "模型分析失败");
    error.code = response?.code || "MODEL_ERROR";
    error.model = response?.model || "";
    error.provider = settings.provider;
    error.mode = mode;
    error.timing = response?.timing;
    error.retryable = response?.retryable;
    error.status = response?.status;
    error.restUntil = Number(response?.restUntil) || 0;
    if (mode !== "reorganization") noteFastLaneRest(error.restUntil);
    throw error;
  }
  return {
    patch: response.patch,
    usage: response.usage || {},
    provider: response.provider || "",
    model: response.model || "",
    mode,
    timing: response.timing,
  };
}

async function requestSemanticPatch(input) {
  return requestModelAnalysis(input, "incremental");
}

async function requestPriorityReview(input) {
  return requestModelAnalysis(input, "priority");
}

async function requestReorganization(input) {
  return requestModelAnalysis(input, "reorganization");
}
let priorityRecoveryPromise;
async function loadPrioritySettings() {
  priorityRecoveryPromise ||= recoverReplacedPreference().catch(error => {
    console.warn("优先级恢复未完成", error.message);
  });
  await priorityRecoveryPromise;
  const stored = await readLocal(PRIORITY_SETTINGS_KEY);
  return normalizePrioritySettings(stored[PRIORITY_SETTINGS_KEY]);
}

function liveNode(graph, id) {
  const node = graph.nodes[id];
  return node && !isNodeHidden(node) ? node : null;
}

function activeContextReferences(graph, context) {
  return Object.fromEntries(
    Object.entries(context).map(([field, value]) => [
      field,
      field.endsWith("Id") &&
      value &&
      graph.nodes[value] &&
      !isNodeInActiveTaskScope(graph, graph.nodes[value])
        ? null
        : value
    ])
  );
}

function collectOpenGraphIds(graph) {
  const included = new Set(
    [...openConversationNodeIds(graph)].filter((id) =>
      isNodeInActiveTaskScope(graph, graph.nodes[id])
    )
  );
  // Waiting work stays reviewable after its source closes.
  for (const node of Object.values(graph.nodes)) {
    if (!effectiveUserPriority(node) && !isUserKept(node) && !isNodeInWaitingScope(graph, node)) continue;
    if (!isNodeInActiveTaskScope(graph, node)) continue;
    included.add(node.id);
  }
  for (const id of [...included]) {
    let parent = graph.nodes[effectiveParentId(graph.nodes[id])];
    const seen = new Set([id]);
    while (parent && !seen.has(parent.id) && isNodeInActiveTaskScope(graph, parent)) {
      seen.add(parent.id);
      included.add(parent.id);
      parent = graph.nodes[effectiveParentId(parent)];
    }
  }
  return included;
}

function openTaskSnapshot(graph) {
  const tasks = priorityTaskIds(graph).map(id => graph.nodes[id]);
  const taskMeta = Object.fromEntries(batchTaskMetadata(graph, tasks).map(meta => [meta.id, meta]));
  return {
    taskIds: tasks.map((node) => node.id),
    taskMeta
  };
}

function openConversationSnapshot(graph) {
  const openIds = currentConversationIds(graph);
  return [...openIds].map((id) => ({
    id,
    ...(id === INBOX_CONVERSATION_ID ? {
      title: "Inbox", virtual_open: true, node_ids: [...inboxConversationNodeIds(graph)],
    } : {}),
    binding: graph.bindings[id]
      ? activeContextReferences(graph, graph.bindings[id])
      : null
  }));
}

function buildPriorityInput(graph, preferenceText, taskSnapshot) {
  return {
    mode: "priority_review",
    preference_text: withGoalChannels(preferenceText),
    open_conversations: openConversationSnapshot(graph),
    tasks: taskSnapshot.taskIds.map((id) => taskSnapshot.taskMeta[id]),
    previous_review: {
      ordered_task_ids: graph.priority?.orderedTaskIds || [],
      excluded_task_ids: graph.priority?.excludedTaskIds || [],
      items: graph.priority?.items || []
    },
    questions: graph.priority?.questions || []
  };
}

// focus: the Task ids this run reorganizes (null = every open Task). Cards of
// other open Tasks become context only, and those Task titles stay visible as
// move targets.
function buildRawReorganizationInput(graph, preferenceText, taskSnapshot, source_evidence = [], focus = null) {
  const included = collectOpenGraphIds(graph);
  const scoped = new Set(focus ? [...included].filter(id => {
    const owner = owningTaskId(graph, graph.nodes[id]);
    return owner ? focus.has(owner) : effectiveType(graph.nodes[id]) !== "Project";
  }) : included);
  const targets = new Set();
  if (focus) for (const id of priorityTaskIds(graph)) if (!focus.has(id)) { included.add(id); targets.add(id); }
  for (const edge of Object.values(graph.edges)) {
    if (scoped.has(edge.from) || scoped.has(edge.to)) {
      if (graph.nodes[edge.from]) included.add(edge.from);
      if (graph.nodes[edge.to]) included.add(edge.to);
    }
  }
  for (const id of [...included]) {
    let parent = effectiveParentId(graph.nodes[id]);
    const seen = new Set();
    while (parent && graph.nodes[parent] && !seen.has(parent)) {
      seen.add(parent); included.add(parent); parent = effectiveParentId(graph.nodes[parent]);
    }
  }
  const nodes = [...included]
    .map((id) => graph.nodes[id])
    .filter(Boolean)
    .map((node) => ({
      id: node.id,
      type: effectiveType(node),
      title: effectiveTitle(node),
      summary: effectiveSummary(node),
      status: effectiveStatus(node),
      ...(isNodeHidden(node) ? { hidden: true } : {}),
      ...(!scoped.has(node.id) || isManualDesktopTask(node) ? { context_only: true } : {}),
      ...(targets.has(node.id) ? { focus_target: true } : {}),
      parent_id: effectiveParentId(node) || "",
      order: effectiveOrder(node),
      user_locked: Boolean(node.user?.locked),
      user_accepted: Boolean(node.user?.accepted),
      user_locked_fields: Object.keys(node.user?.lockedFields || {}),
      user_structure_fields: Object.keys(node.user || {}).filter(key =>
        ["parentId", "order", "title", "summary", "type", "status", "priority", "priorityRank"].includes(key)),
      merge_source_protected: hasUserStructureOverride(node),
      created_at: node.source?.createdAt || 0,
      created_by: node.source?.createdBy || "",
      message_refs: modelMessageRefs(effectiveMessageRefs(node)).map((ref) => ({
        conversation_id: ref.conversationId,
        message_id: ref.messageId
      })),
    }));
  return activeReorganizationInput({
    mode: focus ? "focused_reorganization" : "full_reorganization",
    preference_text: withGoalChannels(preferenceText),
    open_conversations: openConversationSnapshot(graph),
    source_evidence,
    agent_states: Object.values(graph.agentSessions || {}).filter(s => s.open !== false)
      .map(s => ({ conversation_id: s.id, state: s.state, dormant: Boolean(s.dormant),
        source_error: s.sourceError || "" })),
    graph: {
      nodes,
      edges: Object.values(graph.edges)
        .filter((edge) => included.has(edge.from) && included.has(edge.to))
        .map((edge) => ({
          id: edge.id,
          from: edge.from,
          to: edge.to,
          type: edge.type,
          user_locked: Boolean(edge.user?.locked)
        }))
    },
    tasks: taskSnapshot.taskIds.map((id) => taskSnapshot.taskMeta[id]),
    previous_priority: {
      ordered_task_ids: graph.priority?.orderedTaskIds || [],
      excluded_task_ids: graph.priority?.excludedTaskIds || [],
      items: graph.priority?.items || {}
    }
  });
}

function buildReorganizationInput(graph, preferenceText, taskSnapshot, source_evidence = []) {
  return boundReorganizationInput(
    buildRawReorganizationInput(graph, preferenceText, taskSnapshot, source_evidence)
  );
}

let priorityRerunRequested = false;
let priorityPendingWrite = null;
function schedulePriorityReview(delay = 700) {
  if (priorityTimer || (priorityRunning && priorityRerunRequested)) return;
  priorityPendingWrite ??= enqueueWrite(async () => {
    const graph = await reloadGraph();
    if (graph.priority.reviewPending &&
        ["queued", "analyzing"].includes(graph.priority.status)) return;
    graph.priority.reviewPending = true;
    if (graph.priority.status !== "analyzing") graph.priority.status = "queued";
    await writeLocal({ [GRAPH_KEY]: graph });
    graphInitPromise = Promise.resolve(graph);
  }, { label: "priority-pending" }).catch(console.error).finally(() => { priorityPendingWrite = null; });
  if (priorityRunning) { priorityRerunRequested = true; return; }
  // A fixed batch window coalesces bursts without perpetual debounce starvation.
  if (priorityTimer) return;
  priorityTimer = setTimeout(() => {
    priorityTimer = null;
    runPriorityReview().catch(console.error);
  }, Math.max(1500, delay));
}

function scheduleReorganization(delay = 1200) {
  if (reorganizationRunning || reorganizationTimer) return;
  reorganizationTimer = setTimeout(() => {
    reorganizationTimer = null;
    runReorganization().catch(console.error);
  }, delay);
}

async function runPriorityReview() {
  if (priorityRunning) { priorityRerunRequested = true; return; }
  clearTimeout(priorityTimer);
  priorityTimer = null;
  if (await fastLaneResting()) { deferForFastLane(null); return; }
  priorityRunning = true;
  priorityRerunRequested = false;
  let metricStartedAt = null;
  try {
    const snapshot = await enqueueWrite(async () => {
      const graph = await reloadGraph();
      const tasks = openTaskSnapshot(graph);
      if (!tasks.taskIds.length) {
        graph.priority = {
          ...graph.priority,
          status: "idle",
          lastRunAt: Date.now(),
          lastError: "",
          orderedTaskIds: [],
          excludedTaskIds: [],
          reviewedTaskIds: [],
          items: graph.priority.items || {},
          reviewPending: false,
          changes: []
        };
        await writeLocal({ [GRAPH_KEY]: graph });
        graphInitPromise = Promise.resolve(graph);
        return null;
      }
      const settings = await loadPrioritySettings();
      await refreshGoalChannels();
      graph.priority.status = "analyzing";
      graph.priority.reviewPending = false;
      graph.priority.lastError = "";
      metricStartedAt = beginSemanticMetric(graph);
      await writeLocal({ [GRAPH_KEY]: graph });
      graphInitPromise = Promise.resolve(graph);
      const input = buildPriorityInput(graph, settings.preferenceText, tasks);
      return {
        input,
        taskIds: tasks.taskIds,
        preferenceText: settings.preferenceText
      };
    });
    if (!snapshot) return;

    const analysis = await requestPriorityReview(snapshot.input);
    await enqueueWrite(async () => {
      const graph = await reloadGraph();
      let updated = applyPriorityReview(graph, analysis.patch, {
        taskIds: snapshot.taskIds,
        preferenceText: snapshot.preferenceText,
        model: analysis.model
      });
      updated.priority.reviewPending = priorityRerunRequested;
      updated.priority.retryCount = 0;
      updated.priority.nextRetryAt = 0;
      finishSemanticMetric(updated, metricStartedAt, analysis);
      await writeLocal({ [GRAPH_KEY]: updated });
      graphInitPromise = Promise.resolve(updated);
    });
  } catch (error) {
    await enqueueWrite(async () => {
      const graph = await reloadGraph();
      graph.priority.status = "error";
      graph.priority.lastError = error.message || String(error);
      graph.priority.reviewPending = true;
      graph.priority.retryCount = Number(graph.priority.retryCount || 0) + 1;
      graph.priority.nextRetryAt = Date.now() + Math.min(120000, 30000 * 2 ** (graph.priority.retryCount - 1));
      finishSemanticMetric(graph, metricStartedAt, null, error);
      await writeLocal({ [GRAPH_KEY]: graph });
      graphInitPromise = Promise.resolve(graph);
    });
  } finally {
    priorityRunning = false;
    if (priorityRerunRequested) schedulePriorityReview(80);
  }
}

// Shrinks stored transcripts: compacts legacy full-text signatures and empties
// text of conversations closed for 7+ days (evidence-retention.js).
const EVIDENCE_RETENTION_ALARM = "ctg-evidence-retention";
let evidenceRetentionRunning = false;
async function runEvidenceRetention() {
  if (evidenceRetentionRunning) return { ok: true, status: "already_running" };
  evidenceRetentionRunning = true;
  const result = { ok: true, scanned: 0, compacted: 0, pruned: 0, messages: 0 };
  try {
    let graph = await reloadGraph(), ids;
    try {
      ids = (await chrome.storage.local.getKeys()).filter(key => key.startsWith(EVIDENCE_PREFIX))
        .map(key => key.slice(EVIDENCE_PREFIX.length));
    } catch {
      ids = [...new Set([...graph.conversationIds, ...Object.keys(graph.agentSessions || {})])];
    }
    for (const [index, id] of ids.entries()) {
      if (index && index % 50 === 0) graph = await reloadGraph();
      await enqueueWrite(async () => {
        const key = evidenceStorageKey(id), raw = (await chrome.storage.local.get(key))[key];
        if (!raw || typeof raw !== "object") return;
        result.scanned++;
        const compacted = compactEvidenceSignatures(raw);
        const evidence = normalizeEvidence(raw, id);
        const emptied = evidencePrunable(graph, evidence) ? pruneEvidenceText(evidence) : 0;
        if (!compacted && !emptied) return;
        if (compacted) result.compacted++;
        if (emptied) { result.pruned++; result.messages += emptied; }
        await writeLocal({ [key]: evidence });
      }, { label: "evidence-retention" });
      await new Promise(resolve => setTimeout(resolve, 30));
    }
    await chrome.storage.local.set({ "ctg:evidence-retention:last": { ...result, at: Date.now() } });
    return result;
  } finally {
    evidenceRetentionRunning = false;
  }
}
// Created once; a worker restart must not re-arm it (that would rescan every few minutes).
void chrome.alarms.get(EVIDENCE_RETENTION_ALARM).then(alarm => alarm ||
  chrome.alarms.create(EVIDENCE_RETENTION_ALARM, { delayInMinutes: 2, periodInMinutes: 720 })).catch(console.error);
chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === EVIDENCE_RETENTION_ALARM) void runEvidenceRetention().catch(console.error);
});

chrome.alarms.create("ctg-inbox-auto-route", { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name !== "ctg-inbox-auto-route") return;
  void (async () => {
    const graph = await reloadGraph();
    if (!priorityRunning && priorityRetryDue(graph))
      schedulePriorityReview(50);
  })().catch(console.error);
});

async function runReorganization({ force = false } = {}) {
  if (reorganizationRunning) {
    return { ok: true, status: "already_running" };
  }
  reorganizationRunning = true;
  let snapshot = null;
  let completion = null;
  try {
    if (force) await retryFailedContent();
    snapshot = await enqueueWrite(async () => {
      const graph = await reloadGraph("runtime");
      const newThreshold = scheduleReplyThreshold(graph.reorganization);
      if (refreshReorganizationBudget(graph.reorganization) || newThreshold) {
        await writeGraphRuntime({ [GRAPH_KEY]: graph });
        graphInitPromise = Promise.resolve(graph);
      }
      const scheduledThreshold = Number(
        graph.reorganization?.pendingThreshold || 0
      );
      const lastCompletedThreshold = Number(
        graph.reorganization?.lastCompletedThreshold || 0
      );
      const threshold =
        scheduledThreshold > lastCompletedThreshold ? scheduledThreshold : 0;
      const historyPending = Boolean(graph.reorganization.historyPending);
      if (!force && !threshold && !historyPending) return null;
      const agentEvidence = [];
      const agentSettings = (await readLocal(AGENT_SETTINGS_KEY))[AGENT_SETTINGS_KEY] || {};
      const blocked = { content_failed: 0, content_paused: 0, content_pending: 0 };
      for (const session of Object.values(graph.agentSessions || {})) {
        if (session.open === false) continue;
        const evidence = await loadEvidence(session.id);
        if (evidence.semantic.contentVersion && (pendingMessages(evidence).length ||
            ((!evidence.auto.agentInitialComplete || evidence.auto.agentScanComplete === false) && !session.sourceError))) {
          const reason = session.sourceError || evidence.semantic.retryable === false ||
              Number(evidence.semantic.retryCount || 0) >= 3 ? "content_failed" :
            (agentSettings.enabled === false || agentSettings.semanticNew === false) &&
              !evidence.semantic.manualRequested ? "content_paused" : "content_pending";
          blocked[reason]++;
          if (reason === "content_pending") scheduleSemantic(session.id, 50);
        }
        agentEvidence.push(evidence);
      }
      // Unparsed text never holds a run back: it goes in with what is parsed now
      // and the newer text joins the next quick organize. A paused or failed
      // source only holds back automatic runs; a click always runs.
      const blockedReason = force ? "" :
        ["content_failed", "content_paused"].find(reason => blocked[reason]);
      if (blockedReason) {
        Object.assign(graph.reorganization, {
          status: blockedReason === "content_failed" ? "blocked" : blockedReason === "content_paused" ? "paused" : "waiting_content",
          startedAt: null, blockedReason, blockedSources: blocked[blockedReason],
          lastError: "", historyPending: true,
        });
        await writeGraphRuntime({ [GRAPH_KEY]: graph });
        graphInitPromise = Promise.resolve(graph);
        notifyStateChanged(null);
        return { skipReason: blockedReason, ...(blockedReason === "content_pending" ? { retryDelay: 10000 } : {}) };
      }
      if (!force) {
        const retryDelay = reorganizationRetryDelay(graph.reorganization);
        if (retryDelay === null) return { skipReason: "retry_limit" };
        if (retryDelay > 0) return { skipReason: "retry_backoff", retryDelay };
      } else {
        graph.reorganization.retryCount = 0;
        graph.reorganization.nextRetryAt = 0;
        graph.reorganization.retryable = true;
      }

      const tasks = openTaskSnapshot(graph);
      if (!tasks.taskIds.length) {
        if (force) {
          graph.reorganization.status = "complete";
          graph.reorganization.startedAt = null;
          graph.reorganization.lastRunAt = Date.now();
          graph.reorganization.lastError = "";
          await writeGraphRuntime({ [GRAPH_KEY]: graph });
          graphInitPromise = Promise.resolve(graph);
          notifyStateChanged(null);
        }
        return { skipReason: "no_nodes" };
      }
      // Between full runs, only Tasks whose cards or messages changed go to Sol.
      const state = graph.reorganization;
      const looseIds = [...collectOpenGraphIds(graph)].filter(id =>
        !owningTaskId(graph, graph.nodes[id]) && effectiveType(graph.nodes[id]) !== "Project");
      const signatures = taskSignatures(graph, tasks.taskIds, looseIds);
      // Without a baseline there is nothing to compare against: see everything.
      const firstRun = !state.taskSignatures;
      seedReorganizationScope(state, signatures);
      const full = force || firstRun || fullReorganizationDue(state) > 0;
      const changed = new Set(full ? [] : changedTaskIds(state.taskSignatures, signatures));
      const focus = full ? null : new Set(tasks.taskIds.filter(id => changed.has(id)));
      if (focus && !focus.size && !changed.has(LOOSE_SCOPE)) {
        const pending = Number(state.pendingThreshold || 0);
        Object.assign(state, { status: "complete", startedAt: null, historyPending: false,
          pendingThreshold: threshold && pending === threshold ? 0 : pending,
          lastCompletedThreshold: Math.max(Number(state.lastCompletedThreshold || 0), threshold),
          lastRunAt: Date.now(), lastError: "", lastScope: "none", retryCount: 0, nextRetryAt: 0, retryable: true });
        await writeGraphRuntime({ [GRAPH_KEY]: graph });
        graphInitPromise = Promise.resolve(graph);
        notifyStateChanged(null);
        return { skipReason: "no_changes" };
      }
      const runTasks = full ? tasks : { taskIds: tasks.taskIds.filter(id => focus.has(id)), taskMeta: tasks.taskMeta };
      const settings = await loadPrioritySettings();
      await refreshGoalChannels();
      const rawInput = buildRawReorganizationInput(graph, settings.preferenceText, runTasks,
        agentEvidence.flatMap(sourceEvidence), focus);
      const inputs = partitionReorganizationInput(rawInput);
      // A focused run only reshapes its Tasks; the regular priority review
      // re-ranks all open Tasks afterwards.
      const plannedReviews = full ? finalReorganizationReviewInputs(rawInput, inputs.length) : [];
      const plannedCount = inputs.length + plannedReviews.length + (full ? 1 : 0);
      for (const input of inputs) input.batch.count = plannedCount;
      const scope = { nodeIds: rawInput.graph.nodes.map(n => n.id), edgeIds: rawInput.graph.edges.map(e => e.id) };
      const version = reorganizationVersion(graph, settings.preferenceText, scope);
      graph.reorganization.status = "analyzing";
      graph.reorganization.blockedReason = "";
      graph.reorganization.blockedSources = 0;
      graph.reorganization.startedAt = Date.now();
      graph.reorganization.lastError = "";
      graph.reorganization.historyPending = true;
      graph.reorganization.batchCount = plannedCount;
      graph.reorganization.failedBatch = 0;
      graph.reorganization.currentBatch = 0;
      graph.reorganization.currentScope = full ? "full" : "focused";
      graph.reorganization.currentScopeTasks = runTasks.taskIds.length;
      await writeGraphRuntime({ [GRAPH_KEY]: graph });
      graphInitPromise = Promise.resolve(graph);
      notifyStateChanged(null);
      return {
        threshold,
        historyPending,
        full,
        fullThreshold: Math.floor(Number(state.replyCount || 0) / REORGANIZATION_FULL_INTERVAL) * REORGANIZATION_FULL_INTERVAL,
        frozenIds: new Set(rawInput.graph.nodes.filter(n => (!full && n.context_only) ||
          isManualDesktopTask(graph.nodes[n.id])).map(n => n.id)),
        seenIds: [LOOSE_SCOPE, ...rawInput.graph.nodes.filter(n => !n.context_only).map(n => n.id)],
        inputs,
        version,
        ...scope,
        structureOnlyIds: rawInput.graph.nodes.filter(n => n.structure_only).map(n => n.id),
        autoVersions: reorganizationAutoVersions(graph, scope.nodeIds),
        conversationIds: rawInput.open_conversations.map(c => c.id),
        messageRefs: [...rawInput.graph.nodes.flatMap(n => n.message_refs || []),
          ...(rawInput.source_evidence || []).map(({ conversation_id, message_id }) =>
            ({ conversation_id, message_id }))],
        taskIds: rawInput.tasks.map(t => t.id),
        preferenceText: settings.preferenceText,
        inputBytes: reorganizationInputBytes(rawInput),
        graph,
        totalBatches: plannedCount,
      };
    });
    if (!snapshot) {
      return { ok: true, status: "skipped", reason: "no_pending_threshold" };
    }
    if (snapshot.skipReason) {
      return { ok: true, status: "skipped", reason: snapshot.skipReason };
    }

    const trackedRequest = async input => {
      const ticket = await enqueueWrite(async () => {
        const graph = await reloadGraph();
        const settings = await loadPrioritySettings();
        assertFreshReorganization(graph, snapshot, settings.preferenceText);
        const ticket = beginSemanticMetric(graph);
        graph.reorganization.currentBatch = input.batch.index;
        graph.reorganization.batchCount = input.batch.count;
        await writeLocal({ [GRAPH_KEY]: graph });
        graphInitPromise = Promise.resolve(graph);
        notifyStateChanged(null);
        return ticket;
      });
      let result, failure;
      try { result = await requestReorganization(input); return result; }
      catch (error) { failure = error; throw error; }
      finally {
        await enqueueWrite(async () => {
          const graph = await reloadGraph();
          finishSemanticMetric(graph, ticket, result, failure);
          await writeLocal({ [GRAPH_KEY]: graph });
          graphInitPromise = Promise.resolve(graph);
        });
      }
    };
    const requestWithRetry = input => retryReorganizationRequest(input, trackedRequest);
    const analysis = await requestReorganizationBatches(snapshot.inputs, async input => {
      const result = await requestWithRetry(input);
      result.patch = focusedPatch(result.patch || {}, snapshot.frozenIds);
      const cleaned = dropMissingReorganizationRefs(snapshot.graph, result.patch);
      result.patch = cleaned.patch;
      snapshot.droppedMissingRefs = (snapshot.droppedMissingRefs || 0) + cleaned.dropped;
      if (cleaned.dropped) console.warn(`重整第 ${input.batch?.index} 批丢掉 ${cleaned.dropped} 条指向不存在 ID 的操作`);
      applyReorganization(snapshot.graph, { ...result.patch, priority_review: undefined }, snapshot);
      return result;
    });
    const patch = analysis.patch;
    let priorityAnalysis = null, priorityReview = null;
    if (snapshot.full) {
      // Review the staged final graph in bounded groups, then rank globally.
      // None of these results become visible before the commit transaction.
      const staged = await enqueueWrite(async () => {
        const graph = await reloadGraph();
        const currentSettings = await loadPrioritySettings();
        assertFreshReorganization(graph, snapshot, currentSettings.preferenceText);
        const protectedTasks = new Set(Object.values(graph.agentSessions || {})
          .map(session => graph.bindings[session.id]?.taskId).filter(Boolean));
        patch.update_nodes = patch.update_nodes.map(node =>
          protectedTasks.has(node.id) ? { ...node, status: null } : node);
        return applyReorganization(graph, keepNewerText(graph, patch, snapshot), snapshot);
      });
      const stagedTasks = openTaskSnapshot(staged);
      const finalInput = buildRawReorganizationInput(staged, snapshot.preferenceText, stagedTasks);
      const reviewInputs = finalReorganizationReviewInputs(finalInput, snapshot.inputs.length);
      const totalBatches = snapshot.inputs.length + reviewInputs.length + 1;
      snapshot.totalBatches = totalBatches;
      let reviews;
      try {
        reviews = await concurrentReorganizationRequests(reviewInputs, async input => {
          try {
            const result = await requestWithRetry(input);
            if (["merges", "splits", "update_nodes", "add_edges", "remove_edge_ids"]
              .some(key => result.patch?.[key]?.length)) throw new Error("最终评审批次不得再次修改结构");
            const review = result.patch?.priority_review || {};
            applyPriorityReview(structuredClone(staged), review, {
              taskIds: input.tasks.map(t => t.id), preferenceText: snapshot.preferenceText, model: result.model,
            });
            return review;
          } catch (error) {
            Object.assign(error, { batchIndex: input.batch.index, batchCount: totalBatches });
            throw error;
          }
        });
        priorityAnalysis = await requestWithRetry(priorityOrderInput(finalInput, reviews, totalBatches));
        priorityReview = orderedPriorityReview(reviews, priorityAnalysis.patch?.order);
      } catch (error) {
        if (!error.batchIndex) Object.assign(error, { batchIndex: totalBatches, batchCount: totalBatches });
        throw error;
      }
    }
    await enqueueWrite(async () => {
      let graph = await reloadGraph();
      const currentSettings = await loadPrioritySettings();
      assertFreshReorganization(graph, snapshot, currentSettings.preferenceText);
      const protectedTasks = new Set(Object.values(graph.agentSessions || {})
        .map(session => graph.bindings[session.id]?.taskId).filter(Boolean));
      const finalPatch = { ...patch, update_nodes: (patch.update_nodes || []).map(node =>
        protectedTasks.has(node.id) ? { ...node, status: null } : node) };
      const parentsBefore = Object.fromEntries(Object.values(graph.nodes).map(node => [node.id, effectiveParentId(node) || ""]));
      graph = applyReorganization(graph, keepNewerText(graph, finalPatch, snapshot), snapshot);
      await supplementTaskMessageRefs(graph, [
        ...(finalPatch.update_nodes || []).map(node => node.id),
        ...(finalPatch.merges || []).map(merge => merge.target_id),
        ...(finalPatch.splits || []).flatMap(split => (split.new_nodes || []).map(node => node.id)),
      ].filter(id => !snapshot.frozenIds.has(id) && !snapshot.structureOnlyIds.includes(id)), loadEvidence);
      // Cards this run moved or created, so the canvas can show what changed.
      const movedNodeIds = Object.values(graph.nodes).filter(node => !isNodeHidden(node) &&
        parentsBefore[node.id] !== (effectiveParentId(node) || "")).map(node => node.id).slice(0, 2000);
      const finalTasks = openTaskSnapshot(graph);
      const finalLoose = [...collectOpenGraphIds(graph)].filter(id =>
        !owningTaskId(graph, graph.nodes[id]) && effectiveType(graph.nodes[id]) !== "Project");
      recordTaskSignatures(graph.reorganization, taskSignatures(graph, finalTasks.taskIds, finalLoose),
        snapshot.seenIds, finalTasks.taskIds);
      if (snapshot.full) graph.reorganization.lastFullThreshold =
        Math.max(Number(graph.reorganization.lastFullThreshold || 0), snapshot.fullThreshold);
      if (priorityReview) {
        // Tasks created mid-run were not reviewed; they keep their current
        // priority until the next run instead of failing the coverage check.
        const reviewed = new Set((priorityReview.tasks || []).map(item => String(item.id)));
        const taskIds = buildRawReorganizationInput(graph, snapshot.preferenceText, finalTasks).tasks
          .map(t => t.id).filter(id => reviewed.has(String(id)));
        const kept = new Set(taskIds.map(String));
        graph = applyPriorityReview(
          graph,
          { ...priorityReview, tasks: (priorityReview.tasks || []).filter(item => kept.has(String(item.id))) },
          {
            taskIds,
            preferenceText: snapshot.preferenceText,
            model: priorityAnalysis.model,
            // 只有 15 轮整理重判已有的长期目标通道；平时的评审只给新任务补标签。
            goalChannelMode: "full"
          }
        );
      }
      const currentPendingThreshold = Number(
        graph.reorganization?.pendingThreshold || 0
      );
      const currentLastCompletedThreshold = Number(
        graph.reorganization?.lastCompletedThreshold || 0
      );
      const completedThreshold = Number(snapshot.threshold || 0);
      const completedThisRun =
        completedThreshold > 0 &&
        currentPendingThreshold >= completedThreshold;
      const pendingThreshold =
        completedThisRun && currentPendingThreshold === completedThreshold
          ? 0
          : currentPendingThreshold;
      const nextLastCompletedThreshold = completedThisRun
        ? Math.max(currentLastCompletedThreshold, completedThreshold)
        : currentLastCompletedThreshold;
      graph.reorganization = {
        ...graph.reorganization,
        status: "complete",
        startedAt: null,
        pendingThreshold,
        historyPending: false,
        evidenceBaseline: {},
        lastCompletedThreshold: nextLastCompletedThreshold,
        lastRunAt: Date.now(),
        lastError: "",
        lastModel: analysis.model || priorityAnalysis?.model || "",
        lastScope: snapshot.full ? "full" : "focused",
        droppedMissingRefs: snapshot.droppedMissingRefs || 0,
        movedNodeIds,
        retryCount: 0,
        nextRetryAt: 0,
        retryable: true,
      };
      await writeLocal({ [GRAPH_KEY]: graph });
      graphInitPromise = Promise.resolve(graph);
      notifyStateChanged(null);
      if (!snapshot.full) schedulePriorityReview(500);
      completion = {
        threshold: completedThreshold,
        pendingThreshold,
        batchCount: snapshot.totalBatches,
        inputBytes: snapshot.inputBytes
      };
    });
    return {
      ok: true,
      status: "completed",
      threshold: completion.threshold,
      pendingThreshold: completion.pendingThreshold,
      batchCount: completion.batchCount,
      inputBytes: completion.inputBytes
    };
  } catch (error) {
    if (snapshot?.inputs && !error.batchIndex) {
      error.batchIndex = snapshot.totalBatches;
      error.batchCount = snapshot.totalBatches;
    }
    await enqueueWrite(async () => {
      const graph = await reloadGraph();
      graph.reorganization = recordReorganizationFailure(graph.reorganization,
        Number(snapshot?.threshold || graph.reorganization.pendingThreshold || 0), error);
      graph.reorganization.status = "error";
      graph.reorganization.startedAt = null;
      const batchText = error.batchIndex
        ? `第 ${error.batchIndex}/${error.batchCount || snapshot?.inputs?.length || "?"} 批失败 · `
        : "";
      const retryText = graph.reorganization.retryable === false ? "自动重试已停止" : "可自动重试";
      graph.reorganization.failedBatch = Number(error.batchIndex || 0);
      graph.reorganization.lastError = `${batchText}${error.message || String(error)}（${retryText}）`;
      await writeLocal({ [GRAPH_KEY]: graph });
      graphInitPromise = Promise.resolve(graph);
      notifyStateChanged(null);
    });
    return { ok: false, status: "error", error: error.message || String(error) };
  } finally {
    reorganizationRunning = false;
    if (snapshot?.retryDelay) {
      await scheduleReorganizationRetry(snapshot.retryDelay);
    } else if (!snapshot?.skipReason || completion) {
      try {
        const graph = await reloadGraph();
        const delay = reorganizationRetryDelay(graph.reorganization);
        if (delay !== null) await scheduleReorganizationRetry(Math.max(1200, delay));
        else await chrome.alarms.clear("ctg-reorganization-retry");
      } catch (error) {
        console.error("[Cognitive Graph] 无法重新调度周期重整", error);
      }
    }
  }
}

// A quick organize rewrote this node's text while the run was thinking; keep
// that newer wording and status, still apply the run's structure.
function keepNewerText(graph, patch, snapshot) {
  const changed = changedAutoNodeIds(graph, snapshot);
  if (!changed.size) return patch;
  return { ...patch, update_nodes: (patch.update_nodes || []).map(node => changed.has(String(node.id)) ?
    { ...node, title: undefined, summary: null, status: null } : node) };
}

async function scheduleReorganizationRetry(delay) {
  // MV3 may suspend the worker before a long backoff timer fires.
  await chrome.alarms.create("ctg-reorganization-retry", { when: Date.now() + delay });
}
chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === "ctg-reorganization-retry") runReorganization().catch(console.error);
});

function beginSemanticMetric(graph) {
  const metrics = graph.semantic.metrics;
  const ticket = semanticCalls.begin();
  const startedAt = ticket.startedAt;
  if (metrics.lastStartedAt) {
    metrics.totalIntervalMs += startedAt - metrics.lastStartedAt;
    metrics.intervalCount += 1;
  }
  metrics.lastStartedAt = startedAt;
  metrics.activeCalls = semanticCalls.size;
  metrics.totalCalls += 1;
  return ticket;
}

function finishSemanticMetric(graph, ticket, analysis, error = null) {
  if (!semanticCalls.finish(ticket)) return;
  const startedAt = ticket.startedAt;
  const metrics = graph.semantic.metrics;
  const completedAt = Date.now();
  const durationMs = Math.max(0, completedAt - startedAt);
  const usage = analysis?.usage || {};
  const inputTokens = Number(usage.inputTokens) || 0;
  const outputTokens = Number(usage.outputTokens) || 0;
  const totalTokens =
    Number(usage.totalTokens) || inputTokens + outputTokens;

  metrics.activeCalls = semanticCalls.size;
  metrics.lastCompletedAt = completedAt;
  metrics.lastDurationMs = durationMs;
  metrics.totalDurationMs += durationMs;
  metrics.inputTokens += inputTokens;
  metrics.outputTokens += outputTokens;
  metrics.totalTokens += totalTokens;
  if (error) {
    metrics.failedCalls += 1;
  } else {
    metrics.successfulCalls += 1;
  }
  metrics.recent.unshift({
    startedAt,
    completedAt,
    durationMs,
    inputTokens,
    outputTokens,
    totalTokens,
    provider: analysis?.provider || error?.provider || "",
    model: analysis?.model || error?.model || "",
    mode: analysis?.mode || error?.mode || "",
    errorCode: error?.code || "",
    queueMs: analysis?.timing?.queueMs ?? error?.timing?.queueMs ?? null,
    requestMs: analysis?.timing?.requestMs ?? error?.timing?.requestMs ?? null,
    status: error ? "error" : "success"
  });
  metrics.recent = metrics.recent.slice(0, 20);
}

async function setSemanticFailure(error, startedAt = null, analysis = null) {
  // The failure that started the rest is already recorded; a rest skip is not a new failure.
  // Only write when this run already marked the graph "analyzing" (the rest
  // started while it was in flight), so the status does not stay stuck.
  if (error?.code === "MODEL_LANE_RESTING") {
    const cached = await graphInitPromise?.catch(() => null);
    if (cached?.semantic?.status !== "analyzing") return;
  }
  await enqueueWrite(async () => {
    const graph = await reloadGraph();
    finishSemanticMetric(graph, startedAt, analysis, error);
    const unavailableCodes = new Set([
      "MODEL_API_MISSING",
      "MODEL_UNAVAILABLE"
    ]);
    graph.semantic.status =
      error.code === "MODEL_NEEDS_ACTIVATION"
        ? "needs_activation"
        : unavailableCodes.has(error.code)
          ? "unavailable"
          : "error";
    graph.semantic.lastError = error.message || String(error);
    graph.semantic.lastRunAt = Date.now();
    await writeGraphRuntime({ [GRAPH_KEY]: graph });
    graphInitPromise = Promise.resolve(graph);
    notifyStateChanged(null);
  });
}

function runSemanticParse(conversationId) {
  return semanticWork.run(conversationId, async () => {
    await chrome.alarms.clear(`ctg-semantic:${conversationId}`);
    return parseSemanticConversation(conversationId);
  });
}
chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name.startsWith("ctg-semantic:"))
    void runSemanticParse(alarm.name.slice("ctg-semantic:".length)).catch(console.error);
});

async function parseSemanticConversation(conversationId) {
  if (semanticRunning.has(conversationId)) {
    return;
  }
  semanticRunning.add(conversationId);
  let metricStartedAt = null;
  let analysis = null;

  try {
    // Most wakeups have no new text. The queued pass still re-reads evidence.
    const probe = await loadEvidence(conversationId);
    if (!initializeAgentContent(probe) && !pendingMessages(probe).length) return;
    if (await fastLaneResting()) { deferForFastLane(conversationId); return; }
    const snapshot = await enqueueWrite(async () => {
      const graph = await reloadGraph("runtime");
      const evidence = await loadEvidence(conversationId);
      if (isAgentConversation(conversationId)) {
        const settings = (await readLocal(AGENT_SETTINGS_KEY))[AGENT_SETTINGS_KEY] || {};
        if ((settings.enabled === false || settings.semanticNew === false) && !evidence.semantic.manualRequested) return null;
        if (evidence.semantic.retryable === false ||
            Number(evidence.semantic.retryCount || 0) >= 3 ||
            Date.now() < Number(evidence.semantic.nextRetryAt || 0)) return null;
      }
      if (isAgentConversation(conversationId) &&
          (!evidence.auto.agentInitialComplete || evidence.auto.agentScanComplete === false ||
            graph.agentSessions?.[conversationId]?.sourceError)) return null;
      if (isAgentConversation(conversationId) && graph.agentSessions?.[conversationId]?.open === false) return null;
      if (isAgentConversation(conversationId) && !graph.conversationIds.includes(conversationId)) return null;
      if (initializeAgentContent(evidence)) {
        graph.reorganization.historyPending = true;
        await writeLocal({ [evidenceStorageKey(conversationId)]: evidence });
      }
      const pending = pendingMessages(evidence);
      if (!pending.length) {
        return null;
      }
      const retrying = evidence.semantic.recoveryHint || evidence.semantic.retryCount;
      const batch = contentBatch(evidence, retrying ? 1 : isAgentConversation(conversationId) ? 12 : 4);
      graph.semantic.status = "analyzing";
      graph.semantic.lastError = "";
      metricStartedAt = beginSemanticMetric(graph);
      await writeGraphRuntime({ [GRAPH_KEY]: graph });
      graphInitPromise = Promise.resolve(graph);
      notifyStateChanged(conversationId);
      const input = semanticInput(graph, evidence, [], batch);
      input.source_reference_contract = {
        allowed_message_ids: batch.map(part => part.id),
        instruction: "source_message_ids must only contain IDs from this batch. IDs in local_graph are node IDs, not source message IDs. Do not cite messages from earlier batches.",
      };
      if (retrying) input.retry_context = {
        previous_error: String(evidence.semantic.lastError || evidence.semantic.recoveryHint || "").slice(0, 240),
        instruction: "Retry this smaller batch without changing already integrated content. Existing node targets, parents, edges and bindings must use IDs from local_graph.nodes, not IDs copied from transcript text or closed_tasks. New node IDs must be declared in add_nodes. Cite only the allowed source message IDs.",
      };
      return { input, batch };
    });

    if (!snapshot) {
      return;
    }

    analysis = await requestSemanticPatch(snapshot.input);
    let hasMore = false;

    await enqueueWrite(async () => {
      const graph = await reloadGraph();
      const evidence = await loadEvidence(conversationId);
      if (!contentBatchIsCurrent(evidence, snapshot.batch) || evidence.auto.agentScanComplete === false) {
        finishSemanticMetric(graph, metricStartedAt, analysis);
        graph.semantic.status = graph.semantic.metrics.activeCalls ? "analyzing" : "idle";
        await writeGraphRuntime({ [GRAPH_KEY]: graph });
        graphInitPromise = Promise.resolve(graph);
        hasMore = pendingMessages(evidence).length > 0;
        return;
      }
      assertContentReferences(analysis.patch, snapshot.batch);
      if (isAgentConversation(conversationId))
        assertContentGraphScope(graph, analysis.patch, snapshot.input.local_graph.nodes.map(n => n.id));
      // Importing history must not steal the active task or change acceptance.
      const patch = isAgentConversation(conversationId) ? { ...analysis.patch,
        active_node: "", now: {},
        update_nodes: (analysis.patch.update_nodes || []).map(node =>
          effectiveType(graph.nodes[node.id] || {}) === "Task" ? { ...node, status: null } : node),
        add_nodes: (analysis.patch.add_nodes || []).map(node =>
          node.type === "Task" ? { ...node, status: "normal" } : node),
      } : analysis.patch;
      const result = applySemanticPatch(graph, patch, {
        conversationId
      });
      commitContentBatch(evidence, snapshot.batch, patch);
      await supplementTaskMessageRefs(result.graph,
        [...(patch.add_nodes || []), ...(patch.update_nodes || [])].map(node => node.id),
        id => id === conversationId ? evidence : loadEvidence(id));
      if (!pendingMessages(evidence).length) delete evidence.semantic.manualRequested;
      if (isAgentConversation(conversationId)) {
        for (const node of [...(patch.add_nodes || []), ...(patch.update_nodes || [])])
          if (result.graph.nodes[node.id]) result.graph.nodes[node.id].auto.agentContentIntegrated = true;
        const bound = result.graph.nodes[result.graph.bindings[conversationId]?.taskId];
        if (bound) bound.auto.agentContentIntegrated = true;
      }
      evidence.semantic.lastRunAt = Date.now();
      result.graph.semantic.lastRunAt = Date.now();
      result.graph.semantic.lastError = "";
      finishSemanticMetric(result.graph, metricStartedAt, analysis);
      result.graph.semantic.status = semanticCalls.size ? "analyzing" : "idle";
      hasMore = pendingMessages(evidence).length > 0;

      await writeLocal({
        [GRAPH_KEY]: result.graph,
        [evidenceStorageKey(conversationId)]: evidence
      });
      graphInitPromise = Promise.resolve(result.graph);
      notifyStateChanged(conversationId);
      if (!hasMore && !result.graph.reorganization?.historyPending) schedulePriorityReview(500);
      if (result.graph.reorganization?.pendingThreshold || result.graph.reorganization?.historyPending) {
        void scheduleReorganizationRetry(1400);
      }
    });

    if (hasMore) {
      scheduleSemantic(conversationId, 250);
    }
  } catch (error) {
    if (error?.code === "MODEL_LANE_RESTING") {
      deferForFastLane(conversationId);
      await setSemanticFailure(error, metricStartedAt, analysis);
      return;
    }
    if (isAgentConversation(conversationId)) await enqueueWrite(async () => {
      const evidence = await loadEvidence(conversationId);
      const state = evidence.semantic;
      state.retryCount = Number(state.retryCount || 0) + 1;
      state.retryable = error.retryable !== false;
      state.nextRetryAt = Date.now() + Math.min(120000, 30000 * 2 ** (state.retryCount - 1));
      state.lastError = error.message || String(error);
      state.lastErrorCode = error.code || "";
      await writeLocal({ [evidenceStorageKey(conversationId)]: evidence });
      if (state.retryable && state.retryCount < 3)
        void chrome.alarms.create(`ctg-semantic:${conversationId}`, { when: state.nextRetryAt });
    });
    await setSemanticFailure(error, metricStartedAt, analysis);
    if (isAgentConversation(conversationId)) void scheduleReorganizationRetry(500);
  } finally {
    semanticRunning.delete(conversationId);
  }
}

function runInboxSemantic() {
  return semanticWork.run(INBOX_CONVERSATION_ID, parseInboxSemantic);
}

async function parseInboxSemantic() {
  if (semanticRunning.has(INBOX_CONVERSATION_ID)) {
    return;
  }
  if (await fastLaneResting()) { deferForFastLane(null); return; }
  semanticRunning.add(INBOX_CONVERSATION_ID);
  let metricStartedAt = null;
  let hasMore = false;

  try {
    const snapshot = await enqueueWrite(async () => {
      const graph = await reloadGraph();
      const stored = await readLocal(INBOX_KEY);
      const inbox = normalizeInbox(stored[INBOX_KEY]);
      const batch = pendingInboxItems(inbox).slice(0, 4);
      if (!batch.length) {
        return null;
      }
      graph.semantic.status = "analyzing";
      graph.semantic.lastError = "";
      metricStartedAt = beginSemanticMetric(graph);
      await writeGraphRuntime({ [GRAPH_KEY]: graph });
      graphInitPromise = Promise.resolve(graph);
      notifyStateChanged(null);
      return {
        input: inboxSemanticInput(graph, batch),
        signatures: Object.fromEntries(
          batch.map((item) => [item.id, inboxSignature(item)])
        )
      };
    });

    if (!snapshot) {
      return;
    }

    const analysis = await requestSemanticPatch(snapshot.input);

    await enqueueWrite(async () => {
      const graph = await reloadGraph();
      const stored = await readLocal(INBOX_KEY);
      const inbox = normalizeInbox(stored[INBOX_KEY]);
      const patch = {
        ...analysis.patch,
        active_node: "",
        now: {},
        conversation_binding: {}
      };
      const result = applySemanticPatch(graph, patch, {
        conversationId: INBOX_CONVERSATION_ID
      });
      // The semantic pass may have just created the Task for an entry the user
      // prioritized at capture time; carry that priority onto the new Task.
      applyInboxPriorities(result.graph, inbox.items.filter((item) =>
        Object.prototype.hasOwnProperty.call(snapshot.signatures, item.id) &&
        inboxSignature(item) === snapshot.signatures[item.id]
      ));
      for (const item of inbox.items) {
        const signature = snapshot.signatures[item.id];
        if (signature !== undefined && inboxSignature(item) === signature) {
          item.processedSignature = signature;
        }
      }
      result.graph.semantic.status = "idle";
      result.graph.semantic.lastRunAt = Date.now();
      result.graph.semantic.lastError = "";
      finishSemanticMetric(result.graph, metricStartedAt, analysis);
      hasMore = pendingInboxItems(inbox).length > 0;

      await writeLocal({
        [GRAPH_KEY]: result.graph,
        [INBOX_KEY]: inbox
      });
      graphInitPromise = Promise.resolve(result.graph);
      notifyStateChanged(null);
      schedulePriorityReview(500);
    });
  } catch (error) {
    await setSemanticFailure(error, metricStartedAt);
  } finally {
    semanticRunning.delete(INBOX_CONVERSATION_ID);
    if (hasMore) {
      scheduleInboxSemantic(250);
    }
  }
}

async function runAllPendingSemantic({ manual = false } = {}) {
  const agentSettings = (await readLocal(AGENT_SETTINGS_KEY))[AGENT_SETTINGS_KEY] || {};
  const includeAgents = manual || (agentSettings.enabled !== false && agentSettings.semanticNew !== false);
  const graph = await enqueueWrite(async () => {
    const current = await reloadGraph();
    for (const id of current.conversationIds.filter(isAgentConversation)) {
      if (!includeAgents) continue;
      const evidence = await loadEvidence(id);
      if (initializeAgentContent(evidence)) current.reorganization.historyPending = true;
      recoverContentFailure(evidence, { manual });
      if (manual) Object.assign(evidence.semantic,
        { manualRequested: true, retryCount: 0, nextRetryAt: 0, retryable: true });
      await writeLocal({ [evidenceStorageKey(id)]: evidence });
    }
    current.semantic.status = semanticCalls.size ? "analyzing" : "idle";
    current.semantic.lastError = "";
    await writeLocal({ [GRAPH_KEY]: current });
    graphInitPromise = Promise.resolve(current);
    notifyStateChanged(null);
    return current;
  });
  graph.conversationIds.forEach((conversationId, index) => {
    if (isAgentConversation(conversationId) && !includeAgents) return;
    scheduleSemantic(conversationId, 50 + index * 80);
  });
  scheduleInboxSemantic(50);
  if (graph.reorganization?.pendingThreshold || graph.reorganization?.historyPending) scheduleReorganization(1800);
  return { ok: true };
}

async function retryFailedContent() {
  const ids = await enqueueWrite(async () => {
    const graph = await reloadGraph(), recovered = [];
    for (const session of Object.values(graph.agentSessions || {})) {
      if (session.open === false || session.sourceError) continue;
      const evidence = await loadEvidence(session.id);
      if (!recoverContentFailure(evidence, { manual: true })) continue;
      await writeLocal({ [evidenceStorageKey(session.id)]: evidence });
      recovered.push(session.id);
    }
    if (recovered.length) {
      Object.assign(graph.reorganization, { historyPending: true, status: "waiting_content", startedAt: null, lastError: "" });
      await writeLocal({ [GRAPH_KEY]: graph });
      graphInitPromise = Promise.resolve(graph);
      notifyStateChanged(null);
    }
    return recovered;
  });
  ids.forEach(id => scheduleSemantic(id, 50));
  return { ok: true, count: ids.length };
}

function fullGraphRelationInput(graph) {
  const nodes = Object.values(graph.nodes)
    .filter((node) => isNodeInActiveTaskScope(graph, node))
    .map(nodeView);
  const nodeIds = new Set(nodes.map((node) => node.id));
  return {
    mode: "rebuild_relations",
    instruction:
      "Return the complete AUTO relationship set for these semantic nodes. Do not add or update nodes.",
    graph: {
      focus_node_id:
        [graph.view?.userFocusNodeId, graph.view?.autoFocusNodeId]
          .find((id) => nodeIds.has(id)) || "",
      nodes,
      edges: Object.values(graph.edges)
        .filter(
          (edge) => nodeIds.has(edge.from) && nodeIds.has(edge.to)
        )
        .map((edge) => ({
          from: edge.from,
          to: edge.to,
          type: edge.type
        }))
    }
  };
}

async function rebuildAutoRelations() {
  let metricStartedAt = null;
  try {
    const input = await enqueueWrite(async () => {
      const graph = await reloadGraph();
      graph.semantic.status = "analyzing";
      graph.semantic.lastError = "";
      metricStartedAt = beginSemanticMetric(graph);
      await writeGraphRuntime({ [GRAPH_KEY]: graph });
      graphInitPromise = Promise.resolve(graph);
      notifyStateChanged(null);
      return fullGraphRelationInput(graph);
    });

    const analysis = await requestSemanticPatch(input);
    await enqueueWrite(async () => {
      const graph = await reloadGraph();
      const nodeIds = new Set(input.graph.nodes.map((node) => node.id));
      for (const [edgeId, edge] of Object.entries(graph.edges)) {
        if (!edge.user?.locked && nodeIds.has(edge.from) && nodeIds.has(edge.to)) {
          delete graph.edges[edgeId];
        }
      }
      const patch = {
        add_nodes: [],
        update_nodes: [],
        add_edges: Array.isArray(analysis.patch?.add_edges)
          ? analysis.patch.add_edges
          : [],
        active_node: "",
        now: {},
        conversation_binding: {}
      };
      const result = applySemanticPatch(graph, patch);
      result.graph.semantic.status = "idle";
      result.graph.semantic.lastRunAt = Date.now();
      result.graph.semantic.lastError = "";
      finishSemanticMetric(result.graph, metricStartedAt, analysis);
      await writeLocal({ [GRAPH_KEY]: result.graph });
      graphInitPromise = Promise.resolve(result.graph);
      notifyStateChanged(null);
    });
    return { ok: true };
  } catch (error) {
    await setSemanticFailure(error, metricStartedAt);
    throw error;
  }
}

async function sourceSteps(payload, commit = false) {
  return enqueueWrite(async () => {
    let graph = await reloadGraph();
    const node = graph.nodes[payload.nodeId];
    if (!node || isNodeHidden(node)) throw new Error("节点不存在");
    const candidates = [];
    for (const ref of effectiveMessageRefs(node)) {
      const message = (await loadEvidence(ref.conversationId)).messages[ref.messageId];
      if (message?.source?.role === "assistant") candidates.push({ ref, message });
    }
    const selected = candidates.sort((a, b) =>
      (b.message.auto?.order || 0) - (a.message.auto?.order || 0))[0];
    if (!selected) throw new Error("此节点没有直接关联的 GPT 回答，请选择对应结论节点");
    const steps = extractSourceSteps(selected.message.source.text);
    if (!steps.length) throw new Error("关联原文没有可直接提取的 Markdown 列表");
    if (steps.length > 80) throw new Error("关联原文超过 80 项，请先选择更具体的结论");
    if (!commit) return { ok: true, steps, ref: selected.ref };
    if (JSON.stringify(payload.ref) !== JSON.stringify(selected.ref)) throw new Error("来源已变化，请重新预览");
    if (JSON.stringify(payload.steps) !== JSON.stringify(steps)) throw new Error("原回答已更新，请重新预览步骤");
    const indexes = [...new Set(payload.indexes || [])];
    let count = 0;
    for (const index of indexes) {
      const step = steps[index];
      if (!step) continue;
      const sourceStepKey = JSON.stringify([payload.nodeId, selected.ref, step.text]);
      if (Object.values(graph.nodes).some(n => n.user?.sourceStepKey === sourceStepKey)) continue;
      const result = createUserNode(graph, {
        type: "NextAction", parentId: payload.nodeId,
        title: step.title, summary: [step.section, step.text].filter(Boolean).join("\n"),
        status: "normal"
      });
      graph = result.graph;
      graph.nodes[result.nodeId].user.messageRefs = [selected.ref];
      graph.nodes[result.nodeId].user.sourceStepKey = sourceStepKey;
      count++;
    }
    if (count) {
      await writeLocal({ [GRAPH_KEY]: graph });
      graphInitPromise = Promise.resolve(graph);
      notifyStateChanged(selected.ref.conversationId);
    }
    return { ok: true, count };
  }, { label: commit ? "source-steps:commit" : "source-steps:preview" });
}

const getFullState = singleFlight(async () => stateForGraph(await prepareViewState()));
const getActiveState = singleFlight(async () => {
  // Maintenance retains the full graph and write queue; a read-only view does not.
  void prepareViewState().catch(console.error);
  return stateForGraph(await graphMemory.active(), { activeOnly: true });
});
const getHistoryState = singleFlight(async () => {
  void prepareViewState().catch(console.error);
  return stateForGraph(await graphMemory.snapshot());
});
const conversationSummaryCache = new Map();
let summaryRevision = 0;
let presenceReconciled = false;
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  for (const key of Object.keys(changes)) {
    if (key.startsWith(EVIDENCE_PREFIX)) {
      summaryRevision++;
      conversationSummaryCache.delete(key.slice(EVIDENCE_PREFIX.length));
    }
  }
});
const prepareViewState = singleFlight(async () => {
  await enqueueWrite(async () => {
    const stored = await readLocal(INBOX_KEY);
    await hydrateInboxState(normalizeInbox(stored[INBOX_KEY]));
    const rewardStorage = await readLocal([...REWARD_STORAGE_KEYS, TASKQUAY_KEY]);
    const graph = await graphMemory.snapshot();
    const candidates = completionRewardNodes(graph, rewardStorage[TASKQUAY_KEY]?.herdrSubmissions);
    const rewards = awardRewards(rewardStorage, candidates, "completion-backfill", Date.now(), graph.priority?.items);
    if (rewards.added.length) await writeLocal(rewardWrites(rewards[SAVED_REWARDS_KEY], rewards[REWARD_RECORDS_KEY]));
  }, { label: "inbox-hydrate" });
  // Refresh must repair stale presence, not merely re-read the same cache.
  return reconcileOpenTabs();
});
async function stateForGraph(graph, { activeOnly = false } = {}) {
  const stored = await readLocal(INBOX_KEY);
  const prioritySettings = await loadPrioritySettings();
  const conversations = {};
  const relevant = new Set(Object.values(graph.tabToConversation || {}));
  if (activeOnly) {
    for (const node of Object.values(graph.nodes)) {
      if (node.source?.conversationId) relevant.add(node.source.conversationId);
      for (const ref of effectiveMessageRefs(node)) relevant.add(ref.conversationId);
    }
    for (const [id, binding] of Object.entries(graph.bindings || {}))
      if ([binding.taskId, binding.projectId, binding.branchId].some(id => graph.nodes[id])) relevant.add(id);
  }
  for (const conversationId of graph.conversationIds.filter(id => !activeOnly || relevant.has(id))) {
    const cached = conversationSummaryCache.get(conversationId);
    if (cached) {
      conversations[conversationId] = { ...cached, binding: graph.bindings[conversationId] || null };
      continue;
    }
    const revision = summaryRevision;
    const key = evidenceStorageKey(conversationId);
    const raw = (await readLocal(key))[key];
    if (!raw) continue;
    const evidence = normalizeEvidence(raw, conversationId);
    conversations[conversationId] = {
      id: conversationId,
      title: evidence.auto.title || evidence.source.title || "未命名会话",
      url: evidence.source.url || "",
      lastSeen: evidence.source.lastSeen || evidence.auto.updatedAt,
      messageCount: Object.keys(evidence.messages).length,
      openTabs: Object.values(evidence.openTabs),
      pendingCount: pendingMessages(evidence).length,
      binding: graph.bindings[conversationId] || null
    };
    if (revision === summaryRevision)
      conversationSummaryCache.set(conversationId, conversations[conversationId]);
  }
  const retainedIds = new Set(graph.conversationIds);
  for (const id of conversationSummaryCache.keys())
    if (!retainedIds.has(id)) conversationSummaryCache.delete(id);

  const inbox = overlayCaptureItems(normalizeInbox(stored[INBOX_KEY]), await readCaptureRecords(chrome.storage.local));
  inbox.pendingCount = pendingInboxItems(inbox).length;
  conversations[INBOX_CONVERSATION_ID] = {
    id: INBOX_CONVERSATION_ID, title: "Inbox", virtualOpen: true, openTabs: [],
    messageCount: inbox.items.length, pendingCount: inbox.pendingCount,
    nodeIds: [...inboxConversationNodeIds(graph)],
  };
  return {
    graph,
    conversations,
    inbox,
    priorityPreferences: prioritySettings.preferenceText,
    priorityPreferencesFile: await priorityBackupInfo(prioritySettings.preferenceText, { readOnly: true })
  };
}
async function savePriorityPreferences(payload = {}) {
  const settings = normalizePrioritySettings({
    preferenceText: payload.preferenceText
  });
  if (!settings.preferenceText.length) throw new Error("优先级偏好文本不能为空");
  await backupPreference((await loadPrioritySettings()).preferenceText, "保存前备份");
  await backupPreference(settings.preferenceText, "手工保存");
  await writeLocal({ [PRIORITY_SETTINGS_KEY]: settings });
  schedulePriorityReview(80);
  return { ok: true, preferenceText: settings.preferenceText };
}

async function applyPriorityPreferenceDiff() {
  return enqueueWrite(async () => {
    const graph = await reloadGraph();
    const diff = graph.priority?.pendingPreferenceDiff;
    if (!diff?.after) throw new Error("没有待确认的优先级规则修改");
    const current = (await loadPrioritySettings()).preferenceText;
    const settings = normalizePrioritySettings({ preferenceText: mergePreferenceAddition(current, diff) });
    await backupPreference(current, "应用建议前备份");
    await backupPreference(settings.preferenceText, "追加 AI 建议");
    graph.priority.pendingPreferenceDiff = null;
    graph.priority.status = "queued";
    await writeLocal({
      [GRAPH_KEY]: graph,
      [PRIORITY_SETTINGS_KEY]: settings
    });
    graphInitPromise = Promise.resolve(graph);
    schedulePriorityReview(80);
    return { ok: true, preferenceText: settings.preferenceText };
  }, { priority: "interactive", label: "priority-preference-diff" });
}

async function dismissPriorityPreferenceDiff() {
  return enqueueWrite(async () => {
    const graph = await reloadGraph();
    graph.priority.pendingPreferenceDiff = null;
    await writeLocal({ [GRAPH_KEY]: graph });
    graphInitPromise = Promise.resolve(graph);
    return { ok: true };
  }, { priority: "interactive", label: "priority-preference-dismiss" });
}

async function answerPriorityQuestion(payload = {}) {
  return enqueueWrite(async () => {
    const graph = applyPriorityQuestionAnswer(
      await reloadGraph(),
      payload.questionId,
      payload.answer
    );
    await writeLocal({ [GRAPH_KEY]: graph });
    graphInitPromise = Promise.resolve(graph);
    schedulePriorityReview(80);
    return { ok: true };
  });
}

// Excluding a Task only removes it from the current list. Restoring it is the
// user's own decision, so it is recorded on the node and survives every later
// review instead of being undone by the next model run.
async function restoreExcludedTask(payload = {}) {
  const nodeId = String(payload.nodeId || "");
  if (!nodeId) throw new Error("缺少要恢复的任务");
  return enqueueWrite(async () => {
    const graph = await reloadGraph();
    if (!graph.nodes[nodeId]) throw new Error("任务不存在");
    patchUserNode(graph, nodeId, { keep: true });
    const priority = graph.priority;
    priority.excludedTaskIds = (priority.excludedTaskIds || []).filter(
      (id) => id !== nodeId
    );
    if (priority.items?.[nodeId]) {
      priority.items[nodeId] = {
        ...priority.items[nodeId],
        decision: "keep",
        decisionOverride: "",
        userKept: true,
        updatedAt: Date.now()
      };
    }
    priority.orderedTaskIds = [
      ...new Set([...(priority.orderedTaskIds || []), nodeId])
    ];
    recomputePriorityOrder(graph);
    await writeLocal({ [GRAPH_KEY]: graph });
    graphInitPromise = Promise.resolve(graph);
    schedulePriorityReview(250);
    notifyStateChanged(null);
    return { ok: true };
  });
}

// Persist a manual order of the visible priority list. Every Task the user moved
// past is pinned to its new slot, so the next review preserves the arrangement.
// When the source and target are siblings, the same gesture also fixes their
// canvas row; cross-parent priority moves never change graph structure.
async function setPriorityOrder(payload = {}) {
  const orderedTaskIds = Array.isArray(payload.orderedTaskIds)
    ? [...new Set(payload.orderedTaskIds.map(String))]
    : [];
  const releaseNodeIds = Array.isArray(payload.releaseNodeIds)
    ? [...new Set(payload.releaseNodeIds.map(String))]
    : [];
  return enqueueWrite(async () => {
    let graph = await reloadGraph();
    const known = new Set(graph.priority.orderedTaskIds || []);
    const reviewed = new Set([...known, ...(graph.priority.excludedTaskIds || [])]);
    const visibleTask = (nodeId) => {
      const node = graph.nodes[nodeId];
      return node && effectiveType(node) === "Task" && isNodeInActiveTaskScope(graph, node);
    };
    // Validate and deduplicate before assigning slots. A release
    // wins if an ID occurs in both payloads, and never clears anyone else's pin.
    const released = new Set(releaseNodeIds.filter(
      (nodeId) => reviewed.has(nodeId) && visibleTask(nodeId)
    ));
    const pinned = orderedTaskIds.filter((nodeId) =>
      known.has(nodeId) && visibleTask(nodeId) &&
      graph.priority.items?.[nodeId]?.decision !== "exclude" && !released.has(nodeId)
    );
    for (const nodeId of released) {
      patchUserNode(graph, nodeId, { priorityRank: null });
    }
    const pinnedSet = new Set(pinned);
    let cursor = 0;
    const nextOrder = [...known].map((nodeId) =>
      pinnedSet.has(nodeId) ? pinned[cursor++] : nodeId
    );
    nextOrder.forEach((nodeId, index) => {
      if (pinnedSet.has(nodeId)) patchUserNode(graph, nodeId, { priorityRank: index });
    });
    const changedNodeIds = new Set([...released, ...pinned]);
    let structureSynced = false;
    const structureDrop = payload.structureDrop;
    if (
      structureDrop &&
      ["before", "after"].includes(structureDrop.position)
    ) {
      const source = graph.nodes[String(structureDrop.nodeId || "")];
      const target = graph.nodes[String(structureDrop.targetId || "")];
      if (
        source &&
        target &&
        effectiveParentId(source) === effectiveParentId(target)
      ) {
        const dropped = applyUserNodeDrop(graph, structureDrop);
        graph = dropped.graph;
        dropped.changedNodeIds.forEach((id) => changedNodeIds.add(id));
        structureSynced = true;
      }
    }
    const updated = released.size + pinned.length;
    if (updated || structureSynced) {
      // Unlisted and hidden Tasks retain their metadata and remain in state.
      recomputePriorityOrder(graph);
      if (pinned.length) graph.priority.orderedTaskIds = nextOrder;
      await writeLocal({ [GRAPH_KEY]: graph });
      graphInitPromise = Promise.resolve(graph);
      notifyStateChanged(null);
    }
    return {
      ok: true,
      updated,
      orderedTaskIds: graph.priority.orderedTaskIds,
      priority: graph.priority,
      structureSynced,
      nodeUsers: Object.fromEntries(
        [...changedNodeIds]
          .filter((nodeId) => graph.nodes[nodeId])
          .map((nodeId) => [nodeId, graph.nodes[nodeId].user])
      )
    };
  }, { priority: "interactive", label: "priority-order" });
}

async function getNodeDetails(nodeId) {
  const graph = await graphMemory.snapshot();
  const node = graph.nodes[nodeId];
  if (!node || isNodeHidden(node)) {
    throw new Error("语义节点不存在");
  }

  const refs = effectiveMessageRefs(node);
  const conversationIds = [...new Set(refs.map((ref) => ref.conversationId))];
  const stored = conversationIds.length
    ? await readLocal(
        conversationIds.map(evidenceStorageKey)
      )
    : {};
  const evidence = [];

  for (const ref of refs) {
    const conversation = normalizeEvidence(
      stored[evidenceStorageKey(ref.conversationId)],
      ref.conversationId
    );
    const message = conversation.messages[ref.messageId];
    if (!message) continue;
    evidence.push({
      conversationId: ref.conversationId,
      conversationTitle:
        conversation.auto.title || conversation.source.title || "未命名会话",
      messageId: ref.messageId,
      role: message.source.role,
      text: message.source.text,
      capturedAt: message.source.capturedAt
    });
  }

  const relations = Object.values(graph.edges)
    .filter((edge) => edge.from === nodeId || edge.to === nodeId)
    .map((edge) => {
      const otherId = edge.from === nodeId ? edge.to : edge.from;
      const other = graph.nodes[otherId];
      return {
        id: edge.id,
        direction: edge.from === nodeId ? "out" : "in",
        type: edge.type,
        otherId,
        otherTitle: other ? effectiveTitle(other) : "已删除节点",
        otherType: other?.type || ""
      };
    });

  return {
    node,
    evidence,
    relations
  };
}

async function getAgentTaskDetails(nodeId) {
  const graph = await graphMemory.snapshot();
  const node = graph.nodes[nodeId];
  if (!node || isNodeHidden(node)) throw new Error("语义节点不存在");

  const conversationId = agentTaskConversationId(graph, node);
  if (!conversationId) throw new Error("这个任务没有关联的 Agent 会话");

  const key = evidenceStorageKey(conversationId);
  const stored = await readLocal([key]);
  const conversation = normalizeEvidence(stored[key], conversationId);
  const preferred = conversation.messages[node.auto?.agentTaskMessageId];
  const message = preferred && isAgentTaskMessage({
    role: preferred.source?.role, text: preferred.source?.text,
  }) ? preferred : Object.values(conversation.messages)
    .sort((a, b) => (a.source?.locator?.ordinal ?? a.auto?.order ?? 0) -
      (b.source?.locator?.ordinal ?? b.auto?.order ?? 0))
    .find(item => isAgentTaskMessage({ role: item.source?.role, text: item.source?.text }));

  return { nodeId, conversationId, messageId: message?.id || "", text: message?.source?.text || "" };
}

const ACCEPTED_KEY = "ctg:ui:accepted:v1";
import { acceptanceChanges, updateAcceptance, revealPath } from "./acceptance-core.js";
import { SAVED_REWARDS_KEY, REWARD_RECORDS_KEY, REWARD_STORAGE_KEYS, awardRewards, rewardWrites, completionRewardNodes } from "./reward-store.js";
import { prepareRewardSave, REWARD_COMPLETIONS_KEY, FOCUSFLOW_KEY } from "./reward-save.js";
import { TASKQUAY_KEY } from "./taskquay-core.js";
import { CONSOLE_KEYS, consoleSnapshot, assertConsoleReview, nativeReviewRevision } from "./task-console-core.js";
import { closeConversationTasks, manualWaiting, restoreLegacyWebClosures } from "./task-lifecycle.js";
import { installSelfReload } from "./self-reload.js";
installSelfReload();

async function reviewConsole(payload) {
  const stored = await readLocal(CONSOLE_KEYS);
  if (["resume", "wait"].includes(payload.action)) {
    return enqueueWrite(async () => {
      let graph = await reloadGraph();
      if (payload.request_id && graph.consoleActionReceipts?.[payload.request_id]) return { ok: true, duplicate: true };
      const snapshot = consoleSnapshot(graph, { focusflow: stored["ctg:focusflow:v1"],
        taskquay: stored[TASKQUAY_KEY], web: stored["ctg:web-tasks:v1"] });
      const row = snapshot.rows.find(r => r.id === payload.id);
      if (!row || row.revision !== payload.revision ||
          (payload.action === "resume" ? !row.resumable : row.state !== "active"))
        throw new Error("任务已变化，请刷新后恢复");
      let node = graph.nodes[row.nodeId], seen = new Set();
      if (payload.action === "wait") {
        node.user ||= {};
        Object.assign(node.user, { waiting: true, manualWaiting: true, waitingAt: Date.now() });
      }
      while (payload.action === "resume" && node && !seen.has(node.id)) {
        seen.add(node.id);
        if (manualWaiting(graph, node)) {
          node.user ||= {};
          node.user.waiting = false; node.user.manualWaiting = false;
          delete node.user.waitingAt;
        }
        node = graph.nodes[effectiveParentId(node)];
      }
      if (payload.action === "resume") graph = setFocusNode(graph, row.nodeId);
      if (payload.request_id) {
        graph.consoleActionReceipts ||= {};
        graph.consoleActionReceipts[payload.request_id] = { id: payload.id, action: payload.action };
      }
      await writeLocal({ [GRAPH_KEY]: graph });
      graphInitPromise = Promise.resolve(graph); notifyStateChanged(null);
      return { ok: true };
    }, { priority: "interactive", label: "console-resume" });
  }
  if (stored[GRAPH_KEY]?.consoleReviewReceipts?.[payload.id] === payload.revision)
    return { ok: true, duplicate: true };
  const snapshot = consoleSnapshot(stored[GRAPH_KEY] || { nodes: {} }, {
    focusflow: stored["ctg:focusflow:v1"], taskquay: stored[TASKQUAY_KEY], web: stored["ctg:web-tasks:v1"],
  });
  const row = assertConsoleReview(snapshot, payload.id, payload.revision);
  if (row.kind === "task") return setAcceptance({ nodeIds: [row.nodeId], accepted: true, consoleReceipt: row });
  return acknowledgeReply(row);
}

async function acknowledgeReply(p) {
  if (p.conversationId?.startsWith("desktop:")) {
    const row = assertDesktopTaskReview(await reloadGraph(), p);
    return setAcceptance({ nodeIds: [row.nodeId], accepted: true, desktopAcceptance: p });
  }
  let taskId = null;
  const result = await enqueueWrite(async () => {
    const graph = await reloadGraph(), row = graph.replyChecks?.[p.conversationId];
    const bound = graph.bindings?.[p.conversationId]?.taskId;
    // An Agent row has no reply record: its 验收 only accepts the bound task.
    const agent = graph.agentSessions?.[p.conversationId] ||
      Object.values(graph.agentSessions || {}).find(session => session.id === p.conversationId);
    if (!row && agent && bound) { taskId = bound; return { ok: true }; }
    if (!row || row.messageId !== p.messageId || row.completedAt !== p.completedAt)
      throw new Error("已有新回复，请先查看新回复");
    taskId = row.taskId || bound || null;
    dismissReplyCheck(graph, p.conversationId);
    const task = graph.nodes[row.taskId];
    if (task?.user?.waiting && !manualWaiting(graph, task) && Number(task.user.waitingAt || 0) <= row.completedAt &&
        !["running", "queued", "sending", "intent", "waiting_input"].includes(task.user.executionPhase)) {
      task.user.waiting = false;
    }
    await writeLocal({ [GRAPH_KEY]: graph });
    graphInitPromise = Promise.resolve(graph); notifyStateChanged(p.conversationId);
    return { ok: true };
  }, { priority: "interactive", label: "reply-review" });
  // User rule 2026-11-17: every 验收 accepts the whole task, same as accepting it in Graph.
  const graph = await reloadGraph(), node = taskId && graph.nodes?.[taskId];
  if (node && !node.user?.accepted && !isNodeHidden(node))
    await setAcceptance({ nodeIds: [taskId], accepted: true });
  return result;
}

async function saveTaskReward(nodeId, complexity) {
  return enqueueWrite(async () => {
    const stored = await readLocal([GRAPH_KEY, ...REWARD_STORAGE_KEYS, REWARD_COMPLETIONS_KEY, FOCUSFLOW_KEY]);
    const prepared = prepareRewardSave(stored[GRAPH_KEY] || await reloadGraph(), stored, nodeId, complexity);
    if (prepared.writes) {
      if (prepared.graph.nodes[nodeId]) prepared.graph.nodes[nodeId].user.manualCompletedAt = Date.now();
      await writeLocal(prepared.writes);
      graphInitPromise = Promise.resolve(prepared.graph);
      notifyStateChanged(null);
      schedulePriorityReview(250);
    }
    return prepared.result;
  }, { priority: "interactive", label: "reward-save" });
}

async function consumeSavedReward(nodeId, complexity, expectedIds) {
  return { ok: true, ...await graphBridge.command({ type: "SG_FF_REWARD_ACK", nodeId }) };
}

function assertNativeAcceptance(graph, receipt, confirmedClosed = false) {
  const source = graph.agentSessions?.[receipt.conversationId];
  const taskId = graph.bindings?.[receipt.conversationId]?.taskId;
  const unfinishedPeer = Object.values(graph.agentSessions || {}).some(peer =>
    peer.id !== receipt.conversationId && peer.open !== false &&
    graph.bindings?.[peer.id]?.taskId === taskId && !agentResultCompleted(peer));
  if (!source || nativeReviewRevision(graph, receipt.conversationId) !== receipt.revision ||
      unfinishedPeer ||
      !source.lastAnswerId || source.dormant || !["idle", "done"].includes(source.state) ||
      !confirmedClosed && (source.open === false || source.sourceError ||
        !source.observedAt || Date.now() - source.observedAt > 90000))
    throw new Error("Agent 原文或状态已变化，请查看最新成果后验收");
}

async function setAcceptance(payload) {
  // Do not hold the graph write lock across backend I/O. Confirm closure first;
  // a failed or uncertain close must not award acceptance locally.
  const initial = await reloadGraph();
  const proposed = Array.isArray(payload.changes) ? payload.changes :
    acceptanceChanges(initial, payload.nodeIds || [], payload.accepted, Boolean(payload.revealNodeId));
  if (!proposed.length || proposed.length > 500) throw new Error("请选择 1–500 个节点");
  if (payload.nativeAcceptance) {
    if (!proposed.some(change => change.accepted &&
        change.nodeId === initial.bindings?.[payload.nativeAcceptance.conversationId]?.taskId))
      throw new Error("Agent 验收目标已变化");
    assertNativeAcceptance(initial, payload.nativeAcceptance);
  }
  const localIds = proposed.filter(change => (payload.nativeAcceptance || payload.consoleReceipt) && change.accepted &&
    executionRoute(initial.nodes[change.nodeId]) === "agent").map(change => change.nodeId);
  let nativeVersion = "";
  if (payload.consoleReceipt?.nativeConversationId) {
    const stored = await readLocal(CONSOLE_KEYS);
    assertConsoleReview(consoleSnapshot(initial, { focusflow: stored["ctg:focusflow:v1"],
      taskquay: stored[TASKQUAY_KEY], web: stored["ctg:web-tasks:v1"] }),
    payload.consoleReceipt.id, payload.consoleReceipt.revision);
    nativeVersion = nativeReviewRevision(initial, payload.consoleReceipt.nativeConversationId);
  }
  const acceptedJobs = localIds.length ? await taskquayBridge.acceptNodes(localIds, payload.consoleReceipt) : [];
  return enqueueWrite(async () => {
    const graph = await reloadGraph();
    const changes = Array.isArray(payload.changes)
      ? payload.changes
      : acceptanceChanges(graph, payload.nodeIds || [], payload.accepted, Boolean(payload.revealNodeId));
    if (!changes.length || changes.length > 500) throw new Error("请选择 1–500 个节点");
    if (payload.desktopAcceptance) {
      const row = assertDesktopTaskReview(graph, payload.desktopAcceptance);
      if (changes.length !== 1 || changes[0].nodeId !== row.nodeId || !changes[0].accepted)
        throw new Error("悬浮窗验收目标已变化");
    }
    if (payload.nativeAcceptance) {
      const taskId = graph.bindings?.[payload.nativeAcceptance.conversationId]?.taskId;
      assertNativeAcceptance(graph, payload.nativeAcceptance, acceptedJobs.some(job =>
        job.nodeId === taskId && job.phase === "accepted" && job.sessionClosed));
    }
    if (payload.consoleReceipt?.nativeConversationId) {
      if (localIds.length) {
        // The confirmed close may change job phase and remove its open pane.
        // It must not invalidate its own acceptance or accept a later turn.
        const source = graph.agentSessions?.[payload.consoleReceipt.nativeConversationId];
        const closed = acceptedJobs.some(job => job.id === payload.consoleReceipt.receiptId &&
          job.phase === "accepted" && job.sessionClosed);
        if (!closed || nativeVersion !== nativeReviewRevision(graph, source?.id) ||
            ["working", "blocked"].includes(source?.state) ||
            source?.open !== false && (source?.sourceError || Date.now() - source?.observedAt > 90000))
          throw new Error("Agent 原文或会话已变化，请核对最新成果后验收");
      } else {
        const consoleState = await readLocal(CONSOLE_KEYS);
        assertConsoleReview(consoleSnapshot(graph, {
          focusflow: consoleState["ctg:focusflow:v1"], taskquay: consoleState[TASKQUAY_KEY],
          web: consoleState["ctg:web-tasks:v1"],
        }), payload.consoleReceipt.id, payload.consoleReceipt.revision);
      }
    }
    for (const change of changes) {
      const node = graph.nodes[change.nodeId];
      if (payload.consoleReceipt && !payload.consoleReceipt.nativeConversationId &&
          node?.user?.executionPhase !== payload.consoleReceipt.phase)
        throw new Error("执行阶段已变化，请查看最新成果后验收");
      if (payload.consoleReceipt && change.accepted && !localIds.includes(change.nodeId) && ["agent", "web"].includes(executionRoute(node)) &&
          ["queued", "intent", "sending", "running", "unknown", "waiting_input"].includes(node?.user?.executionPhase)) {
        throw new Error("任务仍在执行、等待输入或状态待核对，请先查看执行反馈");
      }
    }
    const stored = await readLocal([AUTOCOLLAPSED_KEY, ACCEPTED_KEY, "ctg:ui:collapsed:v1", ...REWARD_STORAGE_KEYS]);
    const result = updateAcceptance(graph, changes, {
      autoCollapsed: stored[AUTOCOLLAPSED_KEY], owners: stored[ACCEPTED_KEY]
    });
    for (const { nodeId, accepted } of changes) {
      if (accepted && graph.nodes[nodeId].source?.createdBy === "desktop")
        graph.nodes[nodeId].user.status = "resolved";
    }
    for (const change of changes) {
      if (!change.accepted && graph.consoleReviewReceipts)
        delete graph.consoleReviewReceipts[`task:${change.nodeId}`];
    }
    if (payload.consoleReceipt) {
      graph.consoleReviewReceipts ||= {};
      graph.consoleReviewReceipts[payload.consoleReceipt.id] = payload.consoleReceipt.revision;
    }
    let collapsed = stored["ctg:ui:collapsed:v1"] || [];
    if (payload.revealNodeId) {
      if (!graph.nodes[payload.revealNodeId] || isNodeHidden(graph.nodes[payload.revealNodeId])) throw new Error("无法定位已删除节点");
      const reveal = revealPath(graph, payload.revealNodeId, collapsed, result.autoCollapsed);
      collapsed = reveal.collapsed;
      result.autoCollapsed = reveal.autoCollapsed;
    }
    const rewards = awardRewards(stored, changes.filter(change => change.accepted).map(change => graph.nodes[change.nodeId]),
      "acceptance", Date.now(), graph.priority?.items);
    await writeLocal({
      [GRAPH_KEY]: graph, [AUTOCOLLAPSED_KEY]: result.autoCollapsed,
      [ACCEPTED_KEY]: result.owners, "ctg:ui:collapsed:v1": collapsed,
      ...rewardWrites(rewards[SAVED_REWARDS_KEY], rewards[REWARD_RECORDS_KEY])
    });
    graphInitPromise = Promise.resolve(graph);
    // Acceptance is a manual visibility/eligibility change. Keep the existing
    // assessment; starting a whole model review on every click adds needless
    // queue work and is not required to save or display acceptance.
    notifyStateChanged(null);
    return {
      ok: true, undo: result.undo, collapsed, autoCollapsed: result.autoCollapsed,
      updates: changes.map(({ nodeId }) => ({ nodeId, accepted: graph.nodes[nodeId].user.accepted,
        acceptedAt: graph.nodes[nodeId].user.acceptedAt, status: graph.nodes[nodeId].user.status,
        waiting: graph.nodes[nodeId].user.waiting })),
      focusNodeId: payload.revealNodeId || null
    };
  }, { priority: "interactive", label: "acceptance" });
}

async function setNodeAutoCollapsed(graph, nodeId, accepted) {
  const stored = await readLocal([
    AUTOCOLLAPSED_KEY,
    ACCEPTED_KEY
  ]);
  const collapsedSet = new Set(stored[AUTOCOLLAPSED_KEY] || []);
  const acceptedMap = stored[ACCEPTED_KEY] || {};

  if (accepted) {
    const node = graph.nodes[nodeId];
    const type = node ? effectiveType(node) : null;
    const ids = new Set([nodeId]);
    for (const id of subtreeIds(graph, nodeId)) ids.add(id);
    if (type === "Task" || type === "Branch") {
      const parentId = node ? effectiveParentId(node) : null;
      if (parentId && graph.nodes[parentId]) {
        for (const sibling of Object.values(graph.nodes)) {
          if (
            isNodeHidden(sibling) ||
            sibling.id === nodeId
          ) {
            continue;
          }
          if (effectiveParentId(sibling) !== parentId) continue;
          for (const id of subtreeIds(graph, sibling.id)) ids.add(id);
        }
      }
    }
    for (const id of ids) {
      collapsedSet.add(id);
      acceptedMap[id] = nodeId;
    }
  } else {
    const owner = acceptedMap[nodeId];
    for (const id of [...collapsedSet]) {
      if (acceptedMap[id] === owner || id === owner) {
        collapsedSet.delete(id);
        delete acceptedMap[id];
      }
    }
    delete acceptedMap[nodeId];
    collapsedSet.delete(nodeId);
  }

  await writeLocal({
    [AUTOCOLLAPSED_KEY]: [...collapsedSet],
    [ACCEPTED_KEY]: acceptedMap
  });
}

async function patchNode(payload) {
  if (typeof payload.patch?.accepted === "boolean") {
    const result = await setAcceptance({ nodeIds: [payload.nodeId], accepted: payload.patch.accepted });
    const { accepted, ...remaining } = payload.patch;
    if (!Object.keys(remaining).length) return result;
    payload = { ...payload, patch: remaining };
  }
  const fields = Object.keys(payload.patch || {});
  const interactive = fields.some((field) =>
    [
      "title",
      "summary",
      "type",
      "status",
      "parentId",
      "order",
      "waiting",
      "waitingReminder",
      "priority",
      "priorityRank",
      "goalChannel",
      "keep",
      "executionRoute",
      "executionPhase",
      "estimatedMinutesP50",
      "estimatedMinutesP80"
    ].includes(field)
  );
  return enqueueWrite(async () => {
    let graph = await reloadGraph();
    if (payload.mutationId) {
      const prior = (await readLocal(editResultKey(payload.mutationId)))[editResultKey(payload.mutationId)];
      if (prior) return { ok: true, committed: true };
      assertEditorBase(graph, payload.nodeId, payload.expectedFields);
    }
    if (payload.source === "focusflow-sync" &&
        (graph.nodes[payload.nodeId]?.user?.status || "") !== payload.expectedStatus) {
      return graph;
    }
    const automated = ["herdr-lifecycle", "web-lifecycle", "route-submission", "focusflow-sync"].includes(payload.source);
    if (["herdr-lifecycle", "web-lifecycle", "route-submission"].includes(payload.source) &&
        taskFinished(graph, payload.nodeId)) return { ok: true, superseded: true };
    if (["herdr-lifecycle", "web-lifecycle", "route-submission"].includes(payload.source) &&
        graph.nodes[payload.nodeId]?.user?.completionReason === "gpt_tab_closed" &&
        graph.nodes[payload.nodeId]?.user?.status === "resolved") return { ok: true, superseded: true };
    const previousManual = manualWaiting(graph, graph.nodes[payload.nodeId]);
    const patch = { ...payload.patch };
    if (automated && previousManual && "waiting" in patch) delete patch.waiting;
    graph = patchUserNode(graph, payload.nodeId, patch);
    const node = graph.nodes[payload.nodeId];
    if (!automated && (payload.patch?.status === "resolved" || payload.patch?.accepted === true))
      node.user.manualCompletedAt = Date.now();
    if (payload.patch?.status && payload.patch.status !== "resolved") {
      delete node.user.completionReason;
      delete node.user.completedAt;
    }
    if ("waiting" in (payload.patch || {}) && !automated)
      node.user.manualWaiting = payload.patch.waiting === true;

    if (
      payload.patch?.status === "active" &&
      effectiveType(node) === "Task"
    ) {
      activateTask(graph, node.id);
    }
    if (
      payload.patch?.status === "parked" &&
      graph.now.activeTaskId === node.id
    ) {
      graph.now.activeTaskId = null;
      graph.now.activeBranchId = null;
      graph.now.currentConclusionId = null;
      graph.now.currentQuestionId = null;
      graph.now.nextActionId = null;
    }
    if (payload.patch?.waiting === true) {
      // Waiting blocks the branch on someone else, so it must stop owning the
      // focus: both surfaces move on to the next actionable task.
      const wasFocused =
        graph.view?.userFocusNodeId === node.id ||
        graph.view?.autoFocusNodeId === node.id;
      if (graph.view?.autoFocusNodeId === node.id) {
        graph.view.autoFocusNodeId = null;
      }
      if (wasFocused) {
        graph.view.userFocusNodeId = nextActionableTaskId(graph);
      }
    }
    if (["priority", "priorityRank", "keep", "executionRoute"].some(
      (field) => Object.prototype.hasOwnProperty.call(payload.patch || {}, field)
    )) {
      graph = recomputePriorityOrder(graph);
    }

    await writeLocal({ [GRAPH_KEY]: graph, ...(payload.mutationId ? {
      [editResultKey(payload.mutationId)]: { kind: "patch", nodeId: payload.nodeId, committedAt: Date.now() },
    } : {}) });
    graphInitPromise = Promise.resolve(graph);
    // Waiting is an execution-state toggle, not a request for a fresh AI
    // judgment. Reuse the last review locally so clicking waiting/cancel never
    // starts a model call or blocks later UI writes behind that review.
    const patchFields = Object.keys(payload.patch || {});
    const noReviewFields = new Set([
      "waiting",
      "waitingReminder",
      "executionRoute",
      "executionPhase",
      "estimatedMinutesP50",
      "estimatedMinutesP80"
    ]);
    const lifecycleStatusOnly = ["herdr-lifecycle", "web-lifecycle", "route-submission"].includes(payload.source) &&
      patchFields.every(field => ["waiting", "status", "executionPhase", "executionRoute"].includes(field));
    if (!lifecycleStatusOnly && patchFields.some((field) => !noReviewFields.has(field))) {
      schedulePriorityReview(250);
    }

    if (typeof payload.patch?.accepted === "boolean") {
      await setNodeAutoCollapsed(graph, payload.nodeId, payload.patch.accepted);
    }

    notifyStateChanged(null);
    return { ok: true };
  }, {
    priority: interactive ? "interactive" : "normal",
    label: interactive ? `node-patch:${fields.join(",")}` : "node-patch"
  });
}

async function createNode(payload) {
  return enqueueWrite(async () => {
    if (payload.mutationId) {
      const receipt = (await readLocal(editResultKey(payload.mutationId)))[editResultKey(payload.mutationId)];
      if (receipt) return { ok: true, nodeId: receipt.nodeId };
    }
    const graph = await reloadGraph();
    const result = createUserNode(graph, payload);
    await writeLocal({ [GRAPH_KEY]: result.graph, ...(payload.mutationId ? {
      [editResultKey(payload.mutationId)]: { kind: "create", nodeId: result.nodeId, committedAt: Date.now() },
    } : {}) });
    if (payload.waiting !== true) schedulePriorityReview(250);
    graphInitPromise = Promise.resolve(result.graph);
    notifyStateChanged(null);
    return { ok: true, nodeId: result.nodeId };
  }, {
    priority: payload.waiting === true ? "interactive" : "normal",
    label: payload.waiting === true ? "waiting-task-create" : "node-create"
  });
}

async function reparentNode(payload) {
  return enqueueWrite(async () => {
    let graph = await reloadGraph();
    let changedNodeIds = [];
    let priorityChanged = false;
    const mutationVersion = String(payload.mutationVersion || "");
    if (payload.targetId && payload.position) {
      const target = graph.nodes[String(payload.targetId || "")];
      const mutationKey =
        payload.position === "inside"
          ? String(payload.targetId)
          : effectiveParentId(target) || "__root__";
      const previousVersion = String(
        graph.view?.manualDropVersions?.[mutationKey] || ""
      );
      if (mutationVersion && previousVersion && mutationVersion <= previousVersion) {
        return {
          ok: true,
          stale: true,
          mutationKey,
          mutationVersion,
          priority: graph.priority,
          nodeUsers: {}
        };
      }
      const dropped = applyManualNodeDrop(graph, payload);
      graph = dropped.graph;
      changedNodeIds = dropped.changedNodeIds;
      priorityChanged = dropped.priorityChanged;
      graph.view = graph.view || {};
      if (mutationVersion) {
        graph.view.manualDropVersions = {
          ...(graph.view.manualDropVersions || {}),
          [mutationKey]: mutationVersion
        };
      }
    } else {
      graph = reparentUserNode(
        graph,
        payload.nodeId,
        payload.parentId,
        payload.index
      );
      changedNodeIds = [String(payload.nodeId || "")];
    }
    await writeLocal({ [GRAPH_KEY]: graph });
    if (!payload.targetId || payload.position === "inside") {
      schedulePriorityReview(250);
    }
    graphInitPromise = Promise.resolve(graph);
    notifyStateChanged(null);
    return {
      ok: true,
      mutationVersion,
      priorityChanged,
      priority: graph.priority,
      nodeUsers: Object.fromEntries(
        changedNodeIds
          .filter((nodeId) => graph.nodes[nodeId])
          .map((nodeId) => [nodeId, graph.nodes[nodeId].user])
      )
    };
  }, { priority: "interactive", label: "node-drop" });
}

async function deleteNode(payload) {
  return enqueueWrite(async () => {
    let graph = await reloadGraph();
    const undo = captureDeleteUndo(graph, payload.nodeId);
    graph = deleteUserNode(graph, payload.nodeId);
    await writeLocal({ [GRAPH_KEY]: graph });
    schedulePriorityReview(250);
    graphInitPromise = Promise.resolve(graph);
    notifyStateChanged(null);
    return { ok: true, undo };
  });
}

async function undeleteNode(payload) {
  return enqueueWrite(async () => {
    let graph = await reloadGraph();
    graph = restoreDeletedNode(graph, payload.undo);
    await writeLocal({ [GRAPH_KEY]: graph });
    schedulePriorityReview(250);
    graphInitPromise = Promise.resolve(graph);
    notifyStateChanged(null);
    return { ok: true };
  });
}

async function focusNode(payload) {
  return enqueueWrite(async () => {
    let graph = await reloadGraph();
    if (payload.source === "focusflow-selection" &&
        ((graph.view?.userFocusNodeId || "") !== payload.expectedFocusNodeId ||
         !isNodeInFocusScope(graph, graph.nodes[payload.nodeId]))) {
      return { ok: false, superseded: true };
    }
    graph = setFocusNode(graph, payload.nodeId);
    await writeLocal({ [GRAPH_KEY]: graph });
    graphInitPromise = Promise.resolve(graph);
    notifyStateChanged(null);
    return { ok: true, nodeId: graph.view.userFocusNodeId };
  }, { priority: "interactive", label: "task-focus" });
}

async function moveNode(payload) {
  return enqueueWrite(async () => {
    let graph = await reloadGraph();
    graph = moveUserNode(graph, payload.nodeId, payload.direction);
    await writeLocal({ [GRAPH_KEY]: graph });
    schedulePriorityReview(250);
    graphInitPromise = Promise.resolve(graph);
    notifyStateChanged(null);
    return { ok: true };
  });
}

async function mergeNode(payload) {
  return enqueueWrite(async () => {
    let graph = await reloadGraph();
    if (payload.mutationId) {
      const prior = (await readLocal(editResultKey(payload.mutationId)))[editResultKey(payload.mutationId)];
      if (prior) return { ok: true, committed: true };
    }
    graph = mergeUserNodes(
      graph,
      payload.sourceNodeId,
      payload.targetNodeId
    );
    await writeLocal({ [GRAPH_KEY]: graph, ...(payload.mutationId ? {
      [editResultKey(payload.mutationId)]: { kind: "merge", nodeId: payload.sourceNodeId,
        targetNodeId: payload.targetNodeId, committedAt: Date.now() },
    } : {}) });
    schedulePriorityReview(250);
    graphInitPromise = Promise.resolve(graph);
    notifyStateChanged(null);
    return { ok: true };
  });
}

async function activateNode(payload) {
  return enqueueWrite(async () => {
    const graph = await reloadGraph();
    if (!activateTask(graph, payload.nodeId)) {
      throw new Error("只能恢复 Task 节点");
    }
    await writeLocal({ [GRAPH_KEY]: graph });
    schedulePriorityReview(250);
    graphInitPromise = Promise.resolve(graph);
    notifyStateChanged(null);
    return { ok: true };
  });
}

async function detachTabFromConversation(graph, tabId, conversationId) {
  const evidence = await loadEvidence(conversationId);
  delete evidence.openTabs[String(tabId)];
  delete graph.tabToConversation[String(tabId)];
  evidence.auto.updatedAt = Date.now();
  if (Object.keys(evidence.openTabs).length === 0) {
    await syncAutoCollapse(graph, conversationId, true);
  }
  return evidence;
}
async function syncAutoCollapse(graph, conversationId, closing) {
  const binding = graph.bindings[conversationId] || {};
  const targetId = binding.branchId || binding.taskId;
  if (!targetId) return;

  const stored = await readLocal(AUTOCOLLAPSED_KEY);
  const collapsed = new Set(stored[AUTOCOLLAPSED_KEY] || []);
  const has = collapsed.has(targetId);
  if (closing === has) return;
  if (closing) {
    collapsed.add(targetId);
  } else {
    collapsed.delete(targetId);
  }
  await writeLocal({ [AUTOCOLLAPSED_KEY]: [...collapsed] });
}

async function removeTab(tabId) {
  return enqueueWrite(async () => {
    const graph = await reloadGraph();
    const openBefore = openConversationIds(graph);
    const conversationId = graph.tabToConversation[String(tabId)];
    if (!conversationId) return;

    const evidence = await detachTabFromConversation(
      graph,
      tabId,
      conversationId
    );
    const tabs = await chrome.tabs.query({});
    const openIds = new Set(tabs.map(tabConversationId).filter(Boolean));
    if (!openIds.has(conversationId)) await applyNativeWaitIntents(graph);
    closeConversationTasks(graph, conversationId, openIds);
    await writeLocal({
      [GRAPH_KEY]: graph,
      [evidenceStorageKey(conversationId)]: evidence
    });
    graphInitPromise = Promise.resolve(graph);
    // A close changes eligibility, not the user's priority order.
    notifyStateChanged(conversationId);
  });
}

async function applyNativeWaitIntents(graph) {
  const stored = await readLocal("ctg:focusflow:v1"), cfg = stored["ctg:focusflow:v1"];
  if (!cfg?.token || cfg.focusflowSyncDisabled) return;
  try {
    // A native wait can be followed immediately by closing its GPT tab, before
    // the periodic bridge sync. Read only the authenticated local human outbox.
    const response = await fetch("http://127.0.0.1:8767/api/session-graph/console", {
      method: "POST", headers: { "Content-Type": "application/json", "X-Session-Graph-Token": cfg.token },
      body: "{}", signal: AbortSignal.timeout(1500),
    });
    if (!response.ok) return;
    const outbox = await response.json();
    for (const item of outbox.requests || []) {
      if (item.action !== "wait") continue;
      const row = (outbox.rows || []).find(r => r.id === item.id && r.revision === item.revision);
      const node = row && graph.nodes[row.nodeId];
      if (!node || !["Task", "Project"].includes(effectiveType(node)) || node.user?.accepted) continue;
      node.user ||= {};
      Object.assign(node.user, { waiting: true, manualWaiting: true, waitingAt: Date.now() });
      graph.consoleActionReceipts ||= {};
      graph.consoleActionReceipts[item.request_id] = { id: item.id, action: "wait" };
    }
  } catch {
    // Offline service does not block closing a browser tab.
  }
}

function pickOpenTab(evidence) {
  return Object.values(evidence.openTabs || {}).sort(
    (a, b) => Number(b.visible) - Number(a.visible) || b.lastSeen - a.lastSeen
  )[0];
}

async function waitForTabComplete(tabId) {
  const current = await chrome.tabs.get(tabId);
  if (current.status === "complete") return;

  await new Promise((resolve, reject) => {
    const timeoutId = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(listener);
      reject(new Error("等待 ChatGPT 页面加载超时"));
    }, 15000);

    function listener(updatedTabId, changeInfo) {
      if (updatedTabId === tabId && changeInfo.status === "complete") {
        clearTimeout(timeoutId);
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    }
    chrome.tabs.onUpdated.addListener(listener);
  });
}

async function openEvidence(payload) {
  const visitedAt = Date.now();
  // A source chip opens the conversation itself, without requiring a message.
  if (!payload.messageId && !isAgentConversation(payload.conversationId)) {
    const tabs = await chrome.tabs.query({});
    const tab = tabs.find(tab => liveConversationId(tab) === payload.conversationId);
    if (!tab) throw new Error("对话网页已关闭或休眠");
    if (!payload.background) {
      await chrome.tabs.update(tab.id, { active: true });
      if (Number.isInteger(tab.windowId)) await chrome.windows.update(tab.windowId, { focused: true });
      await markWebReplyVisited(tab.id, visitedAt, true);
    }
    return { ok: true, found: true, tabId: tab.id };
  }
  const evidence = await loadEvidence(payload.conversationId);
  const message = evidence.messages[payload.messageId];
  if (!message) {
    throw new Error("来源消息不存在");
  }
  if (isAgentConversation(payload.conversationId)) {
    const url = chrome.runtime.getURL("agent-session.html") + "?conversation=" +
      encodeURIComponent(payload.conversationId) + "&message=" + encodeURIComponent(payload.messageId);
    // A new viewer does not take system focus. Its close event never closes the Agent.
    const tab = await chrome.tabs.create({ url, active: false });
    return { ok: true, found: true, tabId: tab.id };
  }

  const openTab = pickOpenTab(evidence);
  let tab = null;
  if (openTab) {
    try {
      tab = await chrome.tabs.get(openTab.tabId);
    } catch {
      tab = null;
    }
  }

  if (!tab || !isChatGptUrl(tab.url)) {
    const url =
      message.source.conversationUrl ||
      evidence.source.url ||
      (evidence.source.conversationId
        ? webSource(evidence.source.conversationId).url
        : "");
    if (!url) {
      throw new Error("没有可打开的会话地址");
    }
    tab = await chrome.tabs.create({ url, active: payload.background !== true });
    await waitForTabComplete(tab.id);
  } else {
    if (!payload.background) await chrome.tabs.update(tab.id, { active: true });
    if (!payload.background && Number.isInteger(tab.windowId)) {
      await chrome.windows.update(tab.windowId, { focused: true });
    }
  }

  if (!payload.background) await markWebReplyVisited(tab.id, visitedAt, true);
  const response = await chrome.tabs.sendMessage(tab.id, {
    type: "SG_SCROLL_TO_MESSAGE",
    node: {
      messageId: message.source.messageId,
      locator: message.source.locator
    }
  }).catch(() => null);
  return {
    ok: true,
    found: Boolean(response?.found),
    tabId: tab.id
  };
}

async function markWebReplyVisited(tabId, visitedAt = Date.now(), explicitOpen = false) {
  return enqueueWrite(async () => {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab?.active || !liveConversationId(tab)) return false;
    // Explicit opening already selected this tab; a locator failure does not undo the visit.
    const window = explicitOpen ? { id: tab.windowId, focused: true } :
      await chrome.windows.get(tab.windowId).catch(() => null);
    const graph = await reloadGraph();
    if (!dismissVisitedWebReply(graph, tab, window, visitedAt)) return false;
    await writeLocal({ [GRAPH_KEY]: graph });
    graphInitPromise = Promise.resolve(graph);
    notifyStateChanged(liveConversationId(tab));
    return true;
  }, { priority: "interactive", label: "web-reply-visit" });
}

// Last reconcile that found nothing to change: same tabs and same graph
// revision give the same answer, so repeated getGraph/tab events skip the work.
let reconcileNoop = null;
async function reconcileOpenTabs() {
  return enqueueWrite(async () => {
    // Query inside the write queue so a delayed snapshot cannot restore tabs
    // that were already removed by another queued operation.
    // URL filters miss restored/unloaded tabs that expose only pendingUrl.
    const noopStart = performance.now();
    const tabs = await chrome.tabs.query({});
    const tabsKey = reconcileTabsKey(tabs);
    const revision = graphMemory.revision();
    if (presenceReconciled && reconcileNoop?.tabs === tabsKey && reconcileNoop.revision === revision) {
      const result = await graphMemory.snapshot();
      tally(workerStats.stores, "noop reconcile", performance.now() - noopStart);
      return result;
    }
    reconcileNoop = null;
    let graph = await reloadGraph("runtime");
    const before = graph.tabToConversation;
    const live = liveConversationTabs(graph, tabs);
    const mapChanged = Object.keys(before).length !== Object.keys(live).length ||
      Object.entries(before).some(([id, conversationId]) => live[id] !== conversationId);
    graph.tabToConversation = live;
    // Sleeping tabs keep tasks open, but their replies need a fresh wake-up baseline.
    const openIds = new Set([...tabs.map(tabConversationId).filter(Boolean),
      ...Object.values(graph.agentSessions || {}).filter(s => s.open !== false).map(s => s.id)]);
    const nativeWait = Object.values(before).some(id => !openIds.has(id));
    if (nativeWait || Object.values(graph.nodes).some(n => n.user?.completionReason === "gpt_tab_closed" &&
        !n.user.accepted && n.user.status === "resolved")) graph = graphMemory.mutableCopy(graph);
    if (nativeWait) await applyNativeWaitIntents(graph);
    const suspendedReplies = suspendReplyChecks(graph, dormantConversationIds(tabs));
    const droppedReplies = pruneClosedReplyChecks(graph, openIds);
    let closedTasks = restoreLegacyWebClosures(graph);
    for (const id of new Set(Object.values(before)))
      closedTasks = closeConversationTasks(graph, id, openIds) || closedTasks;
    if (!mapChanged && !droppedReplies && !suspendedReplies && !closedTasks && presenceReconciled) {
      // A native-wait pass may change the returned copy without persisting it;
      // only a pure no-op is safe to replay from the cached graph.
      if (!nativeWait && graphMemory.revision() === revision) reconcileNoop = { tabs: tabsKey, revision };
      return graph;
    }
    let evidenceChanged = false;
    const conversationIds = new Set([
      ...(presenceReconciled ? [] : graph.conversationIds),
      ...Object.values(before), ...Object.values(live)
    ]);
    const keys = [...conversationIds].map(evidenceStorageKey);
    await visitRecords(keys, readLocal, async (key, raw) => {
      const conversationId = key.slice(EVIDENCE_PREFIX.length);
      const evidence = normalizeEvidence(raw, conversationId);
      const openTabs = Object.fromEntries(tabs
        .filter(tab => live[String(tab.id)] === conversationId)
        .map(tab => [String(tab.id), evidence.openTabs[String(tab.id)] || {
          tabId: tab.id, url: tab.url, title: tab.title || "",
          lastSeen: Date.now(), visible: Boolean(tab.active)
        }]));
      const previousIds = Object.keys(evidence.openTabs);
      const changed = previousIds.length !== Object.keys(openTabs).length ||
        previousIds.some(id => !openTabs[id]);
      if (changed) {
        evidence.openTabs = openTabs;
        evidence.auto.updatedAt = Date.now();
        await writeLocal({ [key]: evidence });
        evidenceChanged = true;
      }
      if (changed || mapChanged) {
        await syncAutoCollapse(graph, conversationId, !Object.keys(openTabs).length);
      }
    });
    // No-op reads must not generate storage events and endless panel reloads.
    if (mapChanged || droppedReplies || suspendedReplies || closedTasks || evidenceChanged) {
      await writeLocal({ [GRAPH_KEY]: graph });
      graphInitPromise = Promise.resolve(graph);
      notifyStateChanged(null);
    }
    presenceReconciled = true;
    return graph;
  });
}

function notifyStateChanged(conversationId) {
  if (activeWrite?.runtimeOnly) return;
  keepAwake.schedule();
  chrome.runtime
    .sendMessage({ type: "SG_STATE_CHANGED", conversationId })
    .catch(() => {});
}

async function configureSidePanel() {
  await chrome.sidePanel.setPanelBehavior({
    openPanelOnActionClick: true
  });
}
async function configureContextMenu() {
  await chrome.contextMenus.removeAll();
  chrome.contextMenus.create({
    id: FULL_GRAPH_MENU_ID,
    title: "打开完整分支树",
    contexts: ["action"]
  });
}

async function injectExistingTabs() {
  const tabs = await chrome.tabs.query({ url: CHATGPT_URL_PATTERNS });
  await Promise.all(
    tabs.filter(tab => !isDormantTab(tab)).map(async (tab) => {
      try {
        await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          files: new URL(tab.url).hostname === "claude.ai"
            ? ["panel-page.js", "content-claude.js", "content.js"] : ["panel-page.js", "content.js"]
        });
      } catch (error) {
        console.debug("[Cognitive Graph] 无法注入标签页", tab.id, error);
      }
    })
  );
}

// Reloading the extension unloads it for a moment; its open pages are then left on
// ERR_BLOCKED_BY_CLIENT and never recover on their own. Those pages are already dead,
// so refreshing them loses nothing.
async function reloadOwnPages() {
  const base = chrome.runtime.getURL("");
  const tabs = await chrome.tabs.query({});
  await Promise.all(tabs.filter(tab => (tab.url || tab.pendingUrl || "").startsWith(base))
    .map(tab => chrome.tabs.reload(tab.id).catch(() => {})));
}

chrome.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === "update") reloadOwnPages().catch(console.error);
  keepAwake.schedule(3000);
  configureSidePanel().catch(console.error);
  configureContextMenu().catch(console.error);
  reconcileOpenTabs().catch(console.error);
  injectExistingTabs()
    .then(() => runAllPendingSemantic())
    .then(() => requeueForVertexBackup())
    .catch(console.error);
});

chrome.runtime.onStartup.addListener(() => {
  keepAwake.schedule(3000);
  configureSidePanel().catch(console.error);
  configureContextMenu().catch(console.error);
  reconcileOpenTabs().catch(console.error);
  injectExistingTabs()
    .then(() => runAllPendingSemantic())
    .then(() => requeueForVertexBackup())
    .catch(console.error);
});
// Sessions that hit the 3-failure stop while gateway was down get one fresh
// round now that the Vertex backup lane exists. Runs once per profile.
// v2 (2026-11-14): the fast pass moved to Vertex only after gateway dropped
// gemini-3.8-flash-high (400 model_not_found never reached the backup).
// v3 (2026-11-18): the Vertex relay moved to the credit project. Sessions that hit
// the 3-failure stop on the old lane (daily $30 cap 429, old project billing 403)
// get one fresh round on the new one instead of holding reorganization back.
// v4 (2026-11-18): the reorganization hit its 3-failure stop on a batch split
// conflict that is now merged owner-first. It gets one fresh round too; the
// three-failure rule itself is unchanged.
// v5 (2026-11-18): same, after one mistyped edge ID stopped it at once; such
// operations are now dropped on their own (dropMissingReorganizationRefs).
async function requeueForVertexBackup() {
  const FLAG = "ctg:vertex-backup-requeue:v5";
  if ((await readLocal(FLAG))[FLAG]) return;
  const agents = (await readLocal(AGENT_SETTINGS_KEY))[AGENT_SETTINGS_KEY] || {};
  if (agents.enabled !== false && agents.semanticNew !== false) await retryFailedContent();
  const reorganization = await enqueueWrite(async () => {
    const graph = await reloadGraph();
    const fresh = { ...graph.reorganization, retryCount: 0, nextRetryAt: 0, retryable: true };
    if (reorganizationRetryDelay(graph.reorganization) !== null || reorganizationRetryDelay(fresh) === null) return false;
    Object.assign(graph.reorganization, { retryCount: 0, nextRetryAt: 0, retryable: true });
    await writeGraphRuntime({ [GRAPH_KEY]: graph });
    graphInitPromise = Promise.resolve(graph);
    notifyStateChanged(null);
    return true;
  });
  if (reorganization) scheduleReorganization(1800);
  await writeLocal({ [FLAG]: Date.now() });
}
chrome.contextMenus.onClicked.addListener((info) => {
  if (info.menuItemId !== FULL_GRAPH_MENU_ID) return;
  chrome.tabs.create({ url: chrome.runtime.getURL("graph.html") }).catch(console.error);
});

async function syncTabNavigation(tabId, tab) {
  return enqueueWrite(async () => {
    tab = await chrome.tabs.get(tabId).catch(() => null);
    const requestedId = liveConversationId(tab);
    const graph = await reloadGraph();
    const openBefore = openConversationIds(graph);
    const tabKey = String(tabId);
    const previousId = graph.tabToConversation[tabKey] || null;
    let detachedEvidence = null;

    if (previousId && previousId !== requestedId) {
      detachedEvidence = await detachTabFromConversation(
        graph,
        tabId,
        previousId
      );
    }

    if (requestedId && graph.conversationIds.includes(requestedId)) {
      const evidence = await loadEvidence(requestedId);
      const now = Date.now();
      const title =
        usablePageTitle(tab?.title) || evidence.auto.title || "未命名会话";
      evidence.source = {
        ...evidence.source,
        conversationId: requestedId,
        url: tab?.url || evidence.source.url,
        title,
        lastSeen: now
      };
      evidence.openTabs[tabKey] = {
        tabId,
        url: tab?.url || "",
        title,
        lastSeen: now,
        visible: tab?.active !== false
      };
      graph.tabToConversation[tabKey] = requestedId;
      await syncAutoCollapse(graph, requestedId, false);
      const writes = {
        [GRAPH_KEY]: graph,
        [evidenceStorageKey(requestedId)]: evidence
      };
      if (detachedEvidence) {
        writes[evidenceStorageKey(previousId)] = detachedEvidence;
      }
      await writeLocal(writes);
      graphInitPromise = Promise.resolve(graph);
      const openAfter = openConversationIds(graph);
      if (
        openBefore.size !== openAfter.size ||
        [...openBefore].some((id) => !openAfter.has(id))
      ) {
        schedulePriorityReview(80);
      }
      notifyStateChanged(requestedId);
      return;
    }

    if (detachedEvidence) {
      await writeLocal({
        [GRAPH_KEY]: graph,
        [evidenceStorageKey(previousId)]: detachedEvidence
      });
      graphInitPromise = Promise.resolve(graph);
      schedulePriorityReview(80);
      notifyStateChanged(previousId);
    }
  });
}
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (!["url", "discarded", "frozen", "status", "title"].some(key =>
      changeInfo[key] !== undefined)) return;
  keepAwake.schedule(1500);
  const navigation = changeInfo.url !== undefined
    ? syncTabNavigation(tabId, tab) : Promise.resolve();
  navigation.then(() => reconcileOpenTabs()).then(async graph => {
    const currentTab = await chrome.tabs.get(tabId).catch(() => null);
    const id = liveConversationId(currentTab);
    // Unfreezing/removing a sleep marker may keep the same document alive.
    // Capture its baseline now, before a later genuinely new reply arrives.
    if (tab.status !== "loading" && currentTab?.status === "complete" &&
        id && graph.replyChecks?.[id]?.awaitingBaseline) {
      return chrome.tabs.sendMessage(tabId, { type: "SG_CAPTURE_SNAPSHOT" }).catch(() => {});
    }
  }).catch(console.error);
});

chrome.tabs.onActivated.addListener(({ tabId }) => {
  markWebReplyVisited(tabId).catch(console.error);
});
chrome.windows.onFocusChanged.addListener((windowId) => {
  if (windowId === chrome.windows.WINDOW_ID_NONE) return;
  const visitedAt = Date.now();
  chrome.tabs.query({ windowId, active: true }).then(tabs =>
    tabs[0] && markWebReplyVisited(tabs[0].id, visitedAt)).catch(console.error);
});

chrome.tabs.onRemoved.addListener((tabId) => {
  removeTab(tabId).then(() => reconcileOpenTabs()).catch(console.error);
});
chrome.tabs.onReplaced.addListener(() => {
  reconcileOpenTabs().catch(console.error);
});

import { applySolLayout } from "./sol-layout.js";
// One-time replay of the 2026-11-04 Sol 6.1 high comparison layout (3 projects),
// with no model call. Cards changed since that run keep their newer state.
const SOL_LAYOUT_APPLIED_KEY = "ctg:sol-layout-20261104-applied:v1";
async function applyBundledSolLayout() {
  if ((await chrome.storage.local.get(SOL_LAYOUT_APPLIED_KEY))[SOL_LAYOUT_APPLIED_KEY]) return;
  const entries = await (await fetch(chrome.runtime.getURL("sol-layout-20261104.json"))).json();
  await enqueueWrite(async () => {
    const result = applySolLayout(await reloadGraph(), entries);
    const graph = result.graph;
    graph.reorganization = { ...graph.reorganization, movedNodeIds: result.movedNodeIds.slice(0, 2000) };
    await writeLocal({ [GRAPH_KEY]: graph, [SOL_LAYOUT_APPLIED_KEY]: { appliedAt: Date.now(),
      moved: result.movedNodeIds.length, retitled: result.retitled, skipped: result.skipped } });
    graphInitPromise = Promise.resolve(graph);
    notifyStateChanged(null);
  }, { label: "sol-layout" });
}
// The Sol layout above is the baseline the first focused run compares against.
async function seedReorganizationBaseline() {
  await enqueueWrite(async () => {
    const graph = await reloadGraph();
    if (graph.reorganization?.taskSignatures) return;
    graph.reorganization ||= {};
    const tasks = openTaskSnapshot(graph);
    const looseIds = [...collectOpenGraphIds(graph)].filter(id =>
      !owningTaskId(graph, graph.nodes[id]) && effectiveType(graph.nodes[id]) !== "Project");
    seedReorganizationScope(graph.reorganization, taskSignatures(graph, tasks.taskIds, looseIds));
    await writeLocal({ [GRAPH_KEY]: graph });
    graphInitPromise = Promise.resolve(graph);
  }, { label: "reorganization-baseline" });
}
applyBundledSolLayout().then(seedReorganizationBaseline).catch(console.error);

import { installGraphBridge } from "./focusflow-bridge.js";
import { importLocalTasks, applyLocalTaskReopens } from "./local-task-import.js";
import { assertDesktopTaskReview } from "./desktop-task-queue.js";
import { needsPlanRetirement, syncExecutionPlans } from "./execution-plan-sync.js";
// Retired features (2026-11-13): timed waiting reminders and the pre-smallsteps
// FocusFlow backup. Drop their leftover storage and alarm once per start.
chrome.storage.local.remove(["ctg:focusflow:before-smallsteps", "ctg:waiting-reminders:v1"]).catch(() => {});
chrome.alarms.clear("ctg-waiting-reminder").catch(() => {});
import { resolveInboxTask, hydrateInboxTasks, inboxTaskNodes } from "./inbox-task.js";
import { installTaskquayBridge } from "./taskquay-bridge.js";
import { backupPreference, priorityBackupInfo, recoverReplacedPreference, mergePreferenceAddition } from "./priority-backup.js";
async function importDailyTasks(tasks) {
  return enqueueWrite(async () => {
    const reopenRequested = tasks.some(task => task?.graph_reopen_request);
    const draft = await reloadGraph(reopenRequested ? undefined : "runtime");
    if (!reopenRequested) {
      draft.nodes = { ...draft.nodes };
      for (const id of new Set(tasks.map(t => t?.node_id)))
        if (Object.hasOwn(draft.nodes, id)) draft.nodes[id] = cloneGraphValue(draft.nodes[id]);
    }
    const { graph, changed } = importLocalTasks(draft, tasks);
    const stored = tasks.some(task => task?.graph_reopen_request)
      ? await readLocal([AUTOCOLLAPSED_KEY, ACCEPTED_KEY]) : {};
    const reopen = applyLocalTaskReopens(graph, tasks,
      { autoCollapsed: stored[AUTOCOLLAPSED_KEY], owners: stored[ACCEPTED_KEY] });
    if (changed || reopen.changed) {
      await writeLocal({ [GRAPH_KEY]: graph, ...(reopen.reopened.length ? {
        [AUTOCOLLAPSED_KEY]: reopen.autoCollapsed, [ACCEPTED_KEY]: reopen.owners,
      } : {}) });
      graphInitPromise = Promise.resolve(graph);
      notifyStateChanged(null);
    }
    return changed || reopen.changed;
  }, {priority:"interactive", label:"daily-task-import"});
}
async function importExecutionPlans(tasks) {
  return enqueueWrite(async () => {
    const current = await graphMemory.snapshot();
    if (!needsPlanRetirement(current)) return false;
    const graph = graphMemory.mutableCopy(current);
    if (!syncExecutionPlans(graph, tasks)) return false;
    await writeLocal({ [GRAPH_KEY]: graph });
    graphInitPromise = Promise.resolve(graph);
    notifyStateChanged(null);
    return true;
  }, { priority: "interactive", label: "execution-plan-import" });
}
const graphBridge = installGraphBridge({ getGraph: reconcileOpenTabs, readGraph: () => graphMemory.snapshot(),
  readActiveGraph: () => graphMemory.active(), patchNode, focusNode, importDailyTasks, importExecutionPlans,
  rewardTransaction: operation => enqueueWrite(operation, { priority: "interactive", label: "reward-ledger" }),
  saveTaskReward, consumeSavedReward, reviewConsole, acknowledgeReply, writeQueueStatus });
const taskquayBridge = installTaskquayBridge({ getGraph: reloadGraph, patchNode });
// Herdr child agents (spawned_by) stay out of the graph; earlier imports are removed once.
let childPurgeKey = "", childPurgeAt = 0;
async function purgeChildAgentGraph(liveChildIds) {
  const key = [...liveChildIds].sort().join("|");
  const sessions = await graphMemory.sessions();
  const known = childAgentConversationIds({ agentSessions: sessions }, liveChildIds);
  const due = key !== childPurgeKey || Date.now() - childPurgeAt > 600000;
  if (!known.size || (!due && ![...known].some(id => sessions[id]))) return;
  return enqueueWrite(async () => {
    const graph = await reloadGraph();
    const ids = childAgentConversationIds(graph, liveChildIds);
    childPurgeKey = key; childPurgeAt = Date.now();
    if (!hasChildAgentTraces(graph, ids) && !Object.values(graph.nodes || {}).some(node =>
      [...(node.auto?.messageRefs || []), ...(node.user?.messageRefs || [])].some(ref => ids.has(ref?.conversationId))))
      return;
    const { removed, deleted, stripped } = purgeChildAgentSessions(graph, ids);
    if (!removed.length && !deleted.length && !stripped) return;
    await writeLocal({ [GRAPH_KEY]: graph });
    await chrome.storage.local.remove([...ids].map(evidenceStorageKey));
    graphInitPromise = Promise.resolve(graph);
    if (deleted.length) schedulePriorityReview(250);
    notifyStateChanged(null);
    console.info("[herdr] child agents purged", { sessions: removed.length, cards: deleted.length, stripped });
  }, { priority: "interactive", label: "herdr-child-purge" });
}
const herdrSources = installHerdrSources({
  ensureOffscreen: ensureOffscreenDocument,
  service: (route, body) => taskquayBridge.sourceRequest(route, body),
  evidence: loadEvidence,
  getSessions: async () => Object.values(await graphMemory.sessions()),
  purgeChildren: purgeChildAgentGraph,
  closed: (id, observedAt) => enqueueWrite(async () => {
    const graph = await reloadGraph(), session = graph.agentSessions?.[id];
    if (!session) return;
    Object.assign(session, { open: false, dormant: false, closedAt: observedAt, observedAt,
      closureEvidence: { version: 2, kind: "explicit-close", conversationId: id, closedAt: observedAt } });
    closeConversationTasks(graph, id, openSourceConversationIds(graph), observedAt, "agent_session_closed",
      { version: 2, kind: "explicit-close", conversationId: id, closedAt: observedAt });
    await writeLocal({ [GRAPH_KEY]: graph });
    graphInitPromise = Promise.resolve(graph); notifyStateChanged(null);
  }, { priority: "interactive", label: "agent-explicit-close" }),
  state: async conversationId => {
    const graph = await graphMemory.snapshot();
    const stored = await readLocal(CONSOLE_KEYS);
    const taskId = graph.bindings?.[conversationId]?.taskId;
    const review = consoleSnapshot(graph, { focusflow: stored["ctg:focusflow:v1"],
      taskquay: stored[TASKQUAY_KEY], web: stored["ctg:web-tasks:v1"] })
      .rows.find(row => row.id === `task:${taskId}`);
    const nativeAcceptance = { conversationId, revision: nativeReviewRevision(graph, conversationId), reviewable: false };
    try { assertNativeAcceptance(graph, nativeAcceptance); nativeAcceptance.reviewable = true; } catch {}
    return { sessions: Object.values(graph.agentSessions || {}),
      session: graph.agentSessions?.[conversationId] || null,
      evidence: conversationId ? await loadEvidence(conversationId) : null,
      content: conversationId ? contentStatus(await loadEvidence(conversationId)) : null,
      taskId: taskId || null, task: graph.nodes[taskId] || null, review: review || null, nativeAcceptance,
      reply: graph.replyChecks?.[conversationId] || null,
      waiting: manualWaiting(graph, graph.nodes[graph.bindings?.[conversationId]?.taskId]) };
  },
  presence: (sessions, observedAt, options) => enqueueWrite(async () => {
    const projection = await graphMemory.presence(), liveIds = new Set(sessions.map(s => s.id));
    const mayClose = options?.confirmed !== false && Object.values(projection.agentSessions).some(s =>
      s.open !== false && !s.dormant && !liveIds.has(s.id));
    let graph = mayClose ? await reloadGraph() : projection;
    const before = agentSessionsSignature(graph.agentSessions || {});
    const beforeReplies = JSON.stringify(graph.replyChecks);
    const persistedAt = Math.max(0, ...Object.values(graph.agentSessions || {}).map(s => s.observedAt || 0));
    const closed = reconcileAgentPresence(graph, sessions, observedAt, options);
    for (const session of sessions) {
      graph.agentSessions ||= {};
      const previous = graph.agentSessions[session.id];
      graph.agentSessions[session.id] = { ...previous, ...session, observedAt, open: true,
        sidebarStateAt: previous?.state === session.state ? previous.sidebarStateAt || observedAt : observedAt };
      if (session.dormant) suspendReplyChecks(graph, new Set([session.id]));
    }
    const changed = before !== agentSessionsSignature(graph.agentSessions);
    if (closed.length || beforeReplies !== JSON.stringify(graph.replyChecks)) {
      if (!graph.nodes) graph = { ...await reloadGraph(),
        agentSessions: graph.agentSessions, replyChecks: graph.replyChecks };
      await writeLocal({ [GRAPH_KEY]: graph });
      graphInitPromise = Promise.resolve(graph); notifyStateChanged(null);
    } else if (changed || observedAt - persistedAt >= 30000) {
      await writeLocal({ [AGENT_SESSIONS_KEY]: graph.agentSessions });
      if (changed) notifyStateChanged(null);
    }
  }, { priority: "interactive", label: "herdr-presence" }),
  ingest: batch => enqueueWrite(async () => {
    const graph = await reloadGraph("runtime"), id = batch.session.id;
    const priorTaskId = graph.bindings?.[id]?.taskId;
    const existingTaskId = priorTaskId || batch.taskId;
    const exactBefore = JSON.stringify(graph.nodes[existingTaskId]);
    const taskSignature = node => JSON.stringify(node, (key, value) => key === "updatedAt" ? undefined : value);
    const beforeTask = taskSignature(graph.nodes[priorTaskId]);
    const beforeConversationCount = graph.conversationIds.length;
    const evidence = await loadEvidence(id), initial = !evidence.auto?.agentInitialComplete;
    const before = JSON.stringify({ session: agentSessionsSignature(graph.agentSessions?.[id]),
      revision: evidence.auto?.agentRevision, cursor: evidence.auto?.agentCursor,
      questions: evidence.auto?.agentQuestions, scanComplete: evidence.auto?.agentScanComplete });
    const previousEvidence = structuredClone(evidence);
    const url = chrome.runtime.getURL("agent-session.html") + "?conversation=" + encodeURIComponent(id);
    evidence.source = { ...evidence.source, conversationId: id, title: batch.session.title,
      sourceType: "herdr", agent: batch.session.agent, url };
    evidence.auto.title = batch.session.title;
    const messages = batch.messages || [];
    const migrated = initializeAgentContent(evidence);
    if (migrated) graph.reorganization.historyPending = true;
    const changed = upsertMessages(evidence, messages, false);
    if (changed.length) Object.assign(evidence.semantic,
      { retryCount: 0, nextRetryAt: 0, retryable: true, lastError: "" });
    let removed = false;
    if (batch.messageIds && batch.complete) {
      const live = new Set(batch.messageIds);
      for (const messageId of Object.keys(evidence.messages))
        if (!live.has(messageId)) { delete evidence.messages[messageId]; removed = true; }
      pruneContentRecords(evidence);
      const current = graph.replyChecks?.[id];
      if (current?.messageId && !live.has(current.messageId)) delete graph.replyChecks[id];
    }
    const allMessages = Object.values(evidence.messages).sort((a,b) =>
      (a.source?.locator?.ordinal ?? a.auto.order) - (b.source?.locator?.ordinal ?? b.auto.order))
      .map(m => ({ id: m.id, ...m.source, streaming: m.auto.streaming }));
    const priorNodes = graph.nodes;
    graph.nodes = { ...priorNodes };
    const lastUser = allMessages.findLast(message => message.role === "user");
    for (const key of new Set([existingTaskId, `herdr_task_${id}`,
      ...(lastUser ? [`herdr_task_${id}_${lastUser.id}`] : [])]))
      if (Object.hasOwn(priorNodes, key)) graph.nodes[key] = cloneGraphValue(priorNodes[key]);
    const { nodeId, restored } = hydrateAgentSession(graph, batch.session, allMessages, {
      taskId: batch.taskId, complete: batch.complete && !batch.session.sourceError });
    if (batch.revision) graph.agentSessions[id].contentRevision = batch.revision;
    if (batch.messageIds && batch.complete && nodeId) {
      const live = new Set(batch.messageIds), node = graph.nodes[nodeId];
      node.auto.messageRefs = (node.auto.messageRefs || []).filter(ref =>
        ref.conversationId !== id || live.has(ref.messageId));
    }
    const replyChanged = batch.complete && !batch.session.dormant &&
      recordReplyChecks(graph, previousEvidence, allMessages, initial);
    if (batch.complete) evidence.auto.agentInitialComplete = true;
    evidence.auto.agentScanComplete = Boolean(batch.complete && !batch.session.sourceError);
    evidence.auto.agentRevision = batch.revision || evidence.auto.agentRevision;
    evidence.auto.agentCursor = batch.cursor ?? evidence.auto.agentCursor;
    evidence.auto.agentQuestions = batch.questions || [];
    const after = JSON.stringify({ session: agentSessionsSignature(graph.agentSessions[id]),
      revision: evidence.auto.agentRevision, cursor: evidence.auto.agentCursor,
      questions: evidence.auto.agentQuestions, scanComplete: evidence.auto.agentScanComplete });
    const taskChanged = beforeTask !== taskSignature(graph.nodes[nodeId]) ||
      beforeConversationCount !== graph.conversationIds.length || priorTaskId !== graph.bindings?.[id]?.taskId;
    const evidenceChanged = agentEvidenceChanged(previousEvidence, evidence);
    if (migrated || changed.length || removed || before !== after || replyChanged || restored || taskChanged || evidenceChanged) {
      const counted = !initial && recordCompletedAssistantReplies(graph, id, changed);
      // hydrateAgentSession can touch the existing card and its returned
      // continuation. Unknown/new targets and all node changes take the full path.
      const sameNodes = (nodeId == null || (nodeId === existingTaskId && exactBefore !== undefined)) &&
        exactBefore === JSON.stringify(graph.nodes[existingTaskId]);
      if (sameNodes) graph.nodes = priorNodes;
      await (sameNodes ? writeGraphRuntime : writeLocal)({ [GRAPH_KEY]: graph,
        ...(evidenceChanged ? { [evidenceStorageKey(id)]: evidence } : {}) });
      graphInitPromise = Promise.resolve(graph); notifyStateChanged(id);
      if (counted && graph.reorganization.pendingThreshold) void scheduleReorganizationRetry(1400);
    }
    if (nodeId && graph.agentSessions[id].hasTask && batch.semanticNew && batch.complete && !batch.session.sourceError &&
        evidence.semantic.retryable !== false && Number(evidence.semantic.retryCount || 0) < 3 &&
        Date.now() >= Number(evidence.semantic.nextRetryAt || 0) && pendingMessages(evidence).length)
      scheduleSemantic(id, semanticDelay(pendingMessages(evidence)));
    return { ok: true, nodeId };
  }, { label: "herdr-source" }),
});
import { installPanelAutomation } from "./panel-automation.js";
installPanelAutomation();
import { installCloudSync } from "./cloud-sync.js";
import { assertCompletable, assertDeletable, phoneActionNodeId } from "./phone-actions.js";

/// Applies one phone intent through the same primitives the desktop UI uses, so
/// Taskquay session closing, acceptance bookkeeping and rewards stay consistent.
async function runPhoneAction(action) {
  const nodeId = action.targetId || phoneActionNodeId(action);
  if (action.type === "complete_task") {
    assertCompletable(await reloadGraph(), nodeId);
    await setAcceptance({ nodeIds: [nodeId], accepted: true });
    await patchNode({ nodeId, patch: { status: "resolved", waiting: false } });
    return { ok: true, message: "已完成并验收" };
  }
  if (action.type === "cancel_waiting") {
    assertDeletable(await reloadGraph(), nodeId);
    await patchNode({ nodeId, patch: { waiting: false } });
    return { ok: true, message: "已取消等待标记" };
  }
  if (action.type === "delete_task") {
    assertDeletable(await reloadGraph(), nodeId);
    await deleteNode({ nodeId });
    return { ok: true, message: "已删除任务" };
  }
  if (action.type === "delete_inbox") {
    await deleteInboxItem({ id: nodeId });
    return { ok: true, message: "已删除 Inbox 条目" };
  }
  throw new Error("不支持的手机操作");
}

installCloudSync({
  getGraph: () => graphMemory.snapshot(),
  addInboxItem,
  completeInboxItem,
  phoneAction: runPhoneAction
});

chrome.runtime.onMessage.addListener(message => {
  tally(workerStats.messages, String(message?.type || "unknown").slice(0, 60));
});
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type?.startsWith("SG_FF_")) return false;
  if (message?.type?.startsWith("SG_PANEL_")) return false;
  let operation;

  switch (message?.type) {
    case "SG_REWARD_CONSUME":
      if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL(""))) {
        operation = Promise.reject(new Error("只允许 Graph 界面消耗奖励"));
      } else operation = consumeSavedReward(message.payload?.nodeId, message.payload?.complexity);
      break;
    case "SG_ACK_REPLY":
    case "SG_CONSOLE_REVIEW":
      if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL("")))
        operation = Promise.reject(new Error("只允许扩展界面人工验收"));
      else operation = message.type === "SG_CONSOLE_REVIEW" ? reviewConsole(message.payload || {}) :
        acknowledgeReply(message.payload || {});
      break;
    case "SG_PREVIEW_SOURCE_STEPS":
      operation = sourceSteps(message.payload || {});
      break;
    case "SG_ADD_SOURCE_STEPS":
      operation = sourceSteps(message.payload || {}, true);
      break;
    case "SG_BACKUP_PRIORITY":
      operation = loadPrioritySettings().then(async settings => {
        const row = await backupPreference(settings.preferenceText, "手动导出", true);
        return { ok: true, file: await priorityBackupInfo(row.text) };
      });
      break;
    case "SG_SHOW_PRIORITY_BACKUP":
      operation = loadPrioritySettings().then(async settings => {
        const file = await priorityBackupInfo(settings.preferenceText);
        if (!file?.path) throw new Error("请先连接后台并保存偏好");
        const cfg = (await readLocal("ctg:focusflow:v1"))["ctg:focusflow:v1"];
        const response = await fetch("http://127.0.0.1:8767/api/session-graph/preferences/open", {
          method: "POST", headers: { "X-Session-Graph-Token": cfg?.token || "" },
        });
        if (!response.ok) throw new Error("无法打开备份目录，请检查后台连接");
        return { ok: true };
      });
      break;
    case "SG_SESSION_SNAPSHOT":
    case "SG_MESSAGE_BATCH":
    case "SG_SESSION_META":
      operation = handleContentUpdate(
        message.payload || {},
        sender,
        message.type
      );
      break;
    case "SG_GET_STATE":
      operation = (message.payload?.scope === "active" ? getActiveState() :
        message.payload?.scope === "history" ? getHistoryState() : getFullState())
        .then((state) => ({ ok: true, state }));
      break;
    case "SG_GET_ACTIVE_GRAPH":
      operation = enqueueWrite(async () => {
        const graph = activeGraph(await reloadGraph());
        await chrome.storage.local.set({ [ACTIVE_GRAPH_KEY]: await encodeGraphSnapshot(graph) });
        return { ok: true, graph };
      }, { label: "active-view-migration" });
      break;
    case "SG_GET_WRITE_STATUS":
      operation = Promise.resolve({ ok: true, status: writeQueueStatus() });
      break;
    case "SG_GET_NODE_DETAILS":
      operation = getNodeDetails(message.payload?.nodeId).then((details) => ({
        ok: true,
        details
      }));
      break;
    case "SG_GET_AGENT_TASK_DETAILS":
      operation = getAgentTaskDetails(message.payload?.nodeId).then(details => ({
        ok: true, details
      }));
      break;
    case "SG_PATCH_NODE":
      operation = patchNode(message.payload || {});
      break;
    case "SG_GET_EDIT_RESULT":
      operation = (async () => {
        const payload = message.payload || {};
        const receipt = (await readLocal(editResultKey(payload.mutationId)))[editResultKey(payload.mutationId)];
        const graph = payload.targetNodeId ? await graphMemory.snapshot() : null;
        const mergedInto = graph?.nodes[payload.nodeId]?.user?.mergedInto || graph?.nodes[payload.nodeId]?.auto?.mergedInto;
        return { ok: true, committed: Boolean(receipt) || Boolean(payload.targetNodeId && mergedInto === payload.targetNodeId), receipt };
      })();
      break;
    case "SG_SET_ACCEPTANCE":
      operation = setAcceptance(message.payload || {});
      break;
    case "SG_COMPLETE_MANUALLY":
      if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL(""))) {
        operation = Promise.reject(new Error("只允许 Graph 界面手动完成任务"));
        break;
      }
      operation = (async () => {
        const nodeId = message.payload?.nodeId;
        const graph = await reloadGraph();
        if (!graph.nodes[nodeId] || isNodeHidden(graph.nodes[nodeId])) throw new Error("任务不存在或已删除");
        const nodeIds = [nodeId, ...subtreeIds(graph, nodeId)];
        const questions = (graph.priority?.questions || []).filter(q => nodeIds.includes(q.taskId)).map(q => q.id);
        await setAcceptance({ nodeIds: [nodeId], accepted: true });
        // Local completion is durable. Slow remote cleanup continues through
        // the outbox instead of holding the UI's 15-second request open.
        let timer;
        try {
          const cleanup = await Promise.race([
            taskquayBridge.completeNodes(nodeIds),
            new Promise(resolve => { timer = setTimeout(() =>
              resolve({ queues: [], pending: true, errors: [] }), 1500); }),
          ]);
          return { ok: true, nodeId, questions, ...cleanup };
        } finally { clearTimeout(timer); }
      })();
      break;
    case "SG_EVIDENCE_RETENTION":
      operation = runEvidenceRetention();
      break;
    case "SG_AGENT_CLOSURE_RECOVERY":
      if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL(""))) {
        operation = Promise.reject(new Error("只允许 Graph 界面预览或恢复任务"));
        break;
      }
      operation = enqueueWrite(async () => {
        const graph = await reloadGraph(), payload = message.payload || {};
        if (payload.action !== "restore") return { ok: true, candidates: legacyClosureCandidates(graph) };
        const stored = await readLocal([AUTOCOLLAPSED_KEY, ACCEPTED_KEY]);
        const result = restoreLegacyClosures(graph, payload.candidates, {
          autoCollapsed: stored[AUTOCOLLAPSED_KEY], owners: stored[ACCEPTED_KEY],
        });
        await writeLocal({ [GRAPH_KEY]: graph, [AUTOCOLLAPSED_KEY]: result.autoCollapsed, [ACCEPTED_KEY]: result.owners });
        graphInitPromise = Promise.resolve(graph); notifyStateChanged(null);
        return { ok: true, restored: result.restored };
      }, { priority: "interactive", label: "legacy-closure-recovery" });
      break;
    case "SG_CREATE_NODE":
      operation = createNode(message.payload || {});
      break;
    case "SG_REPARENT_NODE":
      operation = reparentNode(message.payload || {});
      break;
    case "SG_DELETE_NODE":
      operation = deleteNode(message.payload || {});
      break;
    case "SG_UNDELETE_NODE":
      operation = undeleteNode(message.payload || {});
      break;
    case "SG_SET_FOCUS":
      operation = focusNode(message.payload || {});
      break;
    case "SG_MOVE_NODE":
      operation = moveNode(message.payload || {});
      break;
    case "SG_MERGE_NODE":
      operation = mergeNode(message.payload || {});
      break;
    case "SG_ACTIVATE_NODE":
      operation = activateNode(message.payload || {});
      break;
    case "SG_OPEN_EVIDENCE":
      operation = openEvidence(message.payload || {});
      break;
    case "SG_ADD_INBOX":
      operation = addInboxItem(message.payload || {});
      break;
    case "SG_CLAIM_CAPTURE":
      operation = captureSurface.claim(sender.tab);
      break;
    case "SG_RESUME_CAPTURES":
      operation = captureConsumer.resume().then(() => ({ ok: true }));
      break;
    case "SG_DELETE_INBOX":
      operation = deleteInboxItem(message.payload || {});
      break;
    case "SG_SET_INBOX_PRIORITY":
      operation = setInboxItemPriority(message.payload || {});
      break;
    case "SG_RESOLVE_INBOX_TASK":
      operation = enqueueWrite(async () => {
        const inbox = normalizeInbox((await readLocal(INBOX_KEY))[INBOX_KEY]);
        const item = inbox.items.find(item => item.id === message.payload?.id);
        if (!item) throw new Error("这条 Inbox 已不存在");
        const result = resolveInboxTask(await reloadGraph(), item);
        await writeLocal({ [GRAPH_KEY]: result.graph });
        graphInitPromise = Promise.resolve(result.graph);
        notifyStateChanged(null);
        return { ok: true, nodeId: result.nodeId };
      }, { priority: "interactive", label: "inbox-task-resolve" });
      break;
    case "SG_RESTORE_EXCLUDED_TASK":
      operation = restoreExcludedTask(message.payload || {});
      break;
    case "SG_SET_PRIORITY_ORDER":
      operation = setPriorityOrder(message.payload || {});
      break;
    case "SG_RUN_PRIORITY_REVIEW":
      operation = runPriorityReview();
      break;
    case "SG_RUN_REORGANIZATION":
      operation = runReorganization(message.payload || {});
      break;
    case "SG_SAVE_PRIORITY_PREFERENCES":
      operation = savePriorityPreferences(message.payload || {});
      break;
    case "SG_APPLY_PRIORITY_DIFF":
      operation = applyPriorityPreferenceDiff();
      break;
    case "SG_DISMISS_PRIORITY_DIFF":
      operation = dismissPriorityPreferenceDiff();
      break;
    case "SG_ANSWER_PRIORITY_QUESTION":
      operation = answerPriorityQuestion(message.payload || {});
      break;
    case "SG_RUN_PENDING_SEMANTIC":
      operation = runAllPendingSemantic({ manual: true });
      break;
    case "SG_RETRY_FAILED_CONTENT":
      operation = retryFailedContent().then(result => {
        if (result.count) void scheduleReorganizationRetry(1000);
        return result;
      });
      break;
    case "SG_REBUILD_AUTO_RELATIONS":
      operation = rebuildAutoRelations();
      break;
    case "SG_OFFSCREEN_ANALYZE":
      return false;
    default:
      return false;
  }

  operation
    .then((result) => sendResponse(result))
    .catch((error) => {
      console.error("[Cognitive Graph]", error);
      sendResponse({ ok: false, error: error.message || String(error) });
    });
  return true;
});
