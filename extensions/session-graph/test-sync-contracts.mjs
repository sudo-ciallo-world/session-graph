import test from "node:test";
import assert from "node:assert/strict";
import { emptyGraph } from "./graph-core.js";
import { focusedTaskPayload, installGraphBridge } from "./focusflow-bridge.js";
import { taskquayStatus } from "./taskquay-core.js";
import { vikunjaStatus } from "./vikunja-status.js";
import { mergeFocusFlowConfig } from "./focusflow-config.js";
// Hot sync fields live in the runtime key since the cold/runtime split.
const stored = s => mergeFocusFlowConfig(s["ctg:focusflow:v1"], s["ctg:focusflow-runtime:v1"]);

test("future observations are unknown, not live", () => {
  const now = Date.now();
  const cfg = { connected: true, transport: "online",
    lastCheckedAt: new Date(now + 86400000).toISOString(),
    herdrSubmissions: [{ nodeId: "TEST", phase: "running" }] };
  assert.equal(taskquayStatus(cfg, now).online, false);
  assert.equal(vikunjaStatus(cfg, "TEST", now).phase, "stale");
});

test("automatic focus is not evidence of manual choice", () => {
  const g = emptyGraph();
  g.nodes.a = { id: "a", type: "Task", auto: { title: "TEST ONLY" }, user: {} };
  g.priority.orderedTaskIds = ["a"];
  assert.equal(focusedTaskPayload(g).focus_source, "automatic");
  g.view.userFocusNodeId = "a";
  assert.equal(focusedTaskPayload(g).focus_source, "manual");
});

test("lost sync baseline preserves explicit local completion", async () => {
  const g = emptyGraph();
  g.nodes.a = { id: "a", type: "Task", auto: { title: "TEST ONLY" },
    user: { status: "resolved" } };
  let listener;
  let remote = { id: "sg:test", node_id: "a", title: "TEST ONLY", completed: false, version: 1 };
  const saved = { "ctg:focusflow:v1": { instanceId: "TEST", token: "TEST ONLY",
    statuses: {}, pending: [], state: { tasks: [remote] } } };
  const oldChrome = globalThis.chrome, oldFetch = globalThis.fetch;
  globalThis.chrome = {
    runtime: { id: "test", getURL: p => "chrome-extension://test/" + p,
      onMessage: { addListener: fn => { listener = fn; } } },
    storage: { local: { get: async k => Object.fromEntries([k].flat().filter(x => x in saved).map(x => [x, structuredClone(saved[x])])),
      set: async v => Object.assign(saved, structuredClone(v)) }, onChanged: { addListener() {} } },
    alarms: { create() {}, onAlarm: { addListener() {} } },
  };
  globalThis.fetch = async (url, opts) => {
    if (url.endsWith("/action")) remote = { ...remote,
      completed: JSON.parse(opts.body).action === "complete", version: remote.version + 1 };
    return { ok: true, json: async () => ({ tasks: [remote], execution: {}, ledger: { available: [] } }) };
  };
  try {
    installGraphBridge({ getGraph: async () => structuredClone(g),
      patchNode: async p => Object.assign(g.nodes[p.nodeId].user, p.patch) });
    await new Promise(resolve => listener({ type: "SG_FF_SYNC" },
      { id: "test", url: chrome.runtime.getURL("graph.html") }, resolve));
    assert.equal(g.nodes.a.user.status, "resolved");
    assert.equal(remote.completed, true);
    assert.ok(stored(saved).syncDiagnostics.lastSuccessAt);
  } finally {
    globalThis.chrome = oldChrome;
    globalThis.fetch = oldFetch;
  }
});

