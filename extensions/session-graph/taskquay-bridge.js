// TaskQuay prompt submission and GPT web execution were removed (2026-11-13).
// What remains: Vikunja/Herdr queue status polling, queue controls, manual
// completion clean-up, and the Herdr source requests used by agent sessions.
import { TASKQUAY_KEY, graphJobProjection, herdrJobProjection, taskquayStatus } from "./taskquay-core.js";
import { graphRuntimePaths } from "./graph-runtime.js";
import { bootstrapLocalConnections } from "./local-connections.js";
import { completionTargets, taskFinished } from "./completion-core.js";
import { allowAgentRequest } from "./automatic-execution.js";

// The backend reports a task removed on the Vikunja side; there is nothing left
// to withdraw, so the completion is done rather than retried forever.
const alreadyGone = message => /Vikunja 任务已删除/.test(String(message || ""));
export function installTaskquayBridge({ getGraph, patchNode }) {
  let chain = Promise.resolve();
  let mutationVersion = 0, pollPromise = null;
  const serialized = (fn, observation = false) => {
    if (!observation) mutationVersion++;
    const run = async () => {
      try { return await fn(); }
      finally { if (!observation) mutationVersion++; }
    };
    const next = chain.then(run, run); chain = next.catch(() => {}); return next;
  };
  const config = async () => {
    await bootstrapLocalConnections();
    return (await chrome.storage.local.get(TASKQUAY_KEY))[TASKQUAY_KEY] ||
      { endpoint: "http://127.0.0.1:7676", jobs: [], workspaces: {} };
  };
  const persist = async value => {
    await chrome.storage.local.set({ [TASKQUAY_KEY]: value });
    const state = taskquayStatus({ ...value, connected: Boolean(value.token) });
    const jobs = [...(value.jobs || []), ...(value.herdrSubmissions || [])];
    const attention = jobs.filter(j => ["blocked", "needs_human", "submitted", "plan_ready", "waiting_input",
      "completed", "needs_review", "unknown", "failed", "closed"].includes(j.phase)).length;
    // 用户要求图标上永远不显示 ? 或数字徽标；状态只放在悬停提示里。
    await chrome.action.setBadgeText({ text: "" });
    await chrome.action.setTitle({ title: `Session Graph · 执行队列：${state.label}${attention ? ` · ${attention} 项待你处理（回答、验收或核对）` : ""}` });
  };
  const publicState = cfg => ({ ok: true, connected: Boolean(cfg.token), endpoint: cfg.endpoint,
    jobs: cfg.jobs || [], diagnostics: cfg.diagnostics || [], workspaces: cfg.workspaces || {}, transport: cfg.transport,
    lastCheckedAt: cfg.lastCheckedAt, lastSuccessAt: cfg.lastSuccessAt,
    lastError: cfg.lastError, lastErrorAt: cfg.lastErrorAt, lastFailure: cfg.lastFailure, needsPairing: cfg.needsPairing,
    herdrSubmissions: cfg.herdrSubmissions || [], herdrWorkspaceRoot: cfg.herdrWorkspaceRoot, herdrGate: cfg.herdrGate,
    herdrStatusError: cfg.herdrStatusError, herdrTransport: cfg.herdrTransport,
    herdrLastCheckedAt: cfg.herdrLastCheckedAt, herdrLastSuccessAt: cfg.herdrLastSuccessAt });
  async function complete(cfg, nodeIds) {
    const graph = await getGraph();
    const ids = [...new Set(nodeIds)].filter(id => taskFinished(graph, id));
    const queues = [], errors = [];
    if (!ids.length) return { queues, pending: false, errors };
    cfg.manualCompletionOutbox ||= {};
    for (const id of ids) cfg.manualCompletionOutbox[id] = { pending: true, at: Date.now() };
    await persist(cfg);
    try {
      const hasRemote = [...(cfg.jobs || []).map(j => j.input?.nodeId), ...(cfg.herdrSubmissions || []).map(j => j.nodeId)]
        .some(id => ids.includes(id));
      if (cfg.token || hasRemote) {
        const result = await request(cfg, "/complete", { nodeIds: ids }, false);
        for (const [key, completed] of [["jobs", result.jobs || []], ["herdrSubmissions", result.submissions || []]]) {
          const map = new Map((cfg[key] || []).map(j => [j.id, j]));
          for (const job of completed) {
            map.set(job.id, job);
            queues.push({ id: job.id, nodeId: job.nodeId || job.input?.nodeId,
              channel: key === "jobs" ? "taskquay" : "herdr", phase: job.phase, manualCompletedAt: job.manualCompletedAt });
          }
          cfg[key] = [...map.values()];
        }
      }
    } catch (error) { if (!alreadyGone(error.message)) errors.push({ channel: "backend", error: error.message }); }
    for (const id of ids) cfg.manualCompletionOutbox[id] = { pending: Boolean(errors.length), at: Date.now(), errors };
    await persist(cfg);
    return { queues, pending: Boolean(errors.length), errors };
  }
  const reconcileCompletions = () => serialized(async () => {
    const cfg = await config(), graph = await getGraph();
    return complete(cfg, [...completionTargets(graph, cfg, {}),
      ...Object.entries(cfg.manualCompletionOutbox || {}).filter(([, v]) => v.pending).map(([id]) => id)]);
  });
  let completionTimer;
  const scheduleCompletion = () => {
    clearTimeout(completionTimer);
    completionTimer = setTimeout(() => { void reconcileCompletions().catch(() => {}); }, 100);
  };
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && (changes["ctg:graph:v2"] ||
      graphRuntimePaths(changes).some(path => path[0] === "$nodeMessageRefs"))) scheduleCompletion();
  });
  async function request(cfg, path, body = {}, persistError = true) {
    if (!allowAgentRequest(path)) throw new Error("自动派发已暂停");
    const base = new URL(cfg.endpoint);
    if (base.protocol !== "http:" || base.hostname !== "127.0.0.1" || base.pathname !== "/" ||
      base.username || base.password || base.search || base.hash) throw new Error("只允许本机 127.0.0.1 Taskquay 服务");
    let response;
    try {
      response = await fetch(`${base.origin}/session-graph${path}`, { method: "POST",
      headers: { "Content-Type": "application/json", "X-Graph-Token": cfg.token || "" },
      body: JSON.stringify(body), signal: AbortSignal.timeout(path === "/herdr/sessions" ? 2500 : path === "/herdr/changes" ? 25000 :
        ["/state", "/health", "/herdr/state"].includes(path) ? 5000 : 45000) });
    } catch {
      if (path === "/herdr/state") throw new Error("Herdr 状态连接失败；未自动重发任务");
      cfg.transport = "offline"; cfg.lastError = "无法连接 Taskquay；执行是否仍在运行未知。不会自动重发任务。";
      cfg.lastErrorAt = cfg.lastCheckedAt = new Date().toISOString();
      cfg.lastFailure = { message: cfg.lastError, at: cfg.lastErrorAt };
      if (persistError) await persist(cfg);
      throw new Error(cfg.lastError);
    }
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = response.status === 404 ? "Taskquay 服务尚未启用 Graph 接口（404），未确认任务状态。"
        : result.error || `Taskquay 返回 ${response.status}`;
      if (path === "/herdr/state" && response.status !== 401) throw new Error(error);
      if (response.status === 401) cfg.needsPairing = true;
      if (response.status === 404 || response.status >= 500) cfg.transport = "offline";
      cfg.lastError = error; cfg.lastErrorAt = new Date().toISOString();
      cfg.lastFailure = { message: error, at: cfg.lastErrorAt };
      if (persistError) await persist(cfg);
      throw new Error(error);
    }
    return result;
  }
  async function synchronize(cfg, background = false) {
    const version = mutationVersion;
    const apply = fn => background ? serialized(async () => {
      // A route, draft, pairing or dispatch changed while the read was in
      // flight. Do not overwrite its newer config or lifecycle with this poll.
      if (version !== mutationVersion) return config();
      const current = await config();
      if (current.endpoint !== cfg.endpoint || current.token !== cfg.token) return current;
      return fn();
    }, true) : fn();
    // Read-only liveness polling continues while idle and while disconnected.
    // It never retries /plan or /action.
    await chrome.alarms.create("sg-taskquay-feedback", { periodInMinutes: 0.5 });
    if (!cfg.token || cfg.needsPairing) {
      try { await request(cfg, "/health", {}, !background); }
      catch (error) {
        await apply(() => persist(cfg));
        throw error;
      }
      cfg.transport = "online"; cfg.lastCheckedAt = new Date().toISOString(); cfg.lastError = "";
      return apply(async () => { await persist(cfg); return cfg; });
    }
    let result;
    try { result = await request(cfg, "/state", {}, !background); }
    catch (error) {
      await apply(() => persist(cfg));
      throw error;
    }
    const before = new Map((cfg.jobs || []).map(j => [j.id, j]));
    cfg.jobs = result.jobs;
    cfg.diagnostics = result.diagnostics || [];
    cfg.transport = "online"; cfg.needsPairing = false;
    cfg.lastCheckedAt = cfg.lastSuccessAt = new Date().toISOString(); cfg.lastError = "";
    const beforeHerdr = new Map((cfg.herdrSubmissions || []).map(j => [j.id,j]));
    cfg.herdrLastCheckedAt = new Date().toISOString();
    try {
      const herdr = await request(cfg, "/herdr/state", {}, !background);
      cfg.herdrSubmissions = herdr.submissions || [];
      cfg.herdrWorkspaceRoot = herdr.workspaceRoot;
      cfg.herdrGate = herdr.gate;
      cfg.herdrStatusError = herdr.stale ? herdr.error : "";
      cfg.herdrTransport = herdr.stale ? "stale" : "online";
      if (!herdr.stale) cfg.herdrLastSuccessAt = new Date().toISOString();
    } catch(error) {
      // Legacy Plan workflows stay available if only the new handoff is unavailable.
      cfg.herdrStatusError = error.message;
      cfg.herdrTransport = "offline";
    }
    return apply(async () => {
      const graph = await getGraph();
      for (const job of cfg.jobs) {
        const node = graph.nodes[job.input.nodeId];
        if (!node || taskFinished(graph, node.id)) continue;
        if (before.get(job.id)?.revision === job.revision) continue;
        const patch = graphJobProjection(job);
        if (patch && (job.phase === "accepted" || !node.user?.accepted)) await patchNode({ nodeId: node.id, patch });
      }
      const projectedNodes = new Set();
      for (const job of [...(cfg.herdrSubmissions || [])].sort((a,b) =>
        String(b.createdAt || "").localeCompare(String(a.createdAt || "")))) {
        if (projectedNodes.has(job.nodeId)) continue;
        projectedNodes.add(job.nodeId);
        const node=graph.nodes[job.nodeId];
        const patch=herdrJobProjection(job,beforeHerdr.get(job.id),node);
        if(patch && !cfg.herdrStatusError && !job.observationStale)await patchNode({nodeId:node.id,patch,source:"herdr-lifecycle"});
      }
      await persist(cfg);
      return cfg;
    });
  }
  function poll() {
    if (!pollPromise) {
      pollPromise = config().then(cfg => synchronize(cfg, true))
        .finally(() => { pollPromise = null; });
    }
    return pollPromise;
  }
  chrome.alarms.onAlarm.addListener(alarm => {
    if (alarm.name === "sg-taskquay-feedback") {
      void poll().catch(() => {}).then(reconcileCompletions).catch(() => {});
    }
  });
  chrome.runtime.onStartup.addListener(() => {
    void poll().catch(() => {}).then(reconcileCompletions).catch(() => {});
  });
  void chrome.alarms.create("sg-taskquay-feedback", { periodInMinutes: 0.5 });
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message?.type?.startsWith("SG_TQ_")) return false;
    const own = sender.id === chrome.runtime.id && sender.url?.startsWith(chrome.runtime.getURL(""));
    if (!own) { sendResponse({ ok: false, error: "只接受 Graph 自身界面发起的操作" }); return false; }
    if (message.type === "SG_TQ_STATE") {
      poll().then(cfg => sendResponse(publicState(cfg)))
        .catch(error => sendResponse({ ok: false, error: error.message }));
      return true;
    }
    serialized(async () => {
      let cfg = await config();
      if (message.type === "SG_TQ_HERDR_CONTROL") {
        const previous = (cfg.herdrSubmissions || []).find(job => job.id === message.id);
        const result = await request(cfg, "/herdr/control", { id: message.id, action: message.action });
        cfg.herdrSubmissions = (cfg.herdrSubmissions || []).map(job => job.id === message.id ? result.submission : job);
        const newest = cfg.herdrSubmissions.filter(job => job.nodeId === result.submission.nodeId)
          .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")))[0];
        if (newest?.id === result.submission.id) {
          const graph = await getGraph(), node = graph.nodes[result.submission.nodeId];
          const patch = herdrJobProjection(result.submission, previous, node, { confirmedControl: true });
          if (patch) await patchNode({ nodeId: node.id, patch, source: "herdr-lifecycle" });
        }
        await persist(cfg);
        return { ...publicState(cfg), submission: result.submission };
      } else if (message.type !== "SG_TQ_STATE") throw new Error("未知 Taskquay 操作");
      cfg = await synchronize(cfg);
      return publicState(cfg);
    }).then(sendResponse).catch(error => sendResponse({ ok: false, error: error.message || "Taskquay 未响应" }));
    return true;
  });
  return {
    completeNodes(nodeIds) { return serialized(async () => complete(await config(), nodeIds)); },
    async sourceRequest(path, body = {}) {
      if (!["/herdr/sessions", "/herdr/changes", "/herdr/session", "/herdr/input", "/herdr/reply", "/herdr/reply/resolve", "/herdr/close"].includes(path))
        throw new Error("不支持的 Agent 来源操作");
      return request(await config(), path, body, false);
    },
    async acceptNodes(nodeIds, consoleReceipt) {
      return serialized(async () => {
        const cfg = await config();
        const state = await request(cfg, "/herdr/state");
        if (state.stale) throw new Error("执行状态尚未确认，未关闭会话");
        cfg.herdrSubmissions = state.submissions || [];
        for (const nodeId of nodeIds) {
          const job = cfg.herdrSubmissions.find(job => job.nodeId === nodeId);
          if (consoleReceipt && (!job || job.id !== consoleReceipt.receiptId ||
              (job.lifecycleRevision || job.revision || 0) !== consoleReceipt.receiptRevision ||
              (job.phase !== consoleReceipt.phase && job.phase !== "accepted") ||
              JSON.stringify(job.result || "") !== JSON.stringify(consoleReceipt.receiptResult) ||
              (job.sessionId || "") !== consoleReceipt.receiptSessionId))
            throw new Error("Agent 成果已变化，请查看最新回执后验收");
          if (!job || ["cancelled","accepted"].includes(job.phase)) continue;
          const result = await request(cfg, "/herdr/control", { id: job.id, action: "accept" });
          cfg.herdrSubmissions = cfg.herdrSubmissions.map(item => item.id === job.id ? result.submission : item);
        }
        await persist(cfg);
        return cfg.herdrSubmissions.filter(job => nodeIds.includes(job.nodeId));
      });
    },
  };
}
