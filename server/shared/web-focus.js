import { effectiveMessageRefs, effectiveStatus } from "./graph-core.js";
import { openSourceConversationIds } from "./conversation-presence.js";
import { webConversationId } from "./web-source.js";

export function checkedWebTarget(target) {
  let url;
  try { url = new URL(target?.url); } catch { throw new Error("缺少有效的对话网页地址"); }
  if (url.protocol !== "https:" || url.username || url.password || url.port ||
      !["chatgpt.com", "chat.openai.com", "claude.ai"].includes(url.hostname) ||
      !/^(?:\/chat\/[^/]+\/?|(?:\/g\/[^/]+)?\/c\/[^/]+\/?)$/.test(url.pathname) ||
      !target.conversationId || webConversationId(url.href) !== target.conversationId ||
      /[\x00-\x20/\\]/.test(target.conversationId))
    throw new Error("网页地址与 GPT/Claude 对话身份不一致");
  url.search = ""; url.hash = "";
  return { conversationId: target.conversationId, url: url.href };
}

export function conversationWebFocus(graph, id, sources = {}) {
  if (!id || id === "ctg-inbox" || id.startsWith("herdr:") || graph.agentSessions?.[id]) return null;
  const url = sources[id]?.url || graph.replyChecks?.[id]?.conversationUrl;
  try { return { enabled: true, reason: "", target: checkedWebTarget({ conversationId: id, url }) }; }
  catch (error) { return { enabled: false, reason: url ? error.message : "旧记录没有对话网页地址，请打开原对话同步后重试" }; }
}

function mergedSourceIndex(graph) {
  const result = new Map();
  for (const source of Object.values(graph.nodes || {})) {
    let target = source.user?.mergedInto || source.auto?.mergedInto;
    const seen = new Set([source.id]);
    while (target && !seen.has(target)) {
      seen.add(target);
      if (!result.has(target)) result.set(target, []);
      result.get(target).push(source);
      const next = graph.nodes[target];
      target = next?.user?.mergedInto || next?.auto?.mergedInto;
    }
  }
  return result;
}

// The two whole-graph lookups nodeWebFocus needs, built in one pass. Pages that
// render many cards build this once per render; rebuilding the merge index per
// card walked the whole graph for every task and stalled updates for seconds.
export function webFocusIndex(graph) {
  const bindingIds = new Map();
  for (const [id, binding] of Object.entries(graph.bindings || {})) {
    for (const owner of new Set([binding.taskId, binding.projectId])) {
      if (!owner) continue;
      if (!bindingIds.has(owner)) bindingIds.set(owner, []);
      bindingIds.get(owner).push(id);
    }
  }
  return { bindingIds, mergedSources: mergedSourceIndex(graph) };
}

export function nodeWebFocus(graph, nodeId, sources = {}, bindingIds, mergedSources) {
  const ids = new Set(bindingIds ?? Object.entries(graph.bindings || {})
    .filter(([, binding]) => binding.taskId === nodeId || binding.projectId === nodeId).map(([id]) => id));
  const node = graph.nodes?.[nodeId] || {};
  if (node.source?.conversationId) ids.add(node.source.conversationId);
  for (const ref of effectiveMessageRefs(node)) ids.add(ref.conversationId);
  if (node.source?.conversationUrl && !sources[node.source.conversationId]?.url)
    sources = { ...sources, [node.source.conversationId]: { url: node.source.conversationUrl } };
  mergedSources ??= mergedSourceIndex(graph).get(nodeId) || [];
  let candidates = ids;
  if (mergedSources.length) {
    // Parked sources stay evidence only. Closed tabs are not dormancy: the
    // jump exists to reopen them, so open conversations only win ties.
    const open = openSourceConversationIds(graph), merged = new Set(), dormant = new Set();
    for (const source of mergedSources) {
      if (source.source?.conversationUrl && !sources[source.source.conversationId]?.url)
        sources = { ...sources, [source.source.conversationId]: { url: source.source.conversationUrl } };
      const parked = effectiveStatus(source) === "parked";
      for (const ref of [...effectiveMessageRefs(source), { conversationId: source.source?.conversationId }])
        if (ref.conversationId) (parked ? dormant : merged).add(ref.conversationId);
    }
    for (const id of merged) dormant.delete(id);
    candidates = new Set([...ids, ...merged]);
    const awake = [...candidates].filter(id => !dormant.has(id));
    if (awake.length) candidates = new Set(awake);
    const own = new Set([...ids].filter(id => candidates.has(id)));
    if (candidates.size > 1) {
      const live = [...candidates].filter(id => open.has(id));
      if (live.length) candidates = new Set(live);
      else if (own.size) candidates = own;
    }
  }
  const targets = [...candidates].map(id => conversationWebFocus(graph, id, sources)).filter(Boolean);
  const usable = targets.filter(focus => focus.enabled);
  if (usable.length > 1) {
    // Several chats feed one task: jump to the most relevant one instead of
    // refusing, and keep the rest as explicit choices.
    const open = openSourceConversationIds(graph), own = node.source?.conversationId;
    const refs = effectiveMessageRefs(node).map(ref => ref.conversationId);
    const rank = ({ target }) => [open.has(target.conversationId) ? 0 : 1,
      target.conversationId === own ? 0 : 1, -refs.lastIndexOf(target.conversationId)];
    const compare = (a, b) => { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i]; return 0; };
    const ordered = usable.map((focus, index) => ({ focus, key: [...rank(focus), index] }))
      .sort((a, b) => compare(a.key, b.key)).map(entry => entry.focus);
    return { enabled: true, reason: "", target: ordered[0].target,
      choices: ordered.map(({ target }) => ({ ...target, label: webChoiceLabel(target, sources) })) };
  }
  return usable[0] || targets[0] || null;
}

