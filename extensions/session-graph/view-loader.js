// Commit the current read before starting one coalesced follow-up. Invalidating
// every in-flight read on notifications starves first paint on a busy graph.
export function createViewLoader(load) {
  let active = null, queued = null;
  function start(job) {
    active = job;
    Promise.resolve().then(() => load(job.initial)).then(job.resolve, job.reject).finally(() => {
      active = null;
      const next = queued;
      queued = null;
      if (next) start(next);
    });
  }
  return (initial = false) => {
    if (queued) {
      // A full worker refresh must not be downgraded by a storage notification.
      queued.initial = queued.initial && initial;
      return queued.promise;
    }
    const job = { initial };
    job.promise = new Promise((resolve, reject) => Object.assign(job, { resolve, reject }));
    if (active) queued = job;
    else start(job);
    return job.promise;
  };
}

// Late worker statistics enrich the current view without reviving old tab
// presence, bindings, titles or task snapshots.
export function mergeConversationStatistics(current, incoming) {
  return Object.fromEntries(Object.entries(current).map(([id, row]) => {
    const detail = incoming?.[id];
    return [id, detail ? { ...detail, ...row,
      ...(row.title === "会话统计加载中" && detail.title ? { title: detail.title } : {}),
      ...(!row.url && detail.url ? { url: detail.url } : {}),
      messageCount: detail.messageCount ?? row.messageCount,
      pendingCount: detail.pendingCount ?? row.pendingCount,
    } : row];
  }));
}
