import { sidebarReplyRows, openReplyConversationIds, sidebarReplyBadge } from "./reply-checks.js";
import { agentFocusByNode } from "./agent-focus.js";
import { webFocusByNode, readWebSources, invalidateWebSources, focusWebConversation } from "./web-focus.js";
import { AGENT_SESSIONS_KEY, agentSessionsSignature } from "./graph-storage.js";
import { acceptedClosedItems } from "./pending-completion.js";
import { tabConversationId } from "./tab-presence.js";

export function sidebarSnapshot(graph, now = Date.now(), sources = {}, { webNodeIds = null, openWebIds = null } = {}) {
  const rows = sidebarReplyRows(graph, openReplyConversationIds(graph), now, sources).map(row => ({
    ...row, id: `sidebar:${row.conversationId}`,
    revision: JSON.stringify([row.conversationId, row.messageId, row.completedAt,
      ...(row.agentState ? [row.agentState] : [])]),
    state: row.section === "informational" ? "informational" : "pending", reviewable: !row.agentState && row.section !== "informational",
    badge: sidebarReplyBadge(row),
  }));
  return { version: 1, sectioned: true,
    sections: { attention: rows.filter(r => r.section === "attention").map(r => r.id),
      informational: rows.filter(r => r.section === "informational").map(r => r.id) },
    next: rows.find(r => r.section === "attention")?.id || null,
    pendingCount: rows.filter(r => r.section === "attention").length,
    agentFocusByNode: agentFocusByNode(graph), webFocusSupported: true,
    extensionVersion: globalThis.chrome?.runtime?.getManifest?.().version || "",
    webFocusByNode: webFocusByNode(graph, sources, webNodeIds),
    acceptedClosed: acceptedClosedItems(graph, openWebIds), rows };
}

// Bounds one await so a stuck write queue or request cannot freeze the mirror.
function within(promise, ms, message) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error(message), { name: "TimeoutError" })), ms);
    timer.unref?.();
  })]).finally(() => clearTimeout(timer));
}

