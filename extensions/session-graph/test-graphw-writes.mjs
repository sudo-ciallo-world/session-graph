import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { graphFixture } from "./test-graphw-fixture.mjs";
import { writeLocal, readLocal, decodeGraphSnapshot, GRAPH_STORAGE_KEY as KEY, ACTIVE_GRAPH_KEY as ACTIVE } from "./graph-storage.js";
import { mergeGraphRuntime } from "./graph-runtime.js";
const baseline = process.argv.includes("--baseline");
const values = {}, writes = [], listeners = [];
let fail = false;
globalThis.chrome = { storage: { local: {
  get: async keys => structuredClone(Object.fromEntries((keys == null ? Object.keys(values) :
    Array.isArray(keys) ? keys : [keys]).filter(key => key in values).map(key => [key, values[key]]))),
  set: async data => {
    if (fail) throw Error("TEST ONLY storage failure");
    const event = Object.fromEntries(Object.entries(data).filter(([key, value]) =>
      JSON.stringify(values[key]) !== JSON.stringify(value)).map(([key, value]) =>
      [key, { oldValue: values[key], newValue: structuredClone(value) }]));
    writes.push({ keys: Object.keys(data), bytes: Buffer.byteLength(JSON.stringify(data)) });
    Object.assign(values, structuredClone(data));
    listeners.forEach(fn => fn(event, "local"));
  },
  remove: async keys => { for (const key of keys) delete values[key]; },
}, onChanged: { addListener: fn => listeners.push(fn), removeListener() {} } } };
const graph = graphFixture();
const inputBytes = Buffer.byteLength(JSON.stringify(graph));
await writeLocal({ [KEY]: graph });
const activeBytes = Buffer.byteLength(JSON.stringify(values[ACTIVE]));
const read = (await readLocal([KEY]))[KEY];
assert.ok(isDeepStrictEqual(read, graph), "initial roundtrip preserves all graph fields");
const active = mergeGraphRuntime(await decodeGraphSnapshot(values[ACTIVE]), values);
assert.equal(Object.keys(active.nodes).length, 4300);
assert.equal(active.nodes.TEST_ONLY_0.source.text, graph.nodes.TEST_ONLY_0.source.text);
writes.length = 0;
const times = [], cpu = process.cpuUsage();
for (let i = 0; i < 18; i++) {
  if (i % 6 === 0) graph.semantic.metrics.lastStartedAt++;
  if (i % 6 === 1) graph.reorganization.replyCount++;
  if (i % 6 === 2) graph.replyChecks.TEST_ONLY_CONVERSATION_0.completedAt++;
  if (i % 6 === 3) graph.tabToConversation[1] = "TEST_ONLY_CONVERSATION_" + (i + 1);
  if (i % 6 === 4) graph.nodes.TEST_ONLY_0.auto.updatedAt++;
  if (i % 6 === 5) graph.reorganization.countedAssistantMessageIds["TEST_ONLY_NEW_" + i] = true;
  const started = performance.now();
  await writeLocal({ [KEY]: graph });
  times.push(performance.now() - started);
}
const usage = process.cpuUsage(cpu);
const summary = { fixture: "TEST ONLY 4300 nodes, 18 changes over simulated 180 seconds", inputBytes,
  activeBytes, maxBytesPerSmallChange: Math.max(...writes.map(row => row.bytes)),
  meanBytesPerSmallChange: Math.round(writes.reduce((sum, row) => sum + row.bytes, 0) / writes.length),
  fullWritesPerMinute: writes.filter(row => row.keys.includes(KEY)).length / 3,
  activeWrites: writes.filter(row => row.keys.includes(ACTIVE)).length,
  meanWriteWallMs: Math.round(times.reduce((a, b) => a + b) / times.length),
  cpuMsPerChange: Math.round((usage.user + usage.system) / 1000 / times.length) };
console.log(JSON.stringify(summary));
if (!baseline) {
  assert.ok(summary.maxBytesPerSmallChange < 200 * 1024);
  assert.equal(summary.fullWritesPerMinute, 0);
  assert.ok(activeBytes < 3 * 1024 * 1024);
  assert.equal(values[ACTIVE].storageFormat, "session-graph-gzip-v1");
}
assert.ok(isDeepStrictEqual((await readLocal([KEY]))[KEY], graph), "hot changes roundtrip");
if (!baseline) {
  const restart = await import("./graph-storage.js?TEST_ONLY_restart=" + Date.now());
  assert.ok(isDeepStrictEqual((await restart.readLocal([KEY]))[KEY], graph), "restart roundtrip");
  writes.length = 0;
  await restart.writeLocal({ [KEY]: graph });
  assert.equal(writes.filter(row => row.keys.includes(KEY)).length, 0, "restart reuses durable base");
  const changed = structuredClone(graph);
  changed.nodes.TEST_ONLY_0.user.title = "TEST ONLY manual edit";
  fail = true;
  await assert.rejects(restart.writeLocal({ [KEY]: changed, TEST_ONLY_receipt: true }), /storage failure/);
  assert.equal(values.TEST_ONLY_receipt, undefined);
  assert.ok(isDeepStrictEqual((await restart.readLocal([KEY]))[KEY], graph), "failed commit preserves previous graph");
  fail = false;
  writes.length = 0;
  await restart.writeLocal({ [KEY]: changed, TEST_ONLY_receipt: true });
  assert.equal(writes.length, 1, "user change and receipt committed atomically");
  assert.equal(values.TEST_ONLY_receipt, true);
  assert.ok(isDeepStrictEqual((await restart.readLocal([KEY]))[KEY], changed), "manual edit roundtrip");
  console.log("PASS restart, failed commit, immediate manual edit, atomic receipt");
}
