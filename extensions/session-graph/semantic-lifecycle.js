// Only this worker's live calls can contribute to the running counter.
export function createSemanticCallRegistry() {
  const calls = new Map();
  return {
    begin(now = Date.now()) {
      const ticket = { id: crypto.randomUUID(), startedAt: now };
      calls.set(ticket.id, ticket);
      return ticket;
    },
    finish(ticket) {
      if (!ticket || calls.get(ticket.id) !== ticket) return false;
      calls.delete(ticket.id);
      return true;
    },
    get size() { return calls.size; },
  };
}

export function recoverSemanticState(graph, now = Date.now()) {
  const semantic = graph.semantic, metrics = semantic.metrics;
  const interrupted = Math.max(0, Number(metrics.activeCalls) || 0);
  let changed = interrupted > 0;
  if (interrupted) {
    metrics.interruptedCalls = (Number(metrics.interruptedCalls) || 0) + interrupted;
    metrics.activeCalls = 0;
    metrics.lastRecoveredAt = now;
  }
  if (semantic.status === "analyzing") {
    semantic.status = "interrupted";
    semantic.lastError = "后台已重启，未完成的正文将从已保存进度恢复。";
    changed = true;
  }
  const reorganization = graph.reorganization;
  if (reorganization.status === "analyzing") {
    Object.assign(reorganization, {
      status: "interrupted", startedAt: null,
      lastError: "上次全局整理已中断，等待正文恢复后重试。",
    });
    changed = true;
  }
  return changed;
}

export function withModelDeadline(operation, timeoutMs, onTimeout = () => {}) {
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const error = Object.assign(new Error("后台模型通道超时，已停止本次请求，可重试。"),
        { code: "MODEL_CHANNEL_TIMEOUT" });
      reject(error);
      onTimeout();
    }, timeoutMs);
  });
  return Promise.race([Promise.resolve().then(operation), deadline]).finally(() => clearTimeout(timer));
}
