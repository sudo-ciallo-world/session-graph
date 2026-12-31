import { coreClient, coreOutbox } from "./core-client.js";
import { localActions } from "./core-local-actions.js";
import { isDormantTab, liveConversationId, tabConversationId } from "./tab-presence.js";
import { WEB_CHAT_PATTERNS, senderConversationId, webConversationId, webProvider } from "./web-source.js";
import { installSelfReload } from "./self-reload.js";
import { CAPTURE_ALARM, CAPTURE_PREFIX, captureStatusKey, createCaptureConsumer } from "./capture-receipts.js";
import { writeConfiguredCaptureBackup } from "./capture-storage.js";
import { installCaptureSurface } from "./capture-surface.js";
import { backupPreference, priorityBackupInfo } from "./priority-backup.js";
import { installWebBroker } from "./core-web-broker.js";
import { allowAgentCommand } from "./automatic-execution.js";
import { createKeepAwake } from "./tab-keep-awake.js";
import { monitorWebCapture } from "./web-capture-health.js";
import { WEB_CLOSE_ALARM, webCloseGrace } from "./web-close-grace.js";

const storage = chrome.storage.local;
const client = coreClient();
const captureHealth = monitorWebCapture({ chrome,
  report: data => client.request("/web-capture-health", { method: "POST", data }) });
chrome.permissions.onAdded.addListener(() => {
  captureHealth.update(true).catch(logError);
  injectExistingTabs().catch(logError);
});
chrome.permissions.onRemoved.addListener(() => captureHealth.update(true).catch(logError));
const webBroker = installWebBroker({ storage, tabs: chrome.tabs, manifestVersion: chrome.runtime.getManifest().version });
const localAction = localActions({ storage, permissions: chrome.permissions,
  core: { request: async (...args) => { await connect(); return client.request(...args); } } });
let ready = false;
const connect = async () => {
  if (!ready) { await client.migrate(); ready = true; }
};
const outbox = coreOutbox({
  storage,
  async send(item) {
    if (!allowAgentCommand(item?.type)) return { ok: false, error: "自动派发已暂停" };
    await connect();
    return client.request("/interaction", { method: "POST", data: item });
  },
  async onRejected(_item, response) {
    await storage.set({ "ctg:core:last-rejection": { at: Date.now(), error: response.error } });
  },
});
// 2026-11-21: restored from the old background — a chat tab whose reply waits in 待处理 (or is still
// generating) is marked autoDiscardable:false so Auto Tab Discard leaves it awake.
const keepAwake = createKeepAwake({ readReplyChecks: async () => {
  await connect();
  const { ids = [] } = await client.request("/keep-awake");
  return Object.fromEntries(ids.map(id => [id, {}]));
} });
const TABS_SESSION_KEY = "ctg:core:tabs:v1";
const tabs = new Map();
const removedTabs = new Set();
const webClose = webCloseGrace({ chrome, prepare: connect,
  send: async item => {
    try { return await client.request("/interaction", { method: "POST", data: item }); }
    catch (error) {
      if ([400, 404, 409, 410, 422].includes(error.status)) return { ignored: true };
      throw error;
    }
  } });
const persistTabs = () => chrome.storage.session.set({
  [TABS_SESSION_KEY]: Object.fromEntries(tabs),
}).catch(() => {});
const knownTabs = Promise.all([
  chrome.storage.session.get(TABS_SESSION_KEY).then(r => r?.[TABS_SESSION_KEY] || {}).catch(() => ({})),
  chrome.tabs.query({}),
]).then(([saved, items]) => {
  for (const tab of items) {
    const id = tabConversationId(tab);
    if (id) {
      const prev = saved[tab.id];
      tabs.set(tab.id, {
        id,
        dormant: isDormantTab(tab),
        title: tabTitle(tab),
        stale: prev?.id === id ? (prev.stale ?? "") : "",
        sent: prev?.id === id ? (prev.sent ?? "") : "",
      });
    }
  }
  void persistTabs();
  // A vanished cached tab is not a close event. The startup cache is only a fallback
  // for an actual onRemoved callback that woke this service worker.
  return saved;
});
const put = (type, payload) => outbox.push(type, payload);
const observe = async (id, url, title, state, observedAt) =>
  put("presence", { source: "web", conversationId: id, state, title, url, observedAt });
