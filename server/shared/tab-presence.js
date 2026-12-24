import { webConversationId } from "./web-source.js";
// Browser tabs are the source of truth; persisted tab IDs can outlive a tab
// or be reused for a different conversation after browser/session recovery.
export function tabConversationId(tab) {
  // Lazy-restored tabs may expose only pendingUrl, even while still open.
  for (const value of [tab?.url, tab?.pendingUrl]) {
    const id = webConversationId(value);
    if (id) return id;
  }
  return null;
}

export function isDormantTab(tab) {
  // Auto Tab Discard marks sleep intent before native discard, which can fail.
  return Boolean(tab?.discarded || tab?.frozen || tab?.status === "unloaded" ||
    /^\s*\u{1f4a4}/u.test(tab?.title || ""));
}

export function liveConversationId(tab) {
  return isDormantTab(tab) ? null : tabConversationId(tab);
}

export function liveConversationTabs(graph, tabs) {
  return Object.fromEntries(tabs.flatMap(tab => {
    const conversationId = liveConversationId(tab);
    return Number.isInteger(tab.id) && conversationId
      ? [[String(tab.id), conversationId]]
      : [];
  }));
}

export function dormantConversationIds(tabs) {
  const awake = new Set(tabs.map(liveConversationId).filter(Boolean));
  return new Set(tabs.filter(isDormantTab)
    .map(tabConversationId)
    .filter(id => id && !awake.has(id)));
}

export function reconcileTabsKey(tabs) {
  return JSON.stringify(tabs.filter(tab => tabConversationId(tab)).map(tab =>
    [tab.id, tab.url, tab.pendingUrl, tab.title || "", Boolean(tab.active), isDormantTab(tab)]));
}

export function focusedConversationId(tab, window) {
  return tab?.active && window?.focused && tab.windowId === window.id
    ? liveConversationId(tab) : null;
}
