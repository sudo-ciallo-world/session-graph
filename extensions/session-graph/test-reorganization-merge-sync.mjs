import test from "node:test";
import assert from "node:assert/strict";
import { emptyGraph } from "./graph-core.js";
import { mergeSyncPayloads, needsMergeRetry, installGraphBridge } from "./focusflow-bridge.js";
import { upgradeStorageFixture } from "./test-storage-fixture.mjs";

test("merged hidden sources keep syncing, closed canonical targets get context, undo clears pointer", () => {
  const graph = emptyGraph();
  graph.nodes.source = { id: "source", type: "Task", user: {}, auto: { title: "TEST ONLY source", mergedInto: "target" } };
  graph.nodes.target = { id: "target", type: "Task", user: {}, auto: { title: "TEST ONLY target" } };
  const old = [{ node_id: "source", hidden: true, title: "TEST ONLY", merged_into: "target" }];
  const payloads = mergeSyncPayloads(graph, [], old, null);
  assert.equal(payloads.length, 2);
  assert.equal(payloads[0].merged_into, "target");
  assert.equal(payloads[1].node_id, "target");
  assert.equal(payloads[1].timeline_selected, false);
  delete graph.nodes.source.auto.mergedInto;
  assert.equal(mergeSyncPayloads(graph, [], old, null)[0].merged_into, "");
});

test("a task deleted in Graph is marked deleted even as focus or daily task; a closed tab is not", () => {
  const graph = emptyGraph();
  graph.nodes.gone = { id: "gone", type: "Task", user: { deleted: true }, auto: { title: "TEST ONLY gone" } };
  graph.nodes.daily = { id: "daily", type: "Task", user: { deleted: true }, auto: { title: "TEST ONLY daily" } };
  graph.nodes.closed = { id: "closed", type: "Task", user: {}, auto: { title: "TEST ONLY closed" } };
  const old = [{ node_id: "gone", title: "TEST ONLY gone", hidden: false },
    { node_id: "daily", title: "TEST ONLY daily", hidden: false, daily_created: true },
    { node_id: "closed", title: "TEST ONLY closed", hidden: false }];
  const payloads = mergeSyncPayloads(graph, [], old, { node_id: "gone" });
  assert.deepEqual(payloads.map(p => [p.node_id, p.hidden, p.source_deleted === true]),
    [["gone", true, true], ["daily", true, true], ["closed", true, false]]);
  // Once FocusFlow has hidden it, no tombstone is sent again.
  const after = old.map(t => ({ ...t, hidden: t.node_id !== "closed" }));
  assert.deepEqual(mergeSyncPayloads(graph, [], after, null).map(p => p.node_id), ["closed"]);
});

test("pending migrations bypass unchanged context digest until released", () => {
  assert.ok(needsMergeRetry([{ merged_into: "target", merge_migration: { pending_count: 1 } }]));
  assert.ok(needsMergeRetry([{ merged_into: "target", merge_migration: { reason: "target_missing_or_cycle" } }]));
  assert.equal(needsMergeRetry([{ merged_into: "target", merge_migration: { pending_count: 0 } }]), false);
});

test("actual bridge uploads pending merges repeatedly and delivers undo without real network", async () => {
  const graph = emptyGraph();
  graph.nodes.source = { id: "source", type: "Task", user: {}, auto: { title: "TEST ONLY source", mergedInto: "target" } };
  graph.nodes.target = { id: "target", type: "Task", user: {}, auto: { title: "TEST ONLY target" } };
  let remote = [{ id: "source-id", node_id: "source", title: "TEST ONLY source", hidden: true,
    completed: false, merged_into: "target", merge_migration: { pending_count: 1 } }];
  const saved = { "ctg:focusflow:v1": { instanceId: "TEST ONLY", token: "TEST ONLY",
    statuses: {}, pending: [], state: { tasks: structuredClone(remote) } } };
  const listeners = [], uploads = [];
  const oldChrome = globalThis.chrome, oldFetch = globalThis.fetch;
  globalThis.chrome = {
    runtime: { id: "a".repeat(32), getURL: p => "chrome-extension://" + "a".repeat(32) + "/" + p,
      onMessage: { addListener: fn => listeners.push(fn) } },
    storage: { local: { get: async key => ({ [key]: saved[key] }),
      set: async values => Object.assign(saved, structuredClone(values)) },
      onChanged: { addListener() {} } },
    alarms: { create() {}, onAlarm: { addListener() {} } },
  };
  globalThis.fetch = async (url, options) => {
    if (url.endsWith("/desktop-tasks") || url.endsWith("/web/focus/claim")) return new Promise(() => {});
    if (url.endsWith("/sync")) uploads.push(JSON.parse(options.body));
    return { ok: true, json: async () => url.endsWith("/rewards/bank")
      ? { ledger: { available: [] } } : { tasks: structuredClone(remote), execution: {} } };
  };
  try {
    upgradeStorageFixture(chrome.storage);
    installGraphBridge({ getGraph: async () => graph, patchNode: async () => {} });
    const sync = () => new Promise(resolve => listeners[0]({ type: "SG_FF_SYNC" },
      { id: chrome.runtime.id, url: chrome.runtime.getURL("graph.html") }, resolve));
    for (let i = 0; i < 3; i++) assert.equal((await sync()).error, "");
    assert.equal(uploads.length, 3);
    assert.ok(uploads.every(u => u.tasks.some(t => t.node_id === "target" && !t.hidden)));
    remote[0].merge_migration.pending_count = 0;
    await sync();
    assert.equal(uploads.length, 3);
    delete graph.nodes.source.auto.mergedInto;
    await sync();
    assert.equal(uploads.at(-1).tasks.find(t => t.node_id === "source").merged_into, "");
  } finally {
    globalThis.chrome = oldChrome; globalThis.fetch = oldFetch;
  }
});
