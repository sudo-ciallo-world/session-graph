// Round 4 CPU fixes: own-write echoes, graph copies, reply-check scans.
import test from "node:test";
import assert from "node:assert/strict";
import { graphFixture } from "./test-graphw-fixture.mjs";

const values = {}, listeners = new Set();
let graphGets = 0;
// Echoes arrive later than set() resolves, like chrome.storage.onChanged.
globalThis.chrome = { storage: { local: {
  get: async keys => {
    keys = [].concat(keys);
    if (keys.includes("ctg:graph:v2")) graphGets++;
    return structuredClone(Object.fromEntries(keys.filter(key => key in values).map(key => [key, values[key]])));
  },
  set: async next => {
    const changes = Object.fromEntries(Object.entries(next).filter(([key, value]) =>
      JSON.stringify(values[key]) !== JSON.stringify(value)).map(([key, value]) =>
      [key, { oldValue: values[key], newValue: structuredClone(value) }]));
    Object.assign(values, structuredClone(next));
    setTimeout(() => { for (const fn of listeners) fn(changes, "local"); }, 5);
  },
  remove: async keys => {
    const changes = {};
    for (const key of [].concat(keys)) if (key in values) { changes[key] = { oldValue: values[key] }; delete values[key]; }
    setTimeout(() => { for (const fn of listeners) fn(changes, "local"); }, 5);
  },
}, onChanged: { addListener: fn => listeners.add(fn), removeListener: fn => listeners.delete(fn) } } };

const { writeLocal, GRAPH_STORAGE_KEY: KEY } = await import("./graph-storage.js");
const { createGraphMemory, cloneGraphValue } = await import("./graph-memory.js");
const settle = () => new Promise(resolve => setTimeout(resolve, 30));

test("back-to-back own writes do not force a stored-graph decode", async () => {
  const graph = graphFixture();
  Object.assign(graph.semantic, { status: "idle", lastRunAt: 1, lastError: "" });
  await writeLocal({ [KEY]: graph });
  await settle();
  graphGets = 0;
  for (let i = 0; i < 12; i++) {
    graph.semantic.status = i % 2 ? "idle" : "analyzing";
    graph.semantic.lastRunAt = 10 + i;
    await writeLocal({ [KEY]: graph });
  }
  await settle();
  graph.semantic.lastRunAt = 99;
  await writeLocal({ [KEY]: graph });
  await settle();
  assert.equal(graphGets, 0, "own echoes must not invalidate the persisted cache");
});

test("a foreign write still invalidates the persisted cache", async () => {
  const graph = graphFixture();
  Object.assign(graph.semantic, { status: "idle", lastRunAt: 1, lastError: "" });
  await writeLocal({ [KEY]: graph });
  await settle();
  const part = Object.keys(values).find(key => key.startsWith("ctg:graph-runtime:v1:"));
  assert.ok(part, "fixture writes runtime shards");
  await chrome.storage.local.set({ [part]: { foreign: true } });
  await settle();
  graphGets = 0;
  graph.semantic.lastRunAt = 2;
  await writeLocal({ [KEY]: graph });
  assert.equal(graphGets, 1, "foreign change must be re-read before the next write");
});

test("graph copies are independent plain data", () => {
  const source = JSON.parse('{"__proto__":{"x":1},"nodes":{"a":{"user":{"refs":[{"id":1}]}}},"n":null,"s":"t"}');
  const copy = cloneGraphValue(source);
  assert.equal(JSON.stringify(copy), JSON.stringify(source));
  assert.equal(Object.getPrototypeOf(copy), Object.prototype);
  copy.nodes.a.user.refs[0].id = 2;
  assert.equal(source.nodes.a.user.refs[0].id, 1);
  const dated = cloneGraphValue({ when: new Date(5) });
  assert.ok(dated.when instanceof Date);
});

test("graph memory view shares, read copies, revision tracks commits", async () => {
  const memory = createGraphMemory(async () => ({ nodes: { a: { id: "a" } } }), { projectActive: value => value });
  const view = await memory.view();
  assert.equal(view, await memory.view());
  const read = await memory.read();
  read.nodes.a.changed = true;
  assert.equal((await memory.view()).nodes.a.changed, undefined);
  const before = memory.revision();
  memory.commit(read);
  assert.equal(memory.revision(), before + 1);
  assert.equal((await memory.view()).nodes.a.changed, true);
  read.nodes.a.later = true;
  assert.equal((await memory.view()).nodes.a.later, undefined, "commit keeps its own copy");
});
