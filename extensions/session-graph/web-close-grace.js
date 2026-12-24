import { webConversationId } from "./web-source.js";

// Only tabs.onRemoved is allowed to enqueue. These receipts are scoped to this live
// browser session: MV3 worker sleep preserves them; disabling/reloading the extension,
// closing the browser, or restarting Windows clears them.
export const WEB_CLOSE_KEY = "ctg:web-close-grace:v1";
export const WEB_CLOSE_ALARM = "ctg-web-close-grace";
export const WEB_CLOSE_DELAY = 5 * 60 * 1000;
const RETRY_DELAY = 30_000;
const LIMIT = 200;

export const conversationIds = tab => [...new Set([tab?.url, tab?.pendingUrl].map(webConversationId).filter(Boolean))];

export function webCloseGrace({ chrome, send, prepare = async () => {}, now = Date.now, uuid = () => crypto.randomUUID() }) {
  const { storage: {session}, alarms, tabs, windows } = chrome;
  const state = new Map(), positive = new Map();
  let loaded = false;
  const ready = session.get(WEB_CLOSE_KEY).then(r => {
    for (const item of r[WEB_CLOSE_KEY] || []) if (typeof item?.conversationId === "string" &&
      typeof item?.id === "string" && Number.isSafeInteger(item?.closedAt))
      state.set(item.conversationId, item);
    loaded = true;
  });
  let chain = Promise.resolve();
  function use(work) {
    const next = chain.then(() => ready).then(work);
    chain = next.catch(() => {});
    return next;
  }
  async function save() {
    await session.set({ [WEB_CLOSE_KEY]: [...state.values()] });
    if (!state.size) await alarms.clear(WEB_CLOSE_ALARM);
    else await alarms.create(WEB_CLOSE_ALARM, { when: Math.max(now() + 1000,
      Math.min(...[...state.values()].map(item => item.nextAt || item.closedAt + WEB_CLOSE_DELAY))) });
  }
  const browserWindows = () => windows.getAll({ windowTypes: ["normal", "popup"] });
  function reopened(tab, at = now()) {
    const ids = conversationIds(tab);
    if (!ids.length) return Promise.resolve();
    // Synchronous cancellation also covers events that arrive during an asynchronous inventory query.
    for (const id of ids) {
      positive.delete(id); positive.set(id, at);
      if (positive.size > 2000) positive.delete(positive.keys().next().value);
    }
    if (loaded && !ids.some(id => state.has(id))) return Promise.resolve();
    return use(async () => {
      let changed = false;
      for (const id of ids) {
        const previous = state.get(id);
        if (previous && at >= previous.closedAt) changed = state.delete(id) || changed;
      }
      if (changed) await save();
    });
  }
  function removed(conversationId, { windowId, isWindowClosing, closedAt }) {
    if (!conversationId || !Number.isSafeInteger(closedAt)) return Promise.resolve();
    return use(async () => {
      if ((positive.get(conversationId) || 0) >= closedAt || state.has(conversationId)) return;
      // Do not count app shutdown/closing the last window. Closing one of several windows is a real event.
      const openWindows = await browserWindows();
      if (!openWindows.some(window => !isWindowClosing || window.id !== windowId)) return;
      if ((await tabs.query({})).some(tab => conversationIds(tab).includes(conversationId))) return;
      if ((positive.get(conversationId) || 0) >= closedAt || state.size >= LIMIT) return;
      state.set(conversationId, { conversationId, id: "web-close:" + uuid(), closedAt });
      await save();
    });
  }
  // An empty window set cancels any in-flight grace timer; no browser shutdown inference.
  function windowRemoved() {
    return use(async () => {
      if (state.size && !(await browserWindows()).length) { state.clear(); await save(); }
    });
  }
  function check() {
    return use(async () => {
      const due = [...state.values()].filter(item => now() >= Math.max(
        item.closedAt + WEB_CLOSE_DELAY, item.nextAt || 0));
      if (!due.length) return;
      try {
        if (!(await browserWindows()).length) { state.clear(); return; }
        // A pending restore or discarded copy in another window is still an open conversation.
        const open = new Set((await tabs.query({})).flatMap(conversationIds));
        if (due.some(item => !open.has(item.conversationId) &&
            (positive.get(item.conversationId) || 0) < item.closedAt)) await prepare();
        // prepare() can be slow while SG is reconnecting. Use fresh presence before sending.
        if (!(await browserWindows()).length) { state.clear(); return; }
        for (const id of (await tabs.query({})).flatMap(conversationIds)) open.add(id);
        for (const item of due) {
          const id = item.conversationId;
          if (open.has(id) || (positive.get(id) || 0) >= item.closedAt) { state.delete(id); continue; }
          const checkedAt = now();
          try {
            const result = await send({ type: "presence", id: item.id, payload: { source: "web", conversationId: id,
              state: "closed", webCloseEvidence: { version: 1, kind: "tab-removed", closedAt: item.closedAt, checkedAt } } });
            if (result?.retry === true) item.nextAt = now() + RETRY_DELAY;
            else state.delete(id);
          } catch {
            // Not the general outbox: every retry re-queries the real browser and refreshes the proof.
            item.nextAt = now() + RETRY_DELAY;
          }
        }
      } catch {
        for (const item of due) item.nextAt = now() + RETRY_DELAY;
      } finally { await save(); }
    });
  }
  return { removed, reopened, windowRemoved, check };
}
