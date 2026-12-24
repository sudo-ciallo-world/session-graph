import { AGENT_SETTINGS_KEY, isChildAgentSession } from "./herdr-source.js";
import { TASKQUAY_KEY } from "./taskquay-core.js";
import { contentStatus } from "./agent-content.js";
import { agentSessionsSignature } from "./graph-storage.js";

export function installHerdrSources({ service, ingest, presence, state, evidence, closed,
  getSessions = async () => [], ensureOffscreen = async () => {}, purgeChildren = async () => {} }) {
  let pending, presencePending;
  let lastPresenceAt = 0, lastPresence;
  let inventoryVersion = 0;
  let latest = new Map();
  const bodyPolls = new Map();
  const settings = async () => (await chrome.storage.local.get(AGENT_SETTINGS_KEY))[AGENT_SETTINGS_KEY] ||
    { enabled: true, semanticNew: true };
  async function refreshPresence(automatic = false) {
    if (presencePending) return presencePending;
    if (automatic && lastPresence && Date.now() - lastPresenceAt < 3000) return lastPresence;
    const current = (async () => {
      const version = inventoryVersion;
      const cfg = await settings();
      if (!cfg.enabled) return { ok: true, disabled: true, sessions: [] };
      const listed = await service("/herdr/sessions");
      if (!listed.complete || !Array.isArray(listed.sessions)) throw Error("Herdr 会话清单不完整，未关闭任何任务");
      // Dispatched child agents never enter Session Graph: no presence, no transcript reads.
      const childIds = listed.sessions.filter(isChildAgentSession).map(s => s.id);
      await purgeChildren(childIds);
      const sessions = listed.sessions.filter(s => !isChildAgentSession(s))
        .map(s => ({ ...s, open: true, observedAt: listed.observedAt }));
      // A fresh pane.list round-trip proves service liveness. A collapse of the
      // whole inventory can still be a restart/restore gap; never mass-accept it.
      const active = (await getSessions()).filter(s => s.open !== false && !s.dormant);
      const missing = active.filter(s => !sessions.some(next => next.id === s.id)).length;
      const confirmed = !(missing >= 3 && missing >= active.length / 2);
      if (version !== inventoryVersion) return { ok: true, superseded: true, sessions: [] };
      latest = new Map(sessions.map(s => [s.id, s]));
      for (const id of bodyPolls.keys()) if (!latest.has(id)) bodyPolls.delete(id);
      await presence(sessions, listed.observedAt, { confirmed });
      lastPresenceAt = Date.now();
      return lastPresence = { ok: true, ...listed, sessions, childCount: childIds.length };
    })();
    presencePending = current;
    try { return await current; } finally { if (presencePending === current) presencePending = null; }
  }
  async function synchronize(only, refresh = false) {
    const cfg = await settings();
    if (!cfg.enabled) return { ok: true, disabled: true };
    const listed = await refreshPresence();
    if (listed.disabled || listed.superseded) return listed;
    const taskquay = (await chrome.storage.local.get(TASKQUAY_KEY))[TASKQUAY_KEY] || {};
    const sessions = only ? listed.sessions.filter(s => s.id === only) : listed.sessions;
    // Keep source reads bounded and sequential; no per-pane service or model run.
    for (const session of sessions) {
      const job = (taskquay.herdrSubmissions || []).find(job => job.sessionId
        ? job.sessionId === session.sessionId
        : job.paneId === session.paneId && !job.sessionClosed);
      const signature = agentSessionsSignature({ session, taskId: job?.nodeId });
      const last = bodyPolls.get(session.id);
      if (!only && !refresh && last?.signature === signature && Date.now() < last.nextAt) continue;
      const previous = await evidence(session.id);
      if (session.dormant && !only && contentStatus(previous).complete &&
          !previous.semantic?.lastError) continue;
      let cursor = previous.auto?.agentCursor || 0, revision = previous.auto?.agentRevision;
      const previousCursor = cursor, previousRevision = revision;
      const messages = new Map();
      let result;
      try {
        for (let page = 0; page < 32; page++) {
          result = await service("/herdr/session", { conversationId: session.id, cursor, revision });
          if (result.reset && revision !== result.revision) messages.clear();
          for (const message of result.messages || []) messages.set(message.id, message);
          cursor = result.cursor; revision = result.revision;
          if (result.complete || result.sourceError) break;
        }
        if (!latest.has(session.id)) continue;
        await ingest({ ...result, session: { ...session, ...result.session, ...latest.get(session.id),
          sourceError: result.sourceError || "" },
          messages: [...messages.values()], taskId: job?.nodeId,
          semanticNew: cfg.semanticNew === true });
        const unchanged = !messages.size && cursor === previousCursor && revision === previousRevision &&
          result.complete && !result.sourceError && !previous.semantic?.lastError;
        const quiet = ["idle", "done"].includes(session.state) && unchanged;
        const streak = quiet ? (last?.signature === signature ? last.unchanged : 0) + 1 : 0;
        const interval = streak >= 3 ? 120000 : streak >= 2 ? 60000 : 30000;
        bodyPolls.delete(session.id);
        bodyPolls.set(session.id, { signature, unchanged: streak, nextAt: Date.now() + interval });
        if (bodyPolls.size > 512) bodyPolls.delete(bodyPolls.keys().next().value);
      } catch (error) {
        bodyPolls.delete(session.id);
        if (!latest.has(session.id)) continue;
        await ingest({ session: { ...session, ...latest.get(session.id), sourceError: error.message }, messages: [],
          complete: false, semanticNew: false });
      }
    }
    return { ok: true };
  }
  function sync(only, refresh = false) {
    if (pending) return pending.then(() => only || refresh ? sync(only, refresh) : { ok: true });
    const current = synchronize(only, refresh);
    pending = current;
    return current.finally(() => { if (pending === current) pending = null; });
  }
  // Herdr pushes focus/status changes through Taskquay; one pending request
  // replaces waiting for the 30 s alarm, without any extra polling when idle.
  let changeCursor, watching = false;
  const pause = ms => new Promise(resolve => { const timer = setTimeout(resolve, ms); timer.unref?.(); });
  async function watchChanges() {
    if (watching) return;
    watching = true;
    try {
      for (;;) {
        const started = Date.now();
        let delay = 0;
        try {
          if (!(await settings()).enabled) delay = 60000;
          else {
            const result = await service("/herdr/changes", { after: changeCursor, waitSeconds: 20 });
            changeCursor = result.seq;
            if (result.changed) {
              const stale = presencePending;
              await refreshPresence(false).catch(() => {});
              // A round already running may have listed panes before this change.
              if (stale) await refreshPresence(false).catch(() => {});
            } else if (Date.now() - started < 1000) delay = 5000;
          }
        } catch (error) {
          // Old Taskquay (404), not paired, or offline: fall back to the alarm.
          delay = /404|尚未启用/.test(error.message) ? 300000 : 30000;
        }
        if (delay) await pause(delay);
      }
    } finally { watching = false; }
  }
  void watchChanges();
  chrome.alarms.create("sg-herdr-sources", { periodInMinutes: 0.5 });
  chrome.alarms.onAlarm.addListener(alarm => {
    if (alarm.name === "sg-herdr-sources") {
      void watchChanges();
      void sync().catch(() => {});
    }
  });
  chrome.runtime.onStartup.addListener(() => { void sync().catch(() => {}); });
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (!message?.type?.startsWith("SG_AGENT_") || message.type === "SG_AGENT_CLOSURE_RECOVERY") return false;
    if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL(""))) {
      respond({ ok: false, error: "只允许 Graph 界面访问 Agent 会话" }); return false;
    }
    const run = async () => {
      if (message.type === "SG_AGENT_SYNC") return sync(message.payload?.conversationId, true);
      if (message.type === "SG_AGENT_PRESENCE") return refreshPresence(message.payload?.automatic === true);
      if (message.type === "SG_AGENT_STATE") return { ok: true, ...await state(message.payload?.conversationId) };
      if (message.type === "SG_AGENT_CLOSE") {
        const result = await service("/herdr/close", message.payload);
        if (!result.closed) throw Error("会话关闭尚未确认，未验收任务");
        inventoryVersion++;
        latest.delete(message.payload.conversationId);
        bodyPolls.delete(message.payload.conversationId);
        lastPresence = null;
        await closed(message.payload.conversationId, result.observedAt);
        return { ok: true };
      }
      if (message.type === "SG_AGENT_INPUT") return service("/herdr/input", message.payload);
      if (message.type === "SG_AGENT_REPLY") return service("/herdr/reply", message.payload);
      if (message.type === "SG_AGENT_REPLY_RESOLVE") return service("/herdr/reply/resolve", message.payload);
      if (message.type === "SG_AGENT_SETTINGS") {
        if (!message.payload) return { ok: true, settings: await settings() };
        const next = { ...await settings(), enabled: message.payload.enabled !== false,
          semanticNew: message.payload.semanticNew === true };
        await chrome.storage.local.set({ [AGENT_SETTINGS_KEY]: next });
        inventoryVersion++;
        bodyPolls.clear();
        if (!next.enabled) latest.clear();
        lastPresence = null;
        if (next.enabled) void sync().catch(() => {});
        return { ok: true, settings: next };
      }
      throw Error("不支持的 Agent 操作");
    };
    run().then(respond).catch(error => respond({ ok: false, error: error.message }));
    return true;
  });
  void sync().catch(() => {});
  return { sync, refreshPresence };
}