// 2026-11-27: switching chats inside one tab changes the URL before ChatGPT updates the tab title, so the
// new conversation was reported with the previous chat's title (and its task card kept that wrong name).
function tabTitle(tab) {
  const title = String(tab?.title || "").replace(/^\s*\u{1f4a4}\s*/u, "").replace(/\s*[-–—|]\s*ChatGPT\s*$/i, "").trim();
  return title && title !== "ChatGPT" && !/^(?:https?:\/\/)?[\w-]+(?:\.[\w-]+)+\/\S*$/.test(title) ? title : "";
}
const captureSurface = installCaptureSurface();
let captureRetryArmed = false;
async function retryCapture(error) {
  if (captureRetryArmed || [400, 404, 409, 410, 422].includes(error.status)) return;
  captureRetryArmed = true;
  try { await chrome.alarms.create(CAPTURE_ALARM, { delayInMinutes: 1 }); }
  catch (alarmError) { captureRetryArmed = false; logError(alarmError); }
}
const captures = createCaptureConsumer({
  storage, backupReceipt: writeConfiguredCaptureBackup,
  async importReceipt(receipt) {
    try {
      await connect();
      const result = await client.request("/interaction", { method: "POST",
        data: { id: `quick-capture:${receipt.id}`, type: "SG_ADD_INBOX", payload: receipt } });
      if (!result.ok) throw Error("收件未确认");
      const key = captureStatusKey(receipt.id);
      const previous = (await storage.get(key))[key] || {};
      await storage.set({ [key]: { ...previous, state: "imported", importedAt: Date.now(), error: "" } });
    } catch (error) {
      await retryCapture(error);
      throw error;
    }
  },
});
chrome.commands.onCommand.addListener(command => {
  if (command === "capture-inbox") void captureSurface.open().catch(logError);
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes["ctg:focusflow:v1"]) void webBroker.refresh();
  if (area === "local" && Object.keys(changes).some(key => key.startsWith(CAPTURE_PREFIX))) void captures.resume().catch(logError);
});

async function openSource({ conversationId, messageId, background }) {
  const query = new URLSearchParams({ id: conversationId });
  if (messageId) query.set("message", messageId);
  const source = await client.request(`/source-location?${query}`);
  if (source.kind === "herdr") {
    const fragment = new URLSearchParams({ conversation: conversationId });
    if (messageId) fragment.set("message", messageId);
    const tab = await chrome.tabs.create({ url: `${chrome.runtime.getURL("agent-session.html")}?${fragment}`, active: false });
    return { ok: true, found: true, tabId: tab.id };
  }
  const candidates = await chrome.tabs.query({ url: WEB_CHAT_PATTERNS });
  let tab = candidates.find(tab => liveConversationId(tab) === conversationId);
  if (!tab) {
    if (!messageId || webConversationId(source.url) !== conversationId) return { ok: false, error: "对话网页已关闭或休眠" };
    tab = await chrome.tabs.create({ url: source.url, active: background !== true });
  } else if (!background) {
    await chrome.tabs.update(tab.id, { active: true });
  }
  if (!messageId) return { ok: true, found: true, tabId: tab.id };
  if (tab.status !== "complete") {
    await new Promise(resolve => {
      const finish = () => { clearTimeout(timer); chrome.tabs.onUpdated.removeListener(listener); resolve(); };
      const timer = setTimeout(finish, 12_000);
      const listener = (id, change) => { if (id === tab.id && change.status === "complete") finish(); };
      chrome.tabs.onUpdated.addListener(listener);
      chrome.tabs.get(tab.id).then(current => { if (current.status === "complete") finish(); }, finish);
    });
  }
  const current = await chrome.tabs.get(tab.id);
  if (liveConversationId(current) !== conversationId) return { ok: false, error: "原会话已变更" };
  const result = await chrome.tabs.sendMessage(tab.id, { type: "SG_SCROLL_TO_MESSAGE",
    node: { messageId, locator: source.locator } }).catch(() => null);
  return { ok: true, tabId: tab.id, found: result?.found === true };
}

