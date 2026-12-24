import {
  effectiveStatus,
  effectiveSummary,
  effectiveTitle,
  effectiveType,
  effectiveUserPriority,
  waitingTaskNodes
} from "./graph-core.js";
import { bootstrapLocalConnections } from "./local-connections.js";
import { phoneActionNodeId, PHONE_ACTIONS } from "./phone-actions.js";
import { openReplyConversationIds, sidebarReplyBadge, sidebarReplyRows } from "./reply-checks.js";
import { pendingSource } from "./pending-source.js";
import { AGENT_SESSIONS_KEY, agentSessionsSignature } from "./graph-storage.js";

const CONFIG_KEY = "ctg:cloud-sync:v1";
const GRAPH_KEY = "ctg:graph:v2";
const INBOX_KEY = "ctg:inbox:v1";
const ALARM_NAME = "ctg-cloud-sync";
const MAX_SUMMARY = 2400;

let syncPromise = null;
let scheduledTimer = null;
let scheduledAt = 0, lastSyncStartedAt = -Infinity, waitingForSync = false;

function cleanEndpoint(value) {
  const url = new URL(String(value || "").trim());
  if (url.protocol !== "http:") {
    throw new Error("云同步只接受 Tailscale 私网 HTTP 地址");
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error("云同步地址不能包含账号、查询参数或片段");
  }
  url.pathname = url.pathname.replace(/\/+$/, "");
  return url.toString().replace(/\/$/, "");
}

function normalizeConfig(value) {
  return {
    enabled: value?.enabled === true,
    endpoint: typeof value?.endpoint === "string" ? value.endpoint : "",
    token: typeof value?.token === "string" ? value.token : "",
    deviceId:
      typeof value?.deviceId === "string" && value.deviceId
        ? value.deviceId
        : crypto.randomUUID(),
    lastSyncedAt: Number(value?.lastSyncedAt) || 0,
    lastError: typeof value?.lastError === "string" ? value.lastError : ""
  };
}

async function loadConfig() {
  const stored = await chrome.storage.local.get(CONFIG_KEY);
  return normalizeConfig(stored[CONFIG_KEY]);
}

async function saveConfig(config) {
  await chrome.storage.local.set({ [CONFIG_KEY]: normalizeConfig(config) });
}

function publicConfig(config) {
  return {
    enabled: config.enabled,
    endpoint: config.endpoint,
    tokenConfigured: Boolean(config.token),
    lastSyncedAt: config.lastSyncedAt,
    lastError: config.lastError
  };
}

function compact(value, max = MAX_SUMMARY) {
  return String(value || "").slice(0, max);
}

function waitingSnapshot(graph) {
  return waitingTaskNodes(graph).map((node) => ({
    id: String(node.id || ""),
    title: compact(effectiveTitle(node), 500),
    summary: compact(effectiveSummary(node)),
    type: effectiveType(node),
    priority: effectiveUserPriority(node) || "",
    waiting: true,
    waitingReminder: compact(node.user?.waitingReminder || "", 120),
    status: effectiveStatus(node),
    executionRoute: node.user?.executionRoute || "assist",
    executionPhase: node.user?.executionPhase || "",
    accepted: Boolean(node.user?.accepted),
    locked: Boolean(node.user?.locked)
  }));
}

function informationalSnapshot(graph, now = Date.now()) {
  return sidebarReplyRows(graph, openReplyConversationIds(graph), now)
    .filter((row) => row?.section === "informational")
    .map((row) => {
      const source = pendingSource(row);
      return {
        id: String(row.conversationId || ""),
        title: compact(row.title || row.conversationTitle || "未命名会话", 500),
        preview: compact(row.preview, 1000),
        sourceLabel: compact(source.label, 80),
        sourceKind: compact(row.sourceKind, 40),
        agentKind: compact(row.agentKind, 40),
        agentState: compact(row.agentState, 40),
        badge: compact(sidebarReplyBadge(row), 80),
        completedAt: Number(row.completedAt) || 0,
        queueRank: Number(row.queueRank) || 0
      };
    });
}

