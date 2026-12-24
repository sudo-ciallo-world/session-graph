import assert from "node:assert/strict";
import test from "node:test";
import { installHerdrSources } from "./herdr-source-bridge.js";

test("quiet transcripts back off to 60/120 s; activity, force, failures and restarts recover", async () => {
  const original = { chrome: globalThis.chrome, now: Date.now };
  let now = 100000, state = "idle", reads = 0, fail = false, listener;
  const evidence = { auto: { agentCursor: 1, agentRevision: "v1" }, semantic: {} };
  Date.now = () => now;
  globalThis.chrome = {
    storage: { local: { get: async () => ({ "ctg:herdr-sources:v1": { enabled: true } }) } },
    alarms: { create() {}, onAlarm: { addListener() {} } },
    runtime: { id: "TEST_ONLY", getURL: p => "chrome-extension://TEST_ONLY/" + p,
      onStartup: { addListener() {} }, onMessage: { addListener(fn) { listener = fn; } } },
  };
  const dependencies = {
    service: async route => {
      if (route === "/herdr/changes") return new Promise(() => {});
      if (route === "/herdr/sessions") return { complete: true, observedAt: now,
        sessions: [{ id: "TEST_ONLY_idle", state, observedAt: now }] };
      reads++;
      if (fail) throw Error("TEST ONLY offline");
      return { complete: true, messages: [], cursor: 1, revision: "v1" };
    },
    presence: async () => {}, evidence: async () => evidence, ingest: async () => {},
  };
  try {
    const bridge = installHerdrSources(dependencies);
    await bridge.sync();
    assert.equal(reads, 1);
    now += 30000; await bridge.sync();
    assert.equal(reads, 2);
    now += 30000; await bridge.sync();
    assert.equal(reads, 2, "unchanged observedAt is not an activity change");
    now += 30000; await bridge.sync();
    assert.equal(reads, 3);
    now += 60000; await bridge.sync();
    assert.equal(reads, 3, "third unchanged read waits 120 s");
    state = "working";
    await bridge.sync();
    assert.equal(reads, 4, "resumed activity bypasses the idle deadline");
    now += 30000; await bridge.sync();
    assert.equal(reads, 5);
    now += 30000; await bridge.sync();
    assert.equal(reads, 6, "active transcripts never back off beyond 30 s");
    const manual = await new Promise(resolve => listener({ type: "SG_AGENT_SYNC" },
      { id: "TEST_ONLY", url: "chrome-extension://TEST_ONLY/graph.html" }, resolve));
    assert.equal(manual.ok, true);
    assert.equal(reads, 7, "manual refresh bypasses the deadline");
    fail = true; now += 30000; await bridge.sync();
    assert.equal(reads, 8);
    fail = false; await bridge.sync();
    assert.equal(reads, 9, "failure does not lock out recovery");
    state = "blocked"; await bridge.sync();
    assert.equal(reads, 10, "a waiting-for-user transition is immediate");
    const restarted = installHerdrSources(dependencies);
    await restarted.sync();
    assert.equal(reads, 11, "restart does not inherit stale backoff");
  } finally { globalThis.chrome = original.chrome; Date.now = original.now; }
});
