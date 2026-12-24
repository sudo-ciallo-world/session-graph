import assert from "node:assert/strict";
import { emptyGraph, createUserNode } from "./graph-core.js";
import { installSidebarQueueBridge } from "./sidebar-queue-bridge.js";

// TEST ONLY: unchanged snapshots are not rebuilt or re-sent until the heartbeat.
const made = createUserNode(emptyGraph(), { type: "Task", title: "TEST ONLY skip" });
const graph = made.graph;
let changed;
globalThis.chrome = {
  storage: { local: { get: async () => ({}) }, onChanged: { addListener(fn) { changed = fn; } } },
  alarms: { onAlarm: { addListener() {} }, create() {} },
};
let uploads = 0, reads = 0, connected = true, pending = [], failNext = false;
const bridge = installSidebarQueueBridge({
  load: async () => ({ token: "TEST ONLY", state: { sidebar_queue_supported: true } }),
  getGraph: async () => { reads++; return graph; },
  request: async (_cfg, path) => {
    if (path === "/web/focus/claim") return new Promise(() => {});
    if (path === "/sidebar-queue") return { connected, requests: pending };
    if (failNext) { failNext = false; throw Error("TEST ONLY upload failed"); }
    uploads++; pending = [];
    return {};
  },
  acknowledgeReply: async () => {},
  timeouts: { heartbeat: 300 },
});
await bridge.sync();
const base = uploads;
assert.ok(base >= 1, "first round uploads");
await bridge.sync(); await bridge.sync();
assert.equal(uploads, base, "unchanged rounds skip upload");
const readsBefore = reads;
await bridge.sync();
assert.equal(reads, readsBefore, "unchanged rounds skip graph read");
changed({ "ctg:agent-sessions:v1": {
  oldValue: { TEST_ONLY: { state: "working", open: true } },
  newValue: { TEST_ONLY: { state: "blocked", open: true } },
} }, "local");
await bridge.sync();
assert.equal(uploads, base + 1, "storage change uploads");
changed({ "ctg:taskquay:v1": { oldValue: { revision: 1 }, newValue: { revision: 2 } } }, "local");
await bridge.sync();
assert.equal(uploads, base + 1, "unrelated storage change does not upload");
connected = false;
await bridge.sync();
assert.equal(uploads, base + 2, "FocusFlow reporting disconnected forces upload");
connected = true;
pending = [{ request_id: "TEST ONLY ack", id: "sidebar:x", revision: "r" }];
await bridge.sync();
assert.equal(uploads, base + 3, "ACK resolutions upload immediately");
changed({ "ctg:graph:v2": { newValue: {} } }, "local");
failNext = true;
await bridge.sync().catch(() => {});
await bridge.sync();
assert.equal(uploads, base + 4, "failed upload retries next round");
await new Promise(r => setTimeout(r, 350));
await bridge.sync();
assert.equal(uploads, base + 5, "heartbeat re-sends unchanged snapshot");
console.log("PASS sidebar queue skips unchanged rebuilds, keeps heartbeat/changes/ACK/retry");
process.exit(0);