export function graphSnapshot(graph, inbox, deviceId) {
  const waitingItems = waitingSnapshot(graph);
  return {
    version: 1,
    deviceId,
    generatedAt: Date.now(),
    // Lets the phone tell "queued because you are away" apart from "queued
    // because the desktop extension is still an older build".
    capabilities: ["phone_actions", "sidebar_projection"],
    extensionVersion: globalThis.chrome?.runtime?.getManifest?.().version || "",
    // Keep the v1 envelope for older servers, without uploading the task tree.
    projection: "sidebar-only",
    nodes: waitingItems,
    waitingItems,
    informationalItems: informationalSnapshot(graph),
    inboxItems: (inbox?.items || []).slice(0, 500).map((item) => ({
      id: String(item.id || ""),
      text: compact(item.text, 4000),
      priority: String(item.priority || ""),
      source: String(item.source || "extension"),
      processed: item.processedSignature === String(item.text || ""),
      capturedAt: Number(item.capturedAt) || Date.now()
    }))
  };
}

async function api(config, path, options = {}) {
  const response = await fetch(`${config.endpoint}${path}`, {
    ...options,
    cache: "no-store",
    headers: {
      Authorization: `Bearer ${config.token}`,
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers || {})
    }
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload.ok === false) {
    throw new Error(payload.error || `云同步请求失败（HTTP ${response.status}）`);
  }
  return payload;
}

export async function applyCloudCommands(
  commands,
  { addInboxItem, completeInboxItem, phoneAction }
) {
  const acknowledged = [];
  const results = [];
  for (const command of commands) {
    if (PHONE_ACTIONS.includes(command?.type)) {
      // A phone action is reported, never silently swallowed: the page shows
      // queued -> done/failed for this exact id.
      if (!phoneAction) {
        results.push({ id: command.id, ok: false, result: "当前扩展版本不支持手机操作" });
        continue;
      }
      try {
        const outcome = await phoneAction({
          id: command.id,
          type: command.type,
          targetId: phoneActionNodeId(command),
          payload: command.payload || {}
        });
        results.push({ id: command.id, ok: true, result: outcome?.message || "已完成" });
        acknowledged.push(command.id);
      } catch (error) {
        // A rejected action still consumes the command: retrying forever would
        // never succeed and would block the queue behind it.
        results.push({ id: command.id, ok: false, result: error.message || String(error) });
        acknowledged.push(command.id);
      }
      continue;
    }
    if (command?.type === "add_inbox") {
      await addInboxItem({
        ...(command.payload || {}),
        source: command.payload?.source === "minimalist" ? "minimalist" : "mobile-cloud"
      });
    } else if (command?.type === "complete_inbox") {
      if (!completeInboxItem) throw new Error("请重新加载扩展以接收极简完成状态");
      await completeInboxItem(command.payload || {});
    } else {
      continue;
    }
    acknowledged.push(command.id);
  }
  return { acknowledged, results };
}

async function performSync({ getGraph, addInboxItem, completeInboxItem, phoneAction }) {
  await bootstrapLocalConnections();
  const config = await loadConfig();
  if (!config.enabled) return { ok: true, skipped: "disabled" };
  if (!config.endpoint || !config.token) {
    throw new Error("云同步地址或令牌未配置");
  }

  const pulled = await api(config, `/api/v1/sync/pull?deviceId=${encodeURIComponent(config.deviceId)}`);
  const { acknowledged, results } = await applyCloudCommands(
    pulled.commands || [], { addInboxItem, completeInboxItem, phoneAction }
  );
  if (results.length) {
    // Report per-action outcomes first: the page shows done/failed instead of
    // leaving a button pending forever.
    await api(config, "/api/v1/sync/resolve", {
      method: "POST",
      body: JSON.stringify({ results })
    });
  }
  if (acknowledged.length) {
    await api(config, "/api/v1/sync/ack", {
      method: "POST",
      body: JSON.stringify({ ids: acknowledged, deviceId: config.deviceId })
    });
  }

  const [graph, stored] = await Promise.all([
    getGraph(),
    chrome.storage.local.get(INBOX_KEY)
  ]);
  const snapshot = await graphSnapshot(
    graph,
    stored[INBOX_KEY] || { version: 1, items: [] },
    config.deviceId
  );
  await api(config, "/api/v1/sync/push", {
    method: "PUT",
    body: JSON.stringify(snapshot)
  });

  const updated = {
    ...config,
    lastSyncedAt: Date.now(),
    lastError: ""
  };
  await saveConfig(updated);
  return {
    ok: true,
    pulled: acknowledged.length,
    pushedNodes: snapshot.nodes.length,
    config: publicConfig(updated)
  };
}

