import assert from "node:assert/strict";
import { installGraphBridge } from "./focusflow-bridge.js";
import { emptyGraph } from "./graph-core.js";

const KEY = "ctg:focusflow:v1", HOT = "ctg:focusflow-runtime:v1";
const original = { chrome: globalThis.chrome, fetch: globalThis.fetch, now: Date.now,
  interval: globalThis.setInterval, timeout: globalThis.setTimeout, clear: globalThis.clearTimeout };
let now = 100000, failure = false, reads = 0, listener;
const changes = [], writes = [], tasks = Array.from({ length: 32 }, (_, i) => ({
  id: `TEST_ONLY_${i}`, node_id: `TEST_ONLY_${i}`, title: "TEST ONLY", version: 1,
  nodes: [{ id: `TEST_ONLY_${i}`, message_refs: [], source_messages: [{ text: "TEST_ONLY_CONTEXT ".repeat(4096) }] }],
}));
const stored = { [KEY]: { token: "TEST_ONLY", instanceId: "TEST_ONLY", pending: [], statuses: {}, state: { tasks } } };
function changedPaths(before, after, prefix = "") {
  if (JSON.stringify(before) === JSON.stringify(after)) return [];
  if (!before || !after || typeof before !== "object" || typeof after !== "object" ||
      Array.isArray(before) || Array.isArray(after)) return [prefix];
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .flatMap(key => changedPaths(before[key], after[key], prefix ? `${prefix}.${key}` : key));
}
try {
  Date.now = () => now;
  globalThis.setInterval = () => 0;
  globalThis.setTimeout = () => 0;
  globalThis.clearTimeout = () => {};
  globalThis.chrome = {
    runtime: { id: "TEST_ONLY", getURL: path => "chrome-extension://TEST_ONLY/" + path,
      onMessage: { addListener(fn) { listener = fn; } } },
    storage: {
      local: {
        get: async keys => {
          const list = Array.isArray(keys) ? keys : [keys];
          if (list.includes(KEY)) reads++;
          return structuredClone(Object.fromEntries(list.map(key => [key, stored[key]])));
        },
        set: async values => {
          const event = {};
          for (const [key, value] of Object.entries(values)) {
            event[key] = { oldValue: stored[key], newValue: structuredClone(value) };
            if (key === KEY || key === HOT) writes.push({
              key, at: now, bytes: Buffer.byteLength(JSON.stringify(value)),
              paths: changedPaths(stored[key], value),
            });
          }
          Object.assign(stored, structuredClone(values));
          for (const fn of changes) fn(event, "local");
        },
      },
      onChanged: { addListener(fn) { changes.push(fn); } },
    },
    alarms: { create() {}, onAlarm: { addListener() {} } },
  };
  globalThis.fetch = async url => {
    const path = new URL(url).pathname;
    if (path.endsWith("/desktop-tasks") || path.endsWith("/web/focus/claim")) return new Promise(() => {});
    if (failure && path.endsWith("/state")) throw Error("TEST ONLY offline " + now);
    let value = {};
    if (path.endsWith("/state")) value = { tasks: structuredClone(tasks),
      execution: { task_id: tasks[0].id, phase: "running", server_time: now / 1000, elapsed_seconds: now / 1000 },
      main_task_stall: { remaining_seconds: 10000 - now / 1000 } };
    if (path.endsWith("/rewards/bank")) value = { ledger: { available: [], matches: [], points: { units: 0 } } };
    return { ok: true, status: 200, json: async () => value };
  };
  installGraphBridge({ getGraph: async () => emptyGraph(), patchNode: async () => {} });
  const send = () => new Promise(resolve => listener({ type: "SG_FF_SYNC" },
    { id: "TEST_ONLY", url: "chrome-extension://TEST_ONLY/graph.html" }, resolve));
  for (let i = 0; i < 13; i++) {
    now = 100000 + i * 10000;
    assert.equal((await send()).ok, true);
  }
  const cold = writes.filter(row => row.key === KEY && row.at >= 160000 && row.at < 220000);
  const hot = writes.filter(row => row.key === HOT);
  const steadyHot = hot.filter(row => row.at >= 160000 && row.at < 220000);
  const beforeFailure = writes.length;
  failure = true;
  for (let i = 1; i <= 3; i++) { now += 10000; await send(); }
  const failureCold = writes.slice(beforeFailure).filter(row => row.key === KEY);
  const result = {
    fixture: "TEST ONLY synthetic 32 tasks; not production measurements",
    steadySeconds: 60, largeWritesPerMinute: cold.length,
    largeBytesPerWrite: writes.find(row => row.key === KEY)?.bytes || 0,
    steadyLargeBytes: cold.reduce((sum, row) => sum + row.bytes, 0),
    hotMaxBytes: Math.max(0, ...hot.map(row => row.bytes)),
    hotWritesPerMinute: steadyHot.length,
    steadyHotBytes: steadyHot.reduce((sum, row) => sum + row.bytes, 0),
    fullConfigReads: reads, failureLargeWrites: failureCold.length,
    changingFields: [...new Set(cold.flatMap(row => row.paths))],
  };
  console.log(JSON.stringify(result));
  if (!process.argv.includes("--baseline")) {
    assert.ok(cold.length <= 1, "unchanged tasks write the large key at most once per minute");
    assert.equal(failureCold.length, 0, "errors only update small runtime state");
    assert.equal(reads, 1, "worker reads the full config once across repeated sync/polls");
    assert.ok(hot.length > 0 && result.hotMaxBytes < 16384);
  }
} finally {
  globalThis.chrome = original.chrome; globalThis.fetch = original.fetch; Date.now = original.now;
  globalThis.setInterval = original.interval; globalThis.setTimeout = original.timeout;
  globalThis.clearTimeout = original.clear;
}
