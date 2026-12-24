import test from "node:test";
import assert from "node:assert/strict";
import { installTaskquayBridge } from "./taskquay-bridge.js";
import { emptyGraph } from "./graph-core.js";
import { TASKQUAY_KEY } from "./taskquay-core.js";

test("manual acceptance immediately removes the queued local job from the active cache", async () => {
  const originalChrome = globalThis.chrome, originalFetch = globalThis.fetch;
  const job = { id: "TEST_ONLY_queued", nodeId: "task", phase: "queued" };
  const other = { id: "TEST_ONLY_other", nodeId: "other", phase: "queued" };
  const store = {
    [TASKQUAY_KEY]: { endpoint: "http://127.0.0.1:49994", token: "TEST_ONLY",
      jobs: [], herdrSubmissions: [job, other], transport: "online" },
    "ctg:cloud-sync:v1": { enabled: false },
  };
  globalThis.chrome = {
    storage: { onChanged: { addListener() {} }, local: {
      async get(keys) { return structuredClone(Object.fromEntries((Array.isArray(keys) ? keys : [keys])
        .filter(key => key in store).map(key => [key, store[key]]))); },
      async set(values) { Object.assign(store, structuredClone(values)); },
    } },
    runtime: { id: "TEST_ONLY", getURL: path => "chrome-extension://TEST_ONLY/" + path,
      onMessage: { addListener() {} }, onStartup: { addListener() {} } },
    alarms: { async create() {}, onAlarm: { addListener() {} } },
    action: { async setBadgeText() {}, async setBadgeBackgroundColor() {}, async setTitle() {} },
  };
  const controls = [];
  globalThis.fetch = async (url, options) => {
    if (String(url).endsWith("/herdr/state")) return Response.json({ submissions: [job, other] });
    assert.ok(String(url).endsWith("/herdr/control"));
    controls.push(JSON.parse(options.body));
    return Response.json({ submission: { ...job, phase: "accepted" } });
  };
  try {
    const bridge = installTaskquayBridge({ getGraph: async () => emptyGraph(), patchNode: async () => {} });
    await bridge.acceptNodes(["task"]);
    assert.deepEqual(controls, [{ id: job.id, action: "accept" }]);
    assert.equal(store[TASKQUAY_KEY].herdrSubmissions.find(item => item.id === job.id).phase, "accepted");
    assert.equal(store[TASKQUAY_KEY].herdrSubmissions.find(item => item.id === other.id).phase, "queued");
  } finally { globalThis.chrome = originalChrome; globalThis.fetch = originalFetch; }
});

test("console review rejects changed results and recovers a lost acceptance response without another close", async () => {
  const originalChrome = globalThis.chrome, originalFetch = globalThis.fetch;
  const job = { id: "TEST_ONLY_completed", nodeId: "task", phase: "completed",
    lifecycleRevision: 2, result: "TEST ONLY report", sessionId: "TEST_ONLY_session" };
  const receipt = { receiptId: job.id, receiptRevision: 2, phase: "completed",
    receiptResult: job.result, receiptSessionId: job.sessionId };
  const store = { [TASKQUAY_KEY]: { endpoint: "http://127.0.0.1:49994", token: "TEST_ONLY",
    jobs: [], herdrSubmissions: [job] }, "ctg:cloud-sync:v1": { enabled: false } };
  globalThis.chrome = {
    storage: { onChanged: { addListener() {} }, local: {
      async get(keys) { return structuredClone(Object.fromEntries((Array.isArray(keys) ? keys : [keys])
        .filter(key => key in store).map(key => [key, store[key]]))); },
      async set(values) { Object.assign(store, structuredClone(values)); },
    } },
    runtime: { id: "TEST_ONLY", getURL: path => "chrome-extension://TEST_ONLY/" + path,
      onMessage: { addListener() {} }, onStartup: { addListener() {} } },
    alarms: { async create() {}, onAlarm: { addListener() {} } },
    action: { async setBadgeText() {}, async setBadgeBackgroundColor() {}, async setTitle() {} },
  };
  let controls = 0;
  globalThis.fetch = async (url) => {
    if (String(url).endsWith("/herdr/state")) return Response.json({ submissions: [job] });
    assert.ok(String(url).endsWith("/herdr/control"));
    controls++;
    job.phase = "accepted";
    throw Error("TEST ONLY response lost after backend commit");
  };
  try {
    const bridge = installTaskquayBridge({ getGraph: async () => emptyGraph(), patchNode: async () => {} });
    await assert.rejects(bridge.acceptNodes(["task"], { ...receipt, receiptResult: "old" }), /成果已变化/);
    await assert.rejects(bridge.acceptNodes(["task"], { ...receipt, receiptRevision: 1 }), /成果已变化/);
    assert.equal(controls, 0);
    await assert.rejects(bridge.acceptNodes(["task"], receipt), /无法连接/);
    await bridge.acceptNodes(["task"], receipt);
    assert.equal(controls, 1);
    assert.equal(store[TASKQUAY_KEY].herdrSubmissions[0].phase, "accepted");
  } finally { globalThis.chrome = originalChrome; globalThis.fetch = originalFetch; }
});
