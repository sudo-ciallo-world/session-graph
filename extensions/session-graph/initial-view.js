import { normalizeGraph, inboxConversationNodeIds, emptyGraph } from "./graph-core.js";
import { liveConversationTabs } from "./tab-presence.js";
import { WEB_CHAT_PATTERNS } from "./web-source.js";
import { createViewSnapshotReader, VIEW_STORAGE_KEYS } from "./view-snapshot.js";
import { decodeGraphSnapshot, mergeAgentSessions, AGENT_SESSIONS_KEY, GRAPH_STORAGE_KEY,
  ACTIVE_GRAPH_KEY, GRAPH_ARCHIVE_KEY, releaseDecodedGraph, withGraphArchive } from "./graph-storage.js";
import { overlayCaptureItems, readCaptureRecords } from "./capture-receipts.js";
import { readGraphStorage, mergeGraphRuntime } from "./graph-runtime.js";

const activeSnapshots = createViewSnapshotReader(keys => readGraphStorage(keys),
  VIEW_STORAGE_KEYS.map(key => key === GRAPH_STORAGE_KEY ? ACTIVE_GRAPH_KEY : key));
let historySnapshots = null;
let listening = false;
let previousSource = null;
export function releaseHistoryView() {
  historySnapshots = null;
  if (previousSource?.key === GRAPH_STORAGE_KEY) previousSource = null;
  releaseDecodedGraph();
}

// First paint must not wait behind the worker's evidence-write queue, history
// scans, model recovery or backup I/O. Detailed counts arrive in SG_GET_STATE.
export async function readInitialView(previous = null, shape = graph => graph, { includeHistory = false } = {}) {
  if (!listening) {
    chrome.storage.onChanged.addListener((changes, area) => {
      activeSnapshots.acceptChanges(changes, area);
      historySnapshots?.acceptChanges(changes, area);
    });
    listening = true;
  }
  if (!includeHistory) releaseHistoryView();
  else historySnapshots ||= createViewSnapshotReader(keys => readGraphStorage(keys),
    [...VIEW_STORAGE_KEYS, GRAPH_ARCHIVE_KEY]);
  const snapshots = includeHistory ? historySnapshots : activeSnapshots;
  const graphKey = includeHistory ? GRAPH_STORAGE_KEY : ACTIVE_GRAPH_KEY;
  const [stored, tabs, receipts] = await Promise.all([
    snapshots.read(),
    chrome.tabs.query({ url: WEB_CHAT_PATTERNS }),
    readCaptureRecords(chrome.storage.local),
  ]);
  // One-time upgrade of an old profile. Only the worker reads the archive.
  if (!stored[graphKey] && !includeHistory) {
    const response = await chrome.runtime.sendMessage({ type: "SG_GET_ACTIVE_GRAPH" });
    if (!response?.ok) throw new Error(response?.error || "无法读取活动任务");
    stored[graphKey] = response.graph;
  }
  if (!stored[graphKey] && !Object.keys(receipts).length) return null;
  const encoded = stored[graphKey];
  const source = encoded?.data || encoded;
  const reusable = previous?.graph && previousSource?.graph && previousSource.key === graphKey && previousSource.source === source;
  // A runtime-only notification must not parse the same multi-megabyte base again.
  // The full graph keeps its closed parts in a separate archive key.
  let base = reusable ? { ...previousSource.graph } :
    await withGraphArchive(await decodeGraphSnapshot(encoded), stored[GRAPH_ARCHIVE_KEY]);
  if (reusable && previousSource.runtimeBase) base._graphRuntimeBase = previousSource.runtimeBase;
  if (reusable && previousSource.sessionsVersion) base.agentSessionsStorageVersion = previousSource.sessionsVersion;
  const sessionsVersion = base?.agentSessionsStorageVersion;
  let graph = mergeAgentSessions(mergeGraphRuntime(base, stored), stored[AGENT_SESSIONS_KEY]) || emptyGraph();
  if (!reusable) graph = normalizeGraph(graph);
  previousSource = { key: graphKey, source, graph, runtimeBase: base?._graphRuntimeBase, sessionsVersion };
  graph.tabToConversation = liveConversationTabs(graph, tabs);
  // Shape before any whole-graph scan below so a pruned view stays cheap.
  graph = shape(graph);
  const tabsByConversation = new Map();
  for (const tab of tabs) {
    const id = graph.tabToConversation[String(tab.id)];
    if (!id) continue;
    if (!tabsByConversation.has(id)) tabsByConversation.set(id, []);
    tabsByConversation.get(id).push(tab);
  }
  const conversations = {};
  for (const id of graph.conversationIds) {
    const openTabs = tabsByConversation.get(id) || [];
    conversations[id] = {
      ...previous?.conversations?.[id],
      id, title: openTabs[0]?.title || previous?.conversations?.[id]?.title || "会话统计加载中",
      url: openTabs[0]?.url || previous?.conversations?.[id]?.url || "", openTabs,
      messageCount: previous?.conversations?.[id]?.messageCount || 0,
      pendingCount: previous?.conversations?.[id]?.pendingCount || 0,
      binding: graph.bindings[id] || null
    };
  }
  const inbox = overlayCaptureItems(stored["ctg:inbox:v1"] || { items: [] }, receipts);
  inbox.pendingCount = inbox.items.filter(item => item.text?.trim() &&
    item.processedSignature !== item.text).length;
  conversations["ctg-inbox"] = {
    id: "ctg-inbox", title: "Inbox", virtualOpen: true, openTabs: [],
    messageCount: inbox.items.length, pendingCount: inbox.pendingCount,
    nodeIds: [...inboxConversationNodeIds(graph)],
  };
  return { graph, conversations, inbox,
    priorityPreferences: stored["ctg:priority-settings:v1"]?.preferenceText || "",
    priorityPreferencesFile: previous?.priorityPreferencesFile || null,
    statsLoading: previous ? Boolean(previous.statsLoading) : true };
}