async function update(tabId, tab, observedAt = Date.now()) {
  await knownTabs;
  if (removedTabs.has(tabId)) return;
  const previous = tabs.get(tabId), id = tabConversationId(tab), dormant = isDormantTab(tab);
  const seen = tabTitle(tab), switched = !!previous && previous.id !== id;
  // Right after a switch the tab still shows the old chat's title: hold it back until it really changes.
  const stale = switched ? (seen && seen === previous.title ? seen : "") : previous?.stale ?? "";
  const title = seen && seen !== stale ? seen : "";
  if (id) tabs.set(tabId, { id, dormant, title: seen, stale, sent: id === previous?.id ? previous.sent : "" });
  else tabs.delete(tabId);
  void persistTabs();
  // Navigation, transient empty URLs, refresh and sleep are not explicit closes.
  const retitled = id && id === previous?.id && title && title !== previous.sent;
  if (id && (id !== previous?.id || dormant !== previous?.dormant || retitled)) {
    const awake = [...tabs.values()].some(item => item.id === id && !item.dormant);
    // Mark before awaiting: a burst of tab events otherwise reports the same title 7-8 times.
    if (title) {
      tabs.get(tabId).sent = title;
      void persistTabs();
    }
    await observe(id, tab.url ?? tab.pendingUrl, title || undefined, awake ? "open" : "dormant", observedAt);
  }
}
// A capture sent while the tab still shows the previous chat's title must not rename this one.
function captureTitle(tabId, title) {
  const entry = tabs.get(tabId);
  return entry?.stale && String(title || "").trim() === entry.stale ? undefined : title;
}

