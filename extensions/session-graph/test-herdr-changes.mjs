import assert from "node:assert/strict";
import { test } from "node:test";
import { installHerdrSources } from "./herdr-source-bridge.js";

const tick = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms));
function chromeMock() {
  return {
    storage: { local: { get: async () => ({ "ctg:herdr-sources:v1": { enabled: true } }) } },
    alarms: { create() {}, onAlarm: { addListener() {} } },
    runtime: { id: "TEST_ONLY", getURL: p => `chrome-extension://TEST_ONLY/${p}`,
      onStartup: { addListener() {} }, onMessage: { addListener() {} } },
  };
}

test("TEST ONLY: a Herdr change refreshes presence at once, bypassing the 3 s throttle", async () => {
  const original = globalThis.chrome;
  globalThis.chrome = chromeMock();
  const calls = [], seen = [];
  let wake, state = "done", seq = 1;
  try {
    installHerdrSources({
      service: async (route, body) => {
        calls.push(route);
        if (route === "/herdr/sessions") return { complete: true, observedAt: Date.now(),
          sessions: [{ id: "herdr:TEST_ONLY", state }] };
        if (route === "/herdr/changes") {
          if (body.after !== seq) return { seq, changed: true };
          await new Promise(resolve => { wake = resolve; });
          return { seq: ++seq, changed: true };
        }
        return { complete: true, messages: [] };
      },
      presence: async sessions => { seen.push(sessions[0]?.state); },
      ingest: async () => {}, evidence: async () => ({ auto: {} }),
    });
    await tick(50);
    const before = seen.length;
    assert.ok(wake, "the bridge is waiting on Herdr changes");
    state = "idle"; wake();
    await tick(50);
    assert.equal(seen.at(-1), "idle", "viewed agent leaves the queue without waiting for the alarm");
    assert.ok(seen.length > before);
  } finally { globalThis.chrome = original; }
});

test("TEST ONLY: old Taskquay without the change route backs off instead of looping", async () => {
  const original = globalThis.chrome;
  globalThis.chrome = chromeMock();
  let changes = 0;
  try {
    installHerdrSources({
      service: async route => {
        if (route === "/herdr/changes") { changes++; throw Error("Taskquay 服务尚未启用 Graph 接口（404），未确认任务状态。"); }
        return { complete: true, observedAt: Date.now(), sessions: [] };
      },
      presence: async () => {}, ingest: async () => {}, evidence: async () => ({ auto: {} }),
    });
    await tick(300);
    assert.equal(changes, 1);
  } finally { globalThis.chrome = original; }
});
