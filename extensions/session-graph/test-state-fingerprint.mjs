// FocusFlow /state is ~13 MB; an unchanged state must come back as a tiny "unchanged" reply.
import assert from "node:assert/strict";
import { installGraphBridge } from "./focusflow-bridge.js";
import { emptyGraph } from "./graph-core.js";

const KEY = "ctg:focusflow:v1";
const original = { chrome: globalThis.chrome, fetch: globalThis.fetch,
  interval: globalThis.setInterval, timeout: globalThis.setTimeout, clear: globalThis.clearTimeout };
let listener, revision = 1, tick = 0, full = 0, unchanged = 0, small = 0, lyingUnchanged = false, tasksAware = false;
let coldWrites = 0;
const asked = [];
const tasks = Array.from({ length: 8 }, (_, i) => ({ id: `TEST_ONLY_${i}`, node_id: `TEST_ONLY_${i}`,
  title: "TEST ONLY", version: 1, nodes: [] }));
const stored = { [KEY]: { token: "TEST_ONLY", instanceId: "TEST_ONLY", pending: [], statuses: {}, state: { tasks: [] } } };
try {
  globalThis.setInterval = () => 0;
  globalThis.setTimeout = () => 0;
  globalThis.clearTimeout = () => {};
  globalThis.chrome = {
    runtime: { id: "TEST_ONLY", getURL: path => "chrome-extension://TEST_ONLY/" + path,
      onMessage: { addListener(fn) { listener = fn; } } },
    storage: { local: {
      get: async keys => structuredClone(Object.fromEntries([].concat(keys).map(key => [key, stored[key]]))),
      set: async values => { if (KEY in values) coldWrites++; Object.assign(stored, structuredClone(values)); },
    }, onChanged: { addListener() {} } },
    alarms: { create() {}, onAlarm: { addListener() {} } },
  };
  globalThis.fetch = async (url, init = {}) => {
    const path = new URL(url).pathname;
    if (path.endsWith("/desktop-tasks") || path.endsWith("/web/focus/claim")) return new Promise(() => {});
    let value = {};
    if (path.endsWith("/state")) {
      const fingerprint = "fp-" + revision + "-" + tick;
      const tasksFingerprint = "tfp-" + revision;
      const sent = init.body ? JSON.parse(init.body) : {};
      const held = sent.if_fingerprint;
      asked.push(held);
      if (lyingUnchanged && held) { lyingUnchanged = false; unchanged++; value = { unchanged: true, fingerprint: "fp-other" }; }
      else if (held === fingerprint) { unchanged++; value = { unchanged: true, fingerprint }; }
      else if (tasksAware && sent.if_tasks_fingerprint === tasksFingerprint) {
        small++; value = { focus: { tick }, console_resume: { TEST_ONLY_1: { active_seconds: tick } },
          tasks_unchanged: true, fingerprint, tasks_fingerprint: tasksFingerprint };
      }
      else { full++; value = { tasks: structuredClone(tasks), focus: { tick }, fingerprint,
        ...(tasksAware ? { tasks_fingerprint: tasksFingerprint } : {}) }; }
    }
    if (path.endsWith("/rewards/bank")) value = { ledger: { available: [], matches: [], points: { units: 0 } } };
    return { ok: true, status: 200, json: async () => value };
  };
  installGraphBridge({ getGraph: async () => emptyGraph(), patchNode: async () => {} });
  const send = () => new Promise(resolve => listener({ type: "SG_FF_SYNC" },
    { id: "TEST_ONLY", url: "chrome-extension://TEST_ONLY/graph.html" }, resolve));

  assert.equal((await send()).ok, true);
  assert.equal(asked[0], undefined, "first read has nothing to compare against");
  const fullAfterFirst = full;
  for (let i = 0; i < 4; i++) assert.equal((await send()).ok, true);
  assert.equal(full, fullAfterFirst, "unchanged state is never downloaded again");
  assert.ok(unchanged >= 4);
  assert.equal(stored[KEY].state.tasks.length, 8, "saved state still holds every task");

  tasks[3].title = "TEST ONLY changed"; revision++;
  assert.equal((await send()).ok, true);
  assert.equal(full, fullAfterFirst + 1, "a changed state is downloaded once");
  assert.equal(stored[KEY].state.tasks.find(task => task.id === "TEST_ONLY_3").title, "TEST ONLY changed");

  // A reply that claims "unchanged" for a different fingerprint must not reuse the held copy.
  lyingUnchanged = true;
  const before = full;
  assert.equal((await send()).ok, true);
  assert.ok(full > before, "mismatched unchanged reply falls back to a full read");

  // A FocusFlow that fingerprints tasks separately: timer ticks move the full
  // fingerprint but must neither re-download tasks nor rewrite the big key.
  tasksAware = true; tick++;
  assert.equal((await send()).ok, true);
  const fullBeforeTicks = full, coldBeforeTicks = coldWrites;
  for (let i = 0; i < 4; i++) { tick++; assert.equal((await send()).ok, true); }
  assert.equal(full, fullBeforeTicks, "timer-only changes reuse the held task list");
  assert.ok(small >= 4, "timer-only changes come back as small replies");
  assert.equal(coldWrites, coldBeforeTicks, "timer-only changes never rewrite the stored task list");
  assert.equal(stored[KEY].state.tasks.length, 8, "stored state keeps every task");
  assert.equal(stored[KEY].state.fingerprint, undefined, "fingerprints live in the small runtime key");
  assert.equal(stored[KEY].state.console_resume, undefined, "execution checkpoints live in the small runtime key");
  assert.equal(stored["ctg:focusflow-runtime:v1"].state.console_resume.TEST_ONLY_1.active_seconds, tick);
  tasks[5].title = "TEST ONLY changed again"; revision++; tick++;
  assert.equal((await send()).ok, true);
  assert.equal(full, fullBeforeTicks + 1, "a task change is downloaded once");
  assert.equal(stored[KEY].state.tasks.find(task => task.id === "TEST_ONLY_5").title, "TEST ONLY changed again");
  console.log(JSON.stringify({ full, unchanged, small, coldWrites, reads: asked.length }));
} finally {
  globalThis.chrome = original.chrome; globalThis.fetch = original.fetch;
  globalThis.setInterval = original.interval; globalThis.setTimeout = original.timeout;
  globalThis.clearTimeout = original.clear;
}