export function installSidebarQueueBridge({ load, request, getGraph, acknowledgeReply, queueStatus = null, timeouts = {} }) {
  const limits = { ack: 10000, graph: 20000, total: 40000, heartbeat: 20000, ...timeouts };
  let running, followUp, navigation;
  // FocusFlow treats the queue as disconnected after 45s, so an unchanged
  // snapshot is re-sent every 20s; any storage change re-sends at the next tick.
  let dirty = true, lastUploadAt = 0;
  let cached = null, generation = 0;
  const syncStatus = { lastSyncAt: 0, lastError: "", durationMs: 0, snapshotBuilds: 0, snapshotReuses: 0,
    pendingCreditPolicy: "accepted_closed_v1" };
  // Overlay ACKs go through the graph write queue. A busy queue must not hold up the
  // heartbeat (FocusFlow empties the list 45 s after the last upload), so each round
  // waits for ACKs at most once, then uploads anyway. An ACK still running is never
  // started a second time; its outcome is reported on the round after it settles.
  const acks = new Map();
  function startAck(row) {
    let entry = acks.get(row.request_id);
    if (entry) return entry;
    // Hung writes never settle; past this many, new requests simply wait on the server.
    if (acks.size >= 100) return null;
    entry = { done: false, error: "", late: false };
    entry.promise = Promise.resolve().then(() => acknowledgeReply(row)).then(() => {}, error => {
      entry.error = String(error?.message || error || "确认失败").slice(0, 2000);
    }).finally(() => {
      entry.done = true;
      // Report a late outcome at once instead of waiting for the next tick.
      if (entry.late) { dirty = true; refresh(); }
    });
    acks.set(row.request_id, entry);
    return entry;
  }
  let navigationTimer;
  const navigationStatus = { lastClaimAt: 0, lastReceiptAt: 0, lastError: "" };
  async function syncNavigation() {
    if (navigation) return navigation;
    let nextPoll = 2000;
    navigation = (async () => {
      const cfg = await load();
      if (!cfg.token || cfg.focusflowSyncDisabled) return;
      const claimed = await request(cfg, "/web/focus/claim", {
        extensionVersion: globalThis.chrome?.runtime?.getManifest?.().version || "",
        waitSeconds: 20,
      }, "POST", 25000);
      nextPoll = claimed.longPoll ? 0 : 2000;
      navigationStatus.lastClaimAt = Date.now();
      navigationStatus.lastError = "";
      for (const item of claimed.requests || []) {
        let error = "", outcome;
        try { outcome = await focusWebConversation(item.target, { expiresAt: item.expiresAt }); }
        catch (failure) { error = failure.message; }
        await request(cfg, "/web/focus/receipt", {
          requestId: item.requestId, ok: !error, error: error.slice(0, 500), timing: outcome?.timing || {},
        });
        navigationStatus.lastReceiptAt = Date.now();
        navigationStatus.lastError = error;
      }
    })().catch(error => {
      navigationStatus.lastError = error.message.slice(0, 500);
      throw error;
    }).finally(() => {
      navigation = null;
      clearTimeout(navigationTimer);
      navigationTimer = setTimeout(() => void syncNavigation().catch(() => {}), nextPoll);
      navigationTimer.unref?.();
    });
    return navigation;
  }
  async function sync() {
    // A caller arriving mid-run gets a fresh round that starts after it.
    if (running) return followUp ??= running.catch(() => {}).then(() => { followUp = null; return sync(); });
    const started = Date.now();
    running = within((async () => {
      const cfg = await load();
      if (!cfg.token || cfg.focusflowSyncDisabled || !cfg.state?.sidebar_queue_supported) return;
      const pending = await request(cfg, "/sidebar-queue", {});
      // Same handler as SG_ACK_REPLY, including exact reply revision checks.
      const acking = (pending.requests || []).filter(row => row?.request_id).map(startAck).filter(Boolean);
      // Wait only for ACKs started this round; ones already waited on once are not
      // waited on again, so a late outcome is not held up by other stuck ACKs.
      const fresh = acking.filter(entry => !entry.done && !entry.late);
      if (fresh.length) await within(Promise.all(fresh.map(entry => entry.promise)), limits.ack, "").catch(() => {});
      // A busy queue is not a verdict: an unfinished ACK stays pending on the server.
      const resolutions = [], reported = [];
      for (const [request_id, entry] of acks) {
        if (!entry.done) { entry.late = true; continue; }
        resolutions.push({ request_id, error: entry.error });
        reported.push(request_id);
      }
      // Rebuilding filters and copies the whole graph; skip it when nothing changed.
      const taskNodes = (cfg.state?.tasks || []).map(task => task.node_id).filter(Boolean);
      const scope = JSON.stringify([cfg.instanceId, cfg.token, taskNodes]);
      const expired = cached && Date.now() >= cached.expiresAt;
      const rebuild = dirty || resolutions.length || !cached || expired || cached.scope !== scope;
      if (!rebuild && pending.connected !== false &&
          Date.now() - lastUploadAt < limits.heartbeat) return;
      dirty = false;
      let snapshot = cached?.snapshot;
      if (rebuild) {
        syncStatus.snapshotBuilds++;
        const revision = generation;
        const graph = await within(getGraph(), limits.graph, "读取图谱超时");
        const now = Date.now();
        const tabs = globalThis.chrome?.tabs?.query
          ? await within(chrome.tabs.query({}), limits.graph, "读取标签状态超时") : null;
        snapshot = sidebarSnapshot(graph, now, await readWebSources(graph),
          { webNodeIds: taskNodes.length ? taskNodes : null,
            openWebIds: tabs ? new Set(tabs.map(tabConversationId).filter(Boolean)) : null });
        // Agent presence is time-sensitive even when storage never changes.
        const deadlines = Object.values(graph.agentSessions || {})
          .map(session => Number(session.observedAt || 0) + 90001).filter(at => at > now);
        if (revision === generation) cached = {
          snapshot, scope, expiresAt: deadlines.reduce((a, b) => Math.min(a, b), Infinity),
        };
      } else syncStatus.snapshotReuses++;
      await request(cfg, "/sidebar-queue/sync", {
        snapshot: { ...snapshot,
          webNavigation: { ...navigationStatus, sync: { ...syncStatus, acksRunning: acks.size - reported.length,
            queue: queueStatus?.() || null } } }, resolutions,
      });
      for (const request_id of reported) acks.delete(request_id);
      lastUploadAt = syncStatus.lastSyncAt = Date.now(); syncStatus.lastError = "";
    })(), limits.total, "侧栏同步超时").catch(error => {
      dirty = true;
      syncStatus.lastError = String(error.message || error).slice(0, 300);
      throw error;
    }).finally(() => {
      syncStatus.durationMs = Date.now() - started;
      running = null;
    });
    return running;
  }
  const refreshNavigation = () => void syncNavigation().catch(() => {});
  const refresh = () => { refreshNavigation(); void sync().catch(() => {}); };
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    invalidateWebSources(changes);
    const agents = changes[AGENT_SESSIONS_KEY];
    // Herdr state changes (done -> viewed) decide attention rows; heartbeat-only
    // rewrites every 30 s do not, so they keep waiting for the regular round.
    const agentStateChanged = agents &&
      agentSessionsSignature(agents.oldValue || {}) !== agentSessionsSignature(agents.newValue || {});
    const freshIds = sessions => Object.entries(sessions || {}).filter(([, session]) =>
      session.observedAt && Date.now() - session.observedAt <= 90000).map(([id]) => id).sort().join("\n");
    const presenceRecovered = agents && freshIds(agents.oldValue) !== freshIds(agents.newValue);
    const relevant = Boolean(changes["ctg:graph:v2"] || agentStateChanged || presenceRecovered ||
      graphRuntimePaths(changes).some(path => ["replyChecks", "tabToConversation", "consoleReviewReceipts", "$nodeAgent", "$nodeMessageRefs"].includes(path[0])) ||
      Object.keys(changes).some(key => key.startsWith("ctg:evidence:")));
    if (!relevant) return;
    generation++;
    cached = null;
    dirty = true;
    refresh();
  });
  chrome.alarms.onAlarm.addListener(alarm => {
    if (alarm.name === "sidebar-queue-sync") refresh();
  });
  chrome.alarms.create("sidebar-queue-sync", { periodInMinutes: 0.5 });
  const timer = setInterval(refresh, 4000);
  timer.unref?.();
  refresh();
  return { sync, syncNavigation, navigationStatus, syncStatus };
}
import { graphRuntimePaths } from "./graph-runtime.js";
