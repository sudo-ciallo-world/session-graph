import { tabConversationId } from "./tab-presence.js";

// Auto Tab Discard (and Chrome's memory saver) skip tabs with
// autoDiscardable === false. A sleeping chat tab hides its pending reply and
// misses replies that finish while asleep, so keep a chat tab awake while its
// reply is still generating or waiting for the user, then hand it back.
// Only tabs this extension locked are ever unlocked again, so a manual
// "do not discard this tab" from Auto Tab Discard is left alone.
const STATE_KEY = "ctg:keep-awake:v1";
const CHAT_URLS = ["https://chatgpt.com/*", "https://chat.openai.com/*", "https://claude.ai/*"];
export const GENERATING_TTL = 30 * 60 * 1000;

export function wantsAwake(row, generatingUntil, now = Date.now()) {
  if (generatingUntil > now) return true;
  return Boolean(row && !row.dismissed && !row.awaitingBaseline);
}

// Streaming assistant output marks the conversation as generating; a batch
// whose assistant messages are all complete clears it. Batches without any
// assistant message (e.g. only the user's prompt) change nothing.
export function generatingUpdate(messages, now = Date.now()) {
  const assistant = (messages || []).filter(m => m?.role === "assistant" && m.id);
  if (!assistant.length) return undefined;
  return assistant.some(m => m.streaming) ? now + GENERATING_TTL : 0;
}

export function createKeepAwake({ readReplyChecks, tabs = chrome.tabs, storage = chrome.storage.session }) {
  let timer = null, running = Promise.resolve();

  const load = async () => ({ locked: {}, generating: {}, ...(await storage.get(STATE_KEY))[STATE_KEY] });

  async function sync(now = Date.now()) {
    const [state, replyChecks, open] = await Promise.all([load(), readReplyChecks(), tabs.query({ url: CHAT_URLS })]);
    const before = JSON.stringify(state);
    for (const [id, until] of Object.entries(state.generating)) if (!(until > now)) delete state.generating[id];
    const alive = new Set();
    for (const tab of open) {
      if (!Number.isInteger(tab.id)) continue;
      alive.add(String(tab.id));
      if (tab.discarded) continue;
      const id = tabConversationId(tab);
      const want = Boolean(id) && wantsAwake(replyChecks?.[id], state.generating[id], now);
      const mine = state.locked[tab.id];
      try {
        if (want && tab.autoDiscardable !== false) {
          await tabs.update(tab.id, { autoDiscardable: false });
          state.locked[tab.id] = true;
        } else if (!want && mine) {
          if (tab.autoDiscardable === false) await tabs.update(tab.id, { autoDiscardable: true });
          delete state.locked[tab.id];
        }
      } catch { /* tab closed or replaced meanwhile */ }
    }
    for (const id of Object.keys(state.locked)) if (!alive.has(id)) delete state.locked[id];
    if (JSON.stringify(state) !== before) await storage.set({ [STATE_KEY]: state });
  }

  function schedule(delay = 800) {
    clearTimeout(timer);
    timer = setTimeout(() => { running = running.then(() => sync()).catch(console.error); }, delay);
  }

  // Serialized with sync so the two never overwrite each other's state.
  function noteMessages(conversationId, messages, now = Date.now()) {
    const until = generatingUpdate(messages, now);
    if (!conversationId || until === undefined) return running;
    running = running.then(async () => {
      const state = await load();
      const current = state.generating[conversationId] || 0;
      // Streaming batches arrive often; refresh the deadline at most once a minute.
      if (until ? current > until - 60_000 : !current) return;
      if (until) state.generating[conversationId] = until; else delete state.generating[conversationId];
      await storage.set({ [STATE_KEY]: state });
      schedule(until ? 0 : 800);
    }).catch(console.error);
    return running;
  }

  return { sync, schedule, noteMessages };
}
