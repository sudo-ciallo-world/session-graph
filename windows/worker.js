import { coreClient, coreOutbox } from "./core-client.js";
import { senderConversationId, webConversationId, WEB_CHAT_PATTERNS } from "./web-source.js";
import instance from "./instance.js";

const client = coreClient(), graphPage = chrome.runtime.getURL("graph.html");
const sampleId = new URL(instance.sample).pathname.split("/").at(-1);
const post = (path, data) => client.request(path, { method: "POST", data });
const outbox = coreOutbox({
  storage: chrome.storage.local,
  async send(item) {
    const result = await post("/interaction", item);
    if (item.type === "capture" && result.ok && item.payload.messages.some(m => m.role === "assistant")) {
      await post("/prioritize", { conversationId: item.payload.conversationId }).catch(error => {
        if (error.message !== "scheduler_not_configured") throw error;
      });
    }
    return result;
  },
});

function sourceId(url) {
  if (url === instance.sample) return sampleId;
  return instance.chats ? webConversationId(url) : null;
}

async function capture(payload, sender) {
  const id = payload.conversationId, url = sender.tab?.url;
  if (!id || sender.frameId !== 0 || sourceId(url) !== id ||
      (id === sampleId ? sender.url !== instance.sample : !senderConversationId(sender, id))) {
    throw Error("Unexpected conversation source");
  }
  const messages = (payload.messages || []).filter(m => !m.streaming && ["assistant", "user"].includes(m.role));
  if (!messages.length) return { ok: true };
  const source = { source: "web", conversationId: id, url, title: payload.title };
  await outbox.push("presence", { ...source, state: "open", observedAt: Date.now() });
  let result;
  for (let i = 0; i < messages.length; i += 125) {
    result = await outbox.push("capture", { ...source, baseline: !!payload.baseline, messages: messages.slice(i, i + 125) });
    if (!result.ok) break;
  }
  return result;
}

async function openSource({ conversationId, messageId }, sender) {
  const query = new URLSearchParams({ id: conversationId });
  if (messageId) query.set("message", messageId);
  const source = await client.request(`/source-location?${query}`);
  if (source.kind !== "web" || !conversationId || sourceId(source.url) !== conversationId) throw Error("Source unavailable");
  const candidates = await chrome.tabs.query({ url: conversationId === sampleId ?
    "http://127.0.0.1" + new URL(instance.sample).pathname : WEB_CHAT_PATTERNS });
  // A background graph must never steal the user's active tab.
  const activate = sender.tab?.active === true;
  let tab = candidates.find(t => sourceId(t.url) === conversationId && !t.discarded);
  if (!tab) tab = await chrome.tabs.create({ url: source.url, active: activate });
  else if (activate) await chrome.tabs.update(tab.id, { active: true });
  if (!messageId) return { ok: true, found: true };
  for (let i = 0; i < 50; i++) {
    const current = await chrome.tabs.get(tab.id);
    if (current.status === "complete" && sourceId(current.url) === conversationId) {
      const scrolled = await chrome.tabs.sendMessage(tab.id,
        { type: "SG_SCROLL_TO_MESSAGE", node: { messageId, locator: source.locator } }).catch(() => null);
      if (scrolled) return { ok: true, found: scrolled.found === true };
    }
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw Error("Could not locate the original reply. Reload the chat page.");
}

async function handle({ type, payload = {} }, sender) {
  if (["SG_SESSION_SNAPSHOT", "SG_MESSAGE_BATCH", "SG_SESSION_META"].includes(type)) return capture(payload, sender);
  if (sender.url?.split(/[?#]/)[0] !== graphPage) throw Error("Unexpected sender");
  if (type === "SG_GET_NODE_DETAILS") {
    const row = await client.request(`/node?id=${encodeURIComponent(payload.nodeId)}`);
    return { ok: true, details: { node: row.data, version: row.version, evidence: row.evidence } };
  }
  if (type === "SG_OPEN_EVIDENCE") return openSource(payload, sender);
  if (type === "SG_GET_DROP_RECEIPT") return { ok: true, ...await client.request(`/manual-drop?key=${encodeURIComponent(payload.key)}`) };
  if (type === "SG_PREVIEW_SOURCE_STEPS") return client.request(`/source-steps?id=${encodeURIComponent(payload.nodeId)}`);
  if (type === "SG_FF_STATUS" || type === "SG_TQ_STATE") return { ok: true, connected: false, state: { tasks: [] } };
  if (!/^SG_/.test(type) || /^SG_(FF_|AGENT_|TQ_|MODELS_|RUN_|REBUILD_)/.test(type)) throw Error("Unavailable in the standalone installation.");
  return outbox.push(type, payload);
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id) return false;
  handle(message, sender).then(respond, error => respond({ ok: false, error: error.message }));
  return true;
});
chrome.action.onClicked.addListener(() => chrome.tabs.create({ url: graphPage }));
chrome.alarms.onAlarm.addListener(async alarm => {
  if (alarm.name === "sg-outbox" && await outbox.count()) await outbox.retry();
});
chrome.alarms.create("sg-outbox", { periodInMinutes: 1 });
