// Automatic refreshes share one queued run and at most one follow-up.
// Explicit user commands keep their existing ordering and are never discarded.
export function createCoalescedRefresh(run, enqueue) {
  let pending = null, started = false, again = false;
  return function refresh() {
    if (pending) {
      if (started) again = true;
      return pending;
    }
    pending = enqueue(async () => {
      started = true;
      return run();
    }).finally(() => {
      pending = null;
      started = false;
      if (again) {
        again = false;
        void refresh().catch(() => {});
      }
    });
    return pending;
  };
}
