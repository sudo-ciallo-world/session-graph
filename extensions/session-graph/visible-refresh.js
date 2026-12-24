// Hidden pages retain one refresh request, never a queue of stale snapshots.
export function createVisibleRefresh(refresh, doc = document) {
  let pending = false;
  function request() {
    if (doc.hidden) { pending = true; return; }
    pending = false;
    refresh();
  }
  function visibility() { if (!doc.hidden && pending) request(); }
  doc.addEventListener("visibilitychange", visibility);
  return { request, dispose() { doc.removeEventListener("visibilitychange", visibility); } };
}
