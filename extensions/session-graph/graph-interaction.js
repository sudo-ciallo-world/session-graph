// Page-local gestures defer background work until every active gesture ends.
const active = new Set();
const pending = new Map();
let flushFrame = null;

export function beginGraphInteraction(reason) {
  active.add(reason);
}

export function deferGraphWork(key, work, { ignore = [] } = {}) {
  if (![...active].some(reason => !ignore.includes(reason))) { pending.delete(key); return false; }
  pending.set(key, work);
  return true;
}

export function endGraphInteraction(reason) {
  active.delete(reason);
  if (active.size || !pending.size || flushFrame !== null) return;
  flushFrame = requestAnimationFrame(() => {
    flushFrame = null;
    if (active.size) return;
    const work = [...pending.values()];
    pending.clear();
    for (const run of work) run();
  });
}
