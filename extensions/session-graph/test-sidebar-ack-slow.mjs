import assert from "node:assert/strict";
import { emptyGraph, createUserNode } from "./graph-core.js";
import { installSidebarQueueBridge } from "./sidebar-queue-bridge.js";

// TEST ONLY: overlay ACKs stuck behind a busy write queue must not starve the heartbeat
// (FocusFlow empties the list 45 s after the last upload) and must never run twice.
const graph = createUserNode(emptyGraph(), { type: "Task", title: "TEST ONLY slow ack" }).graph;
globalThis.chrome = {
  storage: { local: { get: async () => ({}) }, onChanged: { addListener() {} } },
  alarms: { onAlarm: { addListener() {} }, create() {} },
};
const tick = ms => new Promise(resolve => setTimeout(resolve, ms));
// The bridge unref()s its timers; keep node alive while the test waits on them.
setInterval(() => {}, 1000);
let pending = [], uploads = [];
const calls = [], gates = new Map();
const bridge = installSidebarQueueBridge({
  load: async () => ({ token: "TEST ONLY", state: { sidebar_queue_supported: true } }),
  getGraph: async () => graph,
  request: async (_cfg, path, body) => {
    if (path === "/web/focus/claim") return new Promise(() => {});
    if (path === "/sidebar-queue") return { requests: pending };
    uploads.push(body);
    const done = new Set(body.resolutions.map(r => r.request_id));
    pending = pending.filter(r => !done.has(r.request_id));
    return {};
  },
  acknowledgeReply: row => {
    calls.push(row.request_id);
    return new Promise((resolve, reject) => gates.set(row.request_id, { resolve, reject }));
  },
  queueStatus: () => ({ active: { label: "TEST ONLY busy" }, interactivePending: 1, normalPending: 0, slow: [] }),
  timeouts: { ack: 50, heartbeat: 0 },
});
await bridge.sync();
const base = uploads.length;

pending = [1, 2, 3, 4, 5].map(n => ({ request_id: `TEST-ONLY-${n}`, id: `sidebar:${n}`, revision: "r" }));
const started = Date.now();
await bridge.sync();
assert.ok(Date.now() - started < 1000, "five stuck ACKs share one short wait instead of 5 x 10 s");
assert.equal(uploads.length, base + 1, "the snapshot still uploads while ACKs are stuck");
assert.deepEqual(uploads.at(-1).resolutions, [], "an unfinished ACK is not reported as done or failed");
assert.equal(uploads.at(-1).snapshot.webNavigation.sync.acksRunning, 5);
assert.equal(uploads.at(-1).snapshot.webNavigation.sync.queue.active.label, "TEST ONLY busy");

await bridge.sync();
assert.equal(calls.length, 5, "a still-running ACK is not started a second time (no double acceptance)");

const mark = uploads.length;
gates.get("TEST-ONLY-1").resolve();
gates.get("TEST-ONLY-2").reject(Error("TEST ONLY 验收节点不存在或已删除"));
await tick(30);
const late = uploads.slice(mark).flatMap(u => u.resolutions);
assert.deepEqual(late.map(r => r.request_id).sort(), ["TEST-ONLY-1", "TEST-ONLY-2"],
  "a late outcome is pushed at once, without waiting for the next tick");
assert.equal(late.find(r => r.request_id === "TEST-ONLY-1").error, "");
assert.match(late.find(r => r.request_id === "TEST-ONLY-2").error, /不存在/);

const before = uploads.length;
await bridge.sync();
assert.equal(uploads.length, before + 1);
assert.deepEqual(uploads.at(-1).resolutions, [], "each outcome is reported once");
assert.equal(calls.length, 5);
for (const n of [3, 4, 5]) gates.get(`TEST-ONLY-${n}`).resolve();
await tick(30);
assert.equal(pending.length, 0, "every request is eventually resolved");
console.log("PASS slow overlay ACKs: heartbeat keeps flowing, no double ACK, late outcomes pushed immediately");
process.exit(0);