function webChoiceLabel(target, sources) {
  const site = new URL(target.url).hostname === "claude.ai" ? "Claude" : "GPT";
  const title = String(sources[target.conversationId]?.title || "").trim();
  return title ? `${site} · ${title.slice(0, 40)}` : `${site} 对话`;
}

export function webFocusByNode(graph, sources = {}, nodeIds = null) {
  const bindings = new Map();
  const merged = mergedSourceIndex(graph);
  for (const [id, binding] of Object.entries(graph.bindings || {}))
    for (const nodeId of new Set([binding.taskId, binding.projectId].filter(Boolean))) {
      if (!bindings.has(nodeId)) bindings.set(nodeId, []);
      bindings.get(nodeId).push(id);
    }
  const ids = nodeIds ? [...new Set(nodeIds)].filter(id => graph.nodes?.[id]) : Object.keys(graph.nodes || {});
  return Object.fromEntries(ids.map(id =>
    [id, nodeWebFocus(graph, id, sources, bindings.get(id) || [], merged.get(id) || [])]).filter(([, value]) => value));
}

const sourceCache = new Map();
export function invalidateWebSources(changes) {
  for (const key of Object.keys(changes))
    if (key.startsWith("ctg:evidence:")) sourceCache.delete(key.slice("ctg:evidence:".length));
}
export async function readWebSources(graph) {
  const ids = [...new Set([...(graph.conversationIds || []), ...Object.keys(graph.bindings || {})])]
    .filter(id => id !== "ctg-inbox" && !id.startsWith("herdr:") && !graph.agentSessions?.[id]);
  const missing = ids.filter(id => !sourceCache.has(id));
  const current = new Set(ids);
  for (const id of sourceCache.keys()) if (!current.has(id)) sourceCache.delete(id);
  if (missing.length) {
    const values = await chrome.storage.local.get(missing.map(id => "ctg:evidence:" + id));
    for (const id of missing) {
      const evidence = values["ctg:evidence:" + id];
      sourceCache.set(id, { url: evidence?.source?.url || "", title: evidence?.auto?.title || evidence?.source?.title || "" });
    }
  }
  return Object.fromEntries(ids.map(id => [id, sourceCache.get(id)]));
}

export async function focusWebConversation(input, { expiresAt = Infinity } = {}) {
  const events = [], started = performance.now();
  const mark = (stage, extra = {}) => events.push({ stage, at: Date.now(), durationMs: performance.now() - started, ...extra });
  mark("browser.received");
  const target = checkedWebTarget(input);
  const valid = () => {
    if (Date.now() >= expiresAt) throw new Error("网页跳转请求已过期，请重新点击");
  };
  valid();
  const tabs = await chrome.tabs.query({});
  mark("browser.query");
  valid();
  let tab = tabs.find(tab => webConversationId(tab.url || tab.pendingUrl) === target.conversationId);
  // A discarded (memory saver) or missing tab must reload the whole page; record which case was slow.
  const reload = !tab ? "created" : tab.discarded ? "discarded" : "";
  if (tab) tab = await chrome.tabs.update(tab.id, { active: true });
  else tab = await chrome.tabs.create({ url: target.url, active: true });
  mark("browser.activated", reload ? { reload } : {});
  if (!tab || tab.active === false) throw new Error("浏览器未能激活对应标签");
  if (Number.isInteger(tab.windowId)) {
    valid();
    const window = await chrome.windows.update(tab.windowId, { focused: true });
    if (window?.focused === false) throw new Error("标签已选中，但浏览器窗口未能前置");
  }
  mark("browser.foreground");
  return { ok: true, tabId: tab.id, message: "已跳到对应网页", timing: { events } };
}