async function fixture(run) {
  const graph = emptyGraph();
  graph.nodes.a = { id: "a", type: "Task", auto: { title: "TEST ONLY" }, user: {} };
  graph.priority.orderedTaskIds = ["a"];
  const remote = { id: "sg:test", node_id: "a", title: "TEST ONLY", completed: false, version: 1 };
  const saved = { "ctg:focusflow:v1": { instanceId: "TEST", token: "TEST ONLY SECRET",
    statuses: { a: "" }, pending: [], state: { tasks: [remote] } } };
  const oldChrome = globalThis.chrome, oldFetch = globalThis.fetch;
  let listener, reads = 0, selection, onRead = () => {};
  globalThis.chrome = {
    runtime: { id: "test", getURL: p => "chrome-extension://test/" + p,
      onMessage: { addListener: fn => { listener = fn; } } },
    storage: { local: { get: async k => Object.fromEntries([k].flat().filter(x => x in saved).map(x => [x, structuredClone(saved[x])])),
      set: async v => Object.assign(saved, structuredClone(v)) }, onChanged: { addListener() {} } },
    alarms: { create() {}, onAlarm: { addListener() {} } },
  };
  globalThis.fetch = async (url, opts) => {
    if (url.endsWith("/state")) onRead(++reads);
    if (url.endsWith("/sync") && JSON.parse(opts.body).focus_selection_ack) selection = undefined;
    return { ok: true, json: async () => ({ tasks: [remote], focus: selection,
      execution: {}, ledger: { available: [] } }) };
  };
  const patches = [];
  installGraphBridge({
    getGraph: async () => structuredClone(graph),
    patchNode: async p => { patches.push(p); Object.assign(graph.nodes[p.nodeId].user, p.patch); },
    focusNode: async p => {
      if ((graph.view.userFocusNodeId || "") !== p.expectedFocusNodeId) return { ok: false };
      graph.view.userFocusNodeId = p.nodeId;
      return { ok: true };
    },
  });
  const send = type => new Promise(resolve => listener({ type },
    { id: "test", url: chrome.runtime.getURL("graph.html") }, resolve));
  try {
    await run({ graph, remote, saved, send, patches,
      onRead: fn => { onRead = fn; }, select: value => { selection = value; } });
  } finally { globalThis.chrome = oldChrome; globalThis.fetch = oldFetch; }
}

test("user edit during sync readback is not overwritten", async () => {
  await fixture(async f => {
    f.onRead(n => { if (n === 2) f.graph.nodes.a.user.status = "resolved"; });
    await f.send("SG_FF_SYNC");
    assert.equal(f.graph.nodes.a.user.status, "resolved");
    assert.equal(f.patches.length, 0);
  });
});

test("native selection roundtrips to Graph and gets acknowledged", async () => {
  await fixture(async f => {
    f.select({ selection_id: "TEST-selection", selection_expected_node_id: "a", focus_node_id: "a" });
    const result = await f.send("SG_FF_SYNC");
    assert.equal(result.ok, true);
    assert.equal(f.graph.view.userFocusNodeId, "a");
    assert.equal(f.saved["ctg:focusflow:v1"].selectionAck, "TEST-selection");
    assert.equal(stored(f.saved).syncDiagnostics.selectionResult, "applied");
  });
});

test("stale native selection preserves newer manual Graph focus", async () => {
  await fixture(async f => {
    f.graph.nodes.b = { id: "b", type: "Task", auto: { title: "TEST ONLY B" }, user: {} };
    f.graph.view.userFocusNodeId = "b";
    f.select({ selection_id: "TEST-selection", selection_expected_node_id: "a", focus_node_id: "a" });
    await f.send("SG_FF_SYNC");
    assert.equal(f.graph.view.userFocusNodeId, "b");
    assert.equal(stored(f.saved).syncDiagnostics.selectionResult, "superseded_by_graph");
  });
});

test("diagnostics neither sync nor expose stored tokens", async () => {
  await fixture(async f => {
    const before = structuredClone(f.saved);
    const result = await f.send("SG_FF_DIAGNOSTICS");
    assert.equal(result.ok, true);
    assert.equal(JSON.stringify(result).includes("TEST ONLY SECRET"), false);
    assert.deepEqual(f.saved, before);
  });
});