function logError(error) {
  console.warn("[SG Core]", Number(error?.status) || 0);
}
chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
  if (["url", "discarded", "frozen", "status", "title"].some(key => Object.hasOwn(change, key))) {
    if (removedTabs.has(tabId)) return;
    const seenAt = Date.now();
    void webClose.reopened(tab, seenAt).catch(logError);
    void update(tabId, tab, seenAt).catch(logError);
  }
  if (Object.hasOwn(change, "url") || change.status === "complete") keepAwake.schedule();
});
chrome.tabs.onCreated.addListener(tab => {
  removedTabs.delete(tab.id);
  const seenAt = Date.now();
  void webClose.reopened(tab, seenAt).catch(logError);
  if (tabConversationId(tab)) void update(tab.id, tab, seenAt).catch(logError);
});
chrome.tabs.onRemoved.addListener((tabId, info) => {
  const closedAt = Date.now(), previous = tabs.get(tabId);
  removedTabs.add(tabId);
  if (removedTabs.size > 2000) removedTabs.delete(removedTabs.values().next().value);
  knownTabs.then(async saved => {
    const id = (previous || tabs.get(tabId) || saved[tabId])?.id;
    tabs.delete(tabId);
    await persistTabs();
    await webClose.removed(id, { ...info, closedAt });
  }).catch(logError);
});
chrome.tabs.onReplaced.addListener((newId, oldId) => {
  removedTabs.add(oldId);
  if (removedTabs.size > 2000) removedTabs.delete(removedTabs.values().next().value);
  knownTabs.then(async () => {
    tabs.delete(oldId);
    await persistTabs();
    const tab = await chrome.tabs.get(newId);
    const at = Date.now();
    await webClose.reopened(tab, at);
    await update(newId, tab, at);
  }).catch(logError);
});
chrome.windows.onRemoved.addListener(() => void webClose.windowRemoved().catch(logError));
chrome.alarms.create("ctg-core-outbox", { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === CAPTURE_ALARM) {
    captureRetryArmed = false;
    void captures.resume().catch(retryCapture);
  }
  if (alarm.name === WEB_CLOSE_ALARM || alarm.name === "ctg-core-outbox") void webClose.check().catch(logError);
  // Key-only lookup every 30 seconds (< 10 ms when empty); no request when empty.
  if (alarm.name === "ctg-core-outbox") {
    outbox.count().then(n => n && outbox.retry()).catch(logError);
    void webBroker.refresh();
    keepAwake.schedule(0);
    // Site access can be withheld by the browser without a permissions event.
    captureHealth.update(true).catch(logError);
  }
});
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return false;
  let work;
  const type = message?.type, payload = message?.payload ?? {};
  if (!allowAgentCommand(type)) {
    reply({ ok: false, error: "自动派发已暂停" });
    return false;
  }
  if (["SG_SESSION_SNAPSHOT","SG_MESSAGE_BATCH","SG_SESSION_META"].includes(type)) {
    const id = senderConversationId(sender, payload.conversationId);
    if (!id) {
      if (payload.conversationId && payload.messages?.length) console.warn("[SG Core] capture dropped: conversation id mismatch");
      return false;
    }
    const pageUrl = webConversationId(sender.tab?.url) === id ? sender.tab.url : sender.url;
    const finished = (payload.messages ?? []).filter(message => !message.streaming);
    void keepAwake.noteMessages(id, payload.messages);
    work = (async () => {
      if (sender.tab?.id != null) {
        if (removedTabs.has(sender.tab.id)) return { ok: true };
        await update(sender.tab.id, sender.tab);
      }
      if (!finished.length) return { ok: true };
      let result;
      for (let i = 0; i < finished.length; i += 125) {
        result = await put("capture", { source: "web", conversationId: id, url: pageUrl, title: captureTitle(sender.tab?.id, payload.title),
          baseline: !!payload.baseline, messages: finished.slice(i, i + 125) });
        if (!result.ok) return result;
      }
      if (!result.queued) void captureHealth.captured(pageUrl).catch(logError);
      keepAwake.schedule(1500);
      return result;
    })();
  } else if (sender.url?.startsWith(chrome.runtime.getURL("")) && type?.startsWith("SG_")) {
    if (type === "SG_CORE_RETRY") work = outbox.retry().then(result => ({ ok: !result.offline }));
    else if (type === "SG_CORE_MIGRATE") work = connect().then(() => ({ ok: true }));
    else if (type === "SG_CORE_OUTBOX_COUNT") work = outbox.count().then(count => ({ ok: true, count }));
    else if (type === "SG_FF_DIAGNOSTICS") work = Promise.all([client.request("/import-status"), outbox.count()])
      .then(([core, pending]) => ({ ok: true, core, pending }));
    else if (type === "SG_TASK_REWARD_RECEIPT")
      work = client.request("/task-reward-receipt?" + new URLSearchParams({ key: payload.key }))
        .then(data => ({ ok: true, ...data }));
    else if (type === "SG_AGENT_SETTINGS" && typeof payload.enabled !== "boolean")
      work = connect().then(() => client.request("/agent-settings"));
    else if (type === "SG_REBUILD_AUTO_RELATIONS")
      work = connect().then(() => client.request("/interaction", {
        method: "POST", timeout: 180_000, data: { type, id: crypto.randomUUID(), payload },
      }));
    else if (type === "SG_CLAIM_CAPTURE") work = captureSurface.claim(sender.tab);
    else if (type === "SG_RESUME_CAPTURES") work = captures.resume().then(() => ({ ok: true }));
    else if (type === "SG_OPEN_EVIDENCE") work = openSource(payload);
    else if (type === "SG_FF_WEB_FOCUS") work = openSource({ conversationId: payload.conversationId });
    else if (type === "SG_SET_ACCEPTANCE" && payload.nativeAcceptance && payload.accepted && payload.nodeIds?.length === 1) {
      work = client.request("/herdr/accept", { method: "POST", timeout: 30_000, data: {
        conversationId: payload.nativeAcceptance.conversationId, revision: payload.nativeAcceptance.revision,
        nodeId: payload.nodeIds[0],
      } });
    }
    else if (type === "SG_GET_NODE_DETAILS") work = client.request(`/node?id=${encodeURIComponent(payload.nodeId)}`)
      .then(row => ({ ok: true, details: { node: row.data, version: row.version, evidence: row.evidence } }));
    else if (type === "SG_PREVIEW_SOURCE_STEPS") work = client.request(`/source-steps?id=${encodeURIComponent(payload.nodeId)}`);
    else if (type === "SG_GET_DROP_RECEIPT") work = client.request(`/manual-drop?key=${encodeURIComponent(payload.key)}`)
      .then(result => ({ ok: true, ...result }));
    else if (type === "SG_GET_EDIT_RESULT") work = client.request(`/editor-receipt?${new URLSearchParams({
      id: payload.mutationId, node: payload.nodeId,
    })}`);
    else if (type === "SG_MODELS_GET") work = connect().then(() => client.request("/models"));
    else if (type === "SG_MODELS_SET") work = connect().then(() => client.request(
      `/models/${encodeURIComponent(payload.role ?? "")}`, { method: "PUT",
        data: { route: payload.route, model: payload.model, effort: payload.effort } }));
    else if (type === "SG_PRIORITY_FEEDBACK") {
      work = connect().then(() => client.request("/interaction", {
        method: "POST", data: { type, id: crypto.randomUUID(), payload },
      })).then(({ ok }) => ok ? { ok: true } : { ok: false, error: "排序变化已更新，请刷新后重试" });
    }
    else if (type === "SG_SAVE_PRIORITY_PREFERENCES" || type === "SG_APPLY_PRIORITY_DIFF") {
      work = put(type, payload).then(async result => {
        if (result.ok && typeof result.preferenceText === "string") {
          await backupPreference(result.previousPreferenceText ?? "", "保存前备份");
          await backupPreference(result.preferenceText, "保存优先级偏好");
        }
        return result;
      });
    } else if (type === "SG_BACKUP_PRIORITY" || type === "SG_SHOW_PRIORITY_BACKUP") {
      work = client.request("/priority-preferences").then(async ({ preferenceText }) => {
        const file = await priorityBackupInfo(preferenceText);
        if (type === "SG_SHOW_PRIORITY_BACKUP") {
          const cfg = (await storage.get("ctg:focusflow:v1"))["ctg:focusflow:v1"];
          if (!file?.path || !cfg?.token) throw Error("请先连接后台并保存偏好");
          const response = await fetch("http://127.0.0.1:8767/api/session-graph/preferences/open", {
            method: "POST", redirect: "error", signal: AbortSignal.timeout(5000),
            headers: { "X-Session-Graph-Token": cfg.token },
          });
          if (!response.ok) throw Error("无法打开备份目录，请检查后台连接");
        }
        return { ok: true, file };
      });
    }
    else {
      const args = /^SG_FF_/.test(type) && typeof message.nodeId === "string"
        ? { ...payload, nodeId: message.nodeId } : payload;
      work = localAction(type, args) ?? put(type, payload);
    }
  } else return false;
  work.then(reply, error => reply({ ok: false,
    error: [400, 404, 409, 410, 422, 507].includes(error?.status) || (error?.status === undefined && error?.message)
      ? error.message : "核心服务操作失败" }));
  return true;
});

// 2026-11-23: restored from the old background. Reloading the extension (reload-token self-reload,
// updates) orphans the content scripts of every open chat tab; without re-injecting, those tabs only
// report open/close and never send replies again (no 待处理, no web rewards since 11-20).
async function injectExistingTabs() {
  const items = await chrome.tabs.query({ url: WEB_CHAT_PATTERNS });
  await Promise.all(items.filter(tab => !isDormantTab(tab)).map(tab => chrome.scripting.executeScript({
    target: { tabId: tab.id },
    files: ["panel-page.js", ...({ claude: ["content-claude.js"], gemini: ["content-gemini.js"] })[webProvider(tab.url)] || [], "content.js"],
  }).catch(() => {})));
}
chrome.runtime.onInstalled.addListener(() => { injectExistingTabs().catch(logError); });

installSelfReload();
void webBroker.refresh();
captureHealth.update(true).catch(logError);
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(logError);
connect().then(() => outbox.retry()).catch(logError).then(() => captures.resume()).catch(retryCapture);
