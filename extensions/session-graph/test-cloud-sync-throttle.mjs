import assert from "node:assert/strict";
import test from "node:test";
import { emptyGraph } from "./graph-core.js";

test("cloud auto-sync is bounded, not starved by edits, and manual sync remains immediate", async () => {
  const original = { chrome: globalThis.chrome, fetch: globalThis.fetch,
    now: Date.now, setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
  let now = 100000, serial = 0, push = 0, listener, change, alarm, fail = false, release;
  const timers = new Map(), periods = [];
  const stored = { "ctg:cloud-sync:v1": {
    enabled: true, endpoint: "http://TEST-ONLY.invalid", token: "TEST_ONLY", deviceId: "TEST_ONLY",
  }, "ctg:taskquay:v1": { token: "TEST_ONLY" } };
  Date.now = () => now;
  globalThis.setTimeout = (fn, delay) => { timers.set(++serial, { fn, at: now + delay }); return serial; };
  globalThis.clearTimeout = id => timers.delete(id);
  globalThis.chrome = {
    storage: {
      local: { get: async keys => Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map(k => [k, structuredClone(stored[k])])),
        set: async values => Object.assign(stored, structuredClone(values)) },
      onChanged: { addListener(fn) { change = fn; } },
    },
    runtime: { onMessage: { addListener(fn) { listener = fn; } } },
    alarms: { create(name, config) { periods.push(config.periodInMinutes); },
      onAlarm: { addListener(fn) { alarm = fn; } } },
  };
  globalThis.fetch = async url => {
    if (String(url).includes("/push")) { push++; if (release) await release.promise; }
    if (fail) throw Error("TEST ONLY offline");
    return { ok: true, json: async () => ({ commands: [] }) };
  };
  const flush = async () => { for (let i = 0; i < 12; i++) await new Promise(setImmediate); };
  const advance = async ms => {
    now += ms;
    for (const [id, timer] of [...timers]) if (timer.at <= now) { timers.delete(id); timer.fn(); }
    await flush();
  };
  const changed = () => change({ "ctg:graph:v2": { newValue: {} } }, "local");
  const manual = () => new Promise(resolve => listener({ type: "SG_CLOUD_SYNC_NOW" }, {}, resolve));
  try {
    const { installCloudSync } = await import("./cloud-sync.js?throttle-test");
    installCloudSync({ getGraph: async () => emptyGraph(), addInboxItem: async () => {} });
    assert.deepEqual(periods, [5]);
    await advance(1500);
    assert.equal(push, 1);
    for (let i = 0; i < 100; i++) changed();
    assert.equal(timers.size, 1);
    await advance(59000);
    changed();
    await advance(1000);
    assert.equal(push, 2, "new edits cannot postpone an already scheduled upload");
    assert.equal((await manual()).ok, true);
    assert.equal(push, 3, "manual sync bypasses the automatic one-minute spacing");
    changed();
    fail = true;
    await advance(60000);
    assert.equal(stored["ctg:cloud-sync:v1"].lastError, "TEST ONLY offline");
    fail = false;
    alarm({ name: "ctg-cloud-sync" });
    await advance(60000);
    assert.equal(push, 4);
    assert.equal(stored["ctg:cloud-sync:v1"].lastError, "");
    let done;
    release = { promise: new Promise(resolve => { done = resolve; }) };
    const busy = manual();
    await flush();
    changed();
    await advance(60000);
    done(); await busy; release = null; await flush();
    await advance(5000);
    assert.equal(push, 6, "an edit during a slow upload gets one follow-up");
    stored["ctg:cloud-sync:v1"].enabled = false;
    changed(); await advance(60000);
    assert.equal(push, 6, "disabled cloud sync stays disabled");
  } finally {
    globalThis.chrome = original.chrome; globalThis.fetch = original.fetch; Date.now = original.now;
    globalThis.setTimeout = original.setTimeout; globalThis.clearTimeout = original.clearTimeout;
  }
});
