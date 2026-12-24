import assert from "node:assert/strict";
import test from "node:test";
import { createViewSnapshotReader } from "./view-snapshot.js";
import { GRAPH_STORAGE_KEY as KEY, encodeStoredGraph, decodeStoredGraph } from "./graph-storage.js";

test("all readers reuse committed events without new storage reads or mutable graph aliasing", async () => {
  let reads = 0;
  const original = { nodes: { a: { user: { title: "original" } } } };
  const reader = createViewSnapshotReader(async () => { reads++; return { [KEY]: original }; });
  const [first, second] = await Promise.all([reader.read(), reader.read()]);
  first[KEY].nodes.a.user.title = "optimistic";
  assert.equal(second[KEY].nodes.a.user.title, "original");
  const graph = { nodes: Object.fromEntries(Array.from({length:500},(_,i)=>[i,{id:String(i)}])) };
  reader.acceptChanges({ [KEY]: { newValue: encodeStoredGraph(graph) } }, "local");
  const large = decodeStoredGraph((await reader.read())[KEY]);
  large.nodes[0].id = "local edit";
  assert.equal(decodeStoredGraph((await reader.read())[KEY]).nodes[0].id, "0");
  assert.equal(reads, 1);
  reader.acceptChanges({ [KEY]: { newValue: undefined } }, "local");
  assert.equal((await reader.read())[KEY], undefined);
});

test("events arriving during initialization win over an older in-flight read", async () => {
  let finish;
  const reader = createViewSnapshotReader(() => new Promise(resolve => { finish = resolve; }));
  const pending = reader.read();
  await Promise.resolve();
  reader.acceptChanges({ [KEY]: { newValue: { nodes: { newest: {} } } } }, "local");
  finish({ [KEY]: { nodes: { old: {} } }, "ctg:inbox:v1": { items: ["unchanged"] } });
  const result = await pending;
  assert.ok(result[KEY].nodes.newest);
  assert.deepEqual(result["ctg:inbox:v1"].items, ["unchanged"]);
});

test("failed initialization remains retryable and non-local events do not poison the cache", async () => {
  let reads = 0;
  const reader = createViewSnapshotReader(async () => {
    if (++reads === 1) throw Error("storage unavailable");
    return { [KEY]: { nodes: {} } };
  });
  reader.acceptChanges({ [KEY]: { newValue: "bad" } }, "sync");
  await assert.rejects(reader.read());
  assert.deepEqual((await reader.read())[KEY], { nodes: {} });
});