function runSync(dependencies) {
  if (!syncPromise) {
    lastSyncStartedAt = Date.now();
    syncPromise = performSync(dependencies)
      .catch(async (error) => {
        const config = await loadConfig();
        await saveConfig({
          ...config,
          lastError: error.message || String(error)
        });
        throw error;
      })
      .finally(() => {
        syncPromise = null;
      });
  }
  return syncPromise;
}

function scheduleSync(dependencies, delay = 5000, immediate = false) {
  const due = Math.max(Date.now() + delay, immediate ? 0 : lastSyncStartedAt + 60000);
  if (scheduledTimer !== null && scheduledAt <= due) return;
  clearTimeout(scheduledTimer);
  scheduledAt = due;
  scheduledTimer = setTimeout(() => {
    scheduledTimer = null;
    if (syncPromise) {
      if (!waitingForSync) {
        waitingForSync = true;
        syncPromise.finally(() => {
          waitingForSync = false;
          scheduleSync(dependencies);
        }).catch(() => {});
      }
      return;
    }
    if (!immediate && Date.now() < lastSyncStartedAt + 60000) {
      scheduleSync(dependencies);
      return;
    }
    runSync(dependencies).catch(() => {});
  }, Math.max(0, due - Date.now()));
}

export function installCloudSync(dependencies) {
  chrome.alarms.create(ALARM_NAME, { periodInMinutes: 5 });
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === ALARM_NAME) scheduleSync(dependencies);
  });
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local") return;
    if (changes[CONFIG_KEY]) {
      const previous = normalizeConfig(changes[CONFIG_KEY].oldValue);
      const config = normalizeConfig(changes[CONFIG_KEY].newValue);
      const connectionChanged =
        previous.enabled !== config.enabled ||
        previous.endpoint !== config.endpoint ||
        previous.token !== config.token;
      if (config.enabled && connectionChanged) scheduleSync(dependencies, 100, true);
      return;
    }
    const sessions = changes[AGENT_SESSIONS_KEY];
    if (changes[GRAPH_KEY] || hasGraphRuntimeChanges(changes) || changes[INBOX_KEY] || sessions &&
        agentSessionsSignature(sessions.oldValue) !== agentSessionsSignature(sessions.newValue)) {
      scheduleSync(dependencies);
    }
  });
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message?.type?.startsWith("SG_CLOUD_SYNC_")) return false;
    let operation;
    if (message.type === "SG_CLOUD_SYNC_GET_CONFIG") {
      operation = loadConfig().then((config) => ({
        ok: true,
        config: publicConfig(config)
      }));
    } else if (message.type === "SG_CLOUD_SYNC_SET_CONFIG") {
      operation = loadConfig().then(async (current) => {
        const endpoint = cleanEndpoint(message.payload?.endpoint || current.endpoint);
        const suppliedToken = String(message.payload?.token || "").trim();
        const token = suppliedToken || current.token;
        if (token.length < 32) throw new Error("同步令牌无效");
        const next = {
          ...current,
          endpoint,
          token,
          enabled: message.payload?.enabled !== false,
          lastError: ""
        };
        await saveConfig(next);
        const result = await runSync(dependencies);
        return { ...result, config: publicConfig(await loadConfig()) };
      });
    } else if (message.type === "SG_CLOUD_SYNC_NOW") {
      operation = runSync(dependencies);
    } else if (message.type === "SG_CLOUD_SYNC_DISABLE") {
      operation = loadConfig().then(async (current) => {
        const next = { ...current, enabled: false, lastError: "" };
        await saveConfig(next);
        return { ok: true, config: publicConfig(next) };
      });
    } else {
      return false;
    }
    operation.then(sendResponse).catch((error) => {
      sendResponse({ ok: false, error: error.message || String(error) });
    });
    return true;
  });
  scheduleSync(dependencies, 1500, true);
}
import { hasGraphRuntimeChanges } from "./graph-runtime.js";
