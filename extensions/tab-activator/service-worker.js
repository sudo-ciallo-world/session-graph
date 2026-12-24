const FOCUS_ALARM = "focusflow-check";
const API_BASE = "http://127.0.0.1:8767";
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== "focusflow-outreach-snapshot") return;
  // Trust the sender tab's actual origin/path, never a page-provided identity.
  let url;
  try { url = new URL(sender.url || sender.tab?.url || ""); } catch (_) { return; }
  if (url.protocol !== "https:" || !["chatgpt.com", "gemini.google.com"].includes(url.hostname)) return;
  if (sender.frameId !== 0 || !Number.isInteger(sender.tab?.id)) return;
  if (!Array.isArray(message.messages) || message.messages.length > 30) return;
  // SPA navigation can leave sender.url at the document's original URL.
  chrome.tabs.get(sender.tab.id).then((tab) => {
    const current = new URL(tab.url || "");
    const claimed = new URL(message.url || "");
    if (current.origin !== url.origin || claimed.origin !== current.origin ||
        claimed.pathname !== current.pathname) throw new Error("conversation changed");
    return fetch(`${API_BASE}/api/outreach/extension/snapshot`, {
      method: "POST",
      headers: {"Content-Type": "application/json", "X-FocusFlow-Extension-ID": chrome.runtime.id},
      body: JSON.stringify({url: current.origin + current.pathname, messages: message.messages}),
    });
  }).then(async (response) => sendResponse({ok: response.ok, ...(response.ok ? await response.json() : {})}))
    .catch(() => sendResponse({ok: false}));
  return true;
});
const FOCUSFLOW_URLS = ["http://127.0.0.1:5174/*", "http://localhost:5174/*"];
let checkInFlight = null;
let closeCheckInFlight = null;
let tabSnapshotInFlight = null;
let tabSnapshotRefreshPending = false;

async function acknowledge(requestId, outcome) {
  await fetch(`${API_BASE}/api/browser-focus/ack`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ request_id: requestId, outcome }),
  });
}

async function acknowledgeBrowserAction(requestId, outcome) {
  await fetch(`${API_BASE}/api/browser-actions/ack`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ request_id: requestId, outcome }),
  });
}

async function activateTab(tab) {
  if (!Number.isInteger(tab?.id) || !Number.isInteger(tab?.windowId)) {
    return { outcome: "tab_not_found" };
  }
  await chrome.tabs.update(tab.id, { active: true });
  await chrome.windows.update(tab.windowId, { focused: true });
  return { outcome: "activated", tabId: tab.id, windowId: tab.windowId };
}

async function runFocusCheck() {
  const response = await fetch(`${API_BASE}/api/browser-focus/pending`, { cache: "no-store" });
  if (!response.ok) throw new Error(`FocusFlow pending request failed: ${response.status}`);
  const payload = await response.json();
  const request = payload?.request;
  if (!request?.id) return { outcome: "no_request" };

  const matches = await chrome.tabs.query({ url: FOCUSFLOW_URLS });
  const tab = [...matches]
    .filter((item) => Number.isInteger(item.id) && Number.isInteger(item.windowId))
    .sort((a, b) => Number(b.lastAccessed || 0) - Number(a.lastAccessed || 0))[0];
  if (!tab) {
    await acknowledge(request.id, "tab_not_found");
    return { outcome: "tab_not_found" };
  }

  try {
    const result = await activateTab(tab);
    await acknowledge(request.id, "activated");
    return result;
  } catch (error) {
    await acknowledge(request.id, "activation_failed");
    throw error;
  }
}

function checkForFocusRequest() {
  if (!checkInFlight) {
    checkInFlight = runFocusCheck().finally(() => {
      checkInFlight = null;
    });
  }
  return checkInFlight;
}

function normalizedHostname(value) {
  try {
    return new URL(String(value || "")).hostname.toLowerCase();
  } catch (_) {
    return "";
  }
}

function isFocusFlowUrl(value) {
  return /^http:\/\/(127\.0\.0\.1|localhost):5174(?:\/|$)/i.test(String(value || ""));
}

async function runOpenTabSnapshot() {
  const tabs = (await chrome.tabs.query({}))
    .filter((tab) => /^https?:\/\//i.test(String(tab?.url || "")) && !isFocusFlowUrl(tab.url))
    .map((tab) => ({
      tab_id: Number.isInteger(tab.id) ? tab.id : null,
      window_id: Number.isInteger(tab.windowId) ? tab.windowId : null,
      title: String(tab.title || "").slice(0, 500),
      url: String(tab.url || "").slice(0, 2048),
    }));
  const response = await fetch(`${API_BASE}/api/browser-tabs/snapshot`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ tabs }),
  });
  if (!response.ok) throw new Error(`FocusFlow tab snapshot failed: ${response.status}`);
  return { outcome: "reported", count: tabs.length };
}

