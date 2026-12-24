import assert from "node:assert/strict";
import test from "node:test";
import { createCoalescedRefresh } from "./coalesced-refresh.js";
const flush = () => new Promise(setImmediate);
const deferred = () => {
  let resolve;
  return { promise: new Promise(done => { resolve = done; }), resolve: value => resolve(value) };
};

test("queued refreshes collapse; running changes get one follow-up behind user commands", async () => {
  const queue = [], seen = [], release = deferred();
  let calls = 0;
  const enqueue = fn => new Promise((resolve, reject) => queue.push(() => fn().then(resolve, reject)));
  const refresh = createCoalescedRefresh(async () => {
    seen.push("refresh"); calls++;
    if (calls === 1) await release.promise;
  }, enqueue);
  const first = refresh();
  for (let i = 0; i < 100; i++) assert.equal(refresh(), first);
  assert.equal(queue.length, 1);
  const running = queue.shift()();
  for (let i = 0; i < 100; i++) refresh();
  queue.push(async () => seen.push("user"));
  release.resolve();
  await running; await first; await flush();
  assert.equal(queue.length, 2);
  await queue.shift()();
  await queue.shift()();
  await flush();
  assert.deepEqual(seen, ["refresh", "user", "refresh"]);
  assert.equal(queue.length, 0);
});

test("a failed run still permits the pending follow-up and later refreshes", async () => {
  const release = deferred();
  let calls = 0;
  const refresh = createCoalescedRefresh(async () => {
    calls++;
    if (calls === 1) { await release.promise; throw Error("TEST ONLY offline"); }
  }, fn => Promise.resolve().then(fn));
  const first = refresh(), rejected = assert.rejects(first, /offline/);
  await flush();
  refresh();
  release.resolve();
  await rejected; await flush();
  assert.equal(calls, 2);
  await refresh();
  assert.equal(calls, 3);
});