function syncOpenTabs() {
  if (tabSnapshotInFlight) {
    tabSnapshotRefreshPending = true;
    return tabSnapshotInFlight;
  }
  tabSnapshotInFlight = runOpenTabSnapshot().finally(() => {
    tabSnapshotInFlight = null;
    if (tabSnapshotRefreshPending) {
      tabSnapshotRefreshPending = false;
      syncOpenTabs().catch(console.error);
    }
  });
  return tabSnapshotInFlight;
}

function targetMatches(value, request) {
  const url = String(value || "");
  if (!/^https?:\/\//i.test(url) || isFocusFlowUrl(url)) return false;
  const requestedUrl = String(request?.target_url || "").trim();
  const requestedDomain = String(request?.target_domain || normalizedHostname(requestedUrl)).toLowerCase();
  const hostname = normalizedHostname(url);
  if (!hostname || !requestedDomain) return false;
  if (hostname !== requestedDomain && !hostname.endsWith(`.${requestedDomain}`)) return false;
  if (!requestedUrl) return true;
  try {
    const requested = new URL(requestedUrl);
    const candidate = new URL(url);
    return candidate.hostname === requested.hostname
      && (candidate.href === requested.href || candidate.pathname === requested.pathname);
  } catch (_) {
    return false;
  }
}

async function runCloseCheck() {
  const response = await fetch(`${API_BASE}/api/browser-actions/pending`, { cache: "no-store" });
  if (!response.ok) throw new Error(`FocusFlow browser action request failed: ${response.status}`);
  const payload = await response.json();
  const request = payload?.request;
  if (!request?.id || request.action !== "close_tab") return { outcome: "no_request" };

  const matches = (await chrome.tabs.query({}))
    .filter((tab) => Number.isInteger(tab?.id) && targetMatches(tab.url, request))
    .sort((a, b) => Number(b.lastAccessed || 0) - Number(a.lastAccessed || 0));
  const tab = matches[0];
  if (!tab) {
    await acknowledgeBrowserAction(request.id, "target_not_found");
    return { outcome: "target_not_found" };
  }
  try {
    await chrome.tabs.remove(tab.id);
    await acknowledgeBrowserAction(request.id, "closed");
    return { outcome: "closed", tabId: tab.id };
  } catch (error) {
    await acknowledgeBrowserAction(request.id, "close_failed");
    throw error;
  }
}

function checkForCloseRequest() {
  if (!closeCheckInFlight) {
    closeCheckInFlight = runCloseCheck().finally(() => {
      closeCheckInFlight = null;
    });
  }
  return closeCheckInFlight;
}

chrome.alarms.create(FOCUS_ALARM, { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === FOCUS_ALARM) {
    checkForFocusRequest().catch(console.error);
    checkForCloseRequest().catch(console.error);
    syncOpenTabs().catch(console.error);
  }
});
chrome.runtime.onInstalled.addListener(() => {
  checkForFocusRequest().catch(console.error);
  syncOpenTabs().catch(console.error);
});
chrome.runtime.onStartup.addListener(() => {
  checkForFocusRequest().catch(console.error);
  syncOpenTabs().catch(console.error);
});
chrome.tabs.onRemoved.addListener(() => {
  syncOpenTabs().catch(console.error);
});
chrome.tabs.onCreated.addListener(() => {
  syncOpenTabs().catch(console.error);
});
chrome.tabs.onUpdated.addListener((_tabId, changeInfo) => {
  if (changeInfo.url || changeInfo.status === "complete") {
    syncOpenTabs().catch(console.error);
  }
});
syncOpenTabs().catch(console.error);
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "focusflow-check-close-request") {
    checkForCloseRequest()
      .then(sendResponse)
      .catch((error) => sendResponse({ outcome: "close_failed", error: String(error?.message || error) }));
    return true;
  }
  if (message?.type !== "focusflow-activate-existing-tab") return false;
  activateTab(sender?.tab)
    .then(sendResponse)
    .catch((error) => sendResponse({ outcome: "activation_failed", error: String(error?.message || error) }));
  return true;
});

globalThis.__focusFlowTabActivator = { checkForFocusRequest, checkForCloseRequest, syncOpenTabs };
