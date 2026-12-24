// A sync projection must not rescan every edge for each task's dependencies:
// with ~14k edges that cost ~4 s of service-worker CPU on every FocusFlow sync.
import assert from "node:assert/strict";
import { blockingDependencies, dependencyIndex, emptyGraph } from "./graph-core.js";

globalThis.chrome = { storage: { local: { get: async () => ({}) }, onChanged: { addListener() {} } },
  runtime: { id: "TEST_ONLY" } };
const { graphTaskPayloads } = await import("./focusflow-bridge.js");

const graph = emptyGraph();
const node = (id, user = {}) => (graph.nodes[id] = { id, type: "Task", auto: { title: id }, user });
const edge = (id, type, from, to) => (graph.edges[id] = { id, type, from, to });
for (let i = 0; i < 60; i++) node(`TEST_ONLY_${i}`, { focusflowTimeline: true });
node("TEST_ONLY_done", { status: "resolved" });
node("TEST_ONLY_old", { mergedInto: "TEST_ONLY_done" });
edge("e1", "depends_on", "TEST_ONLY_1", "TEST_ONLY_2");
edge("e2", "depends_on", "TEST_ONLY_1", "TEST_ONLY_missing");
edge("e3", "depends_on", "TEST_ONLY_1", "TEST_ONLY_2"); // duplicate keeps first position
edge("e4", "depends_on", "TEST_ONLY_3", "TEST_ONLY_old"); // merged into a resolved task
edge("e5", "related_to", "TEST_ONLY_4", "TEST_ONLY_5");
for (let i = 0; i < 2000; i++) edge(`noise${i}`, "related_to", `TEST_ONLY_${i % 60}`, `TEST_ONLY_${(i + 1) % 60}`);

const index = dependencyIndex(graph);
for (const item of Object.values(graph.nodes)) {
  assert.deepEqual(blockingDependencies(graph, item, index), blockingDependencies(graph, item),
    `indexed lookup matches the edge scan for ${item.id}`);
}
assert.deepEqual(blockingDependencies(graph, graph.nodes.TEST_ONLY_1, index).map(d => d.node_id),
  ["TEST_ONLY_2", "TEST_ONLY_missing"]);
assert.equal(blockingDependencies(graph, graph.nodes.TEST_ONLY_3, index).length, 0,
  "a dependency merged into a resolved task no longer blocks");

let scans = 0;
const edges = graph.edges;
graph.edges = new Proxy(edges, { ownKeys(target) { scans++; return Reflect.ownKeys(target); } });
const payloads = graphTaskPayloads(graph);
assert.ok(payloads.length >= 60, "timeline tasks are projected");
assert.equal(payloads.find(p => p.node_id === "TEST_ONLY_1").dependency_blocked, true);
assert.equal(payloads.find(p => p.node_id === "TEST_ONLY_3").dependency_blocked, false);
assert.ok(scans <= 10, `one projection scans all edges a bounded number of times (got ${scans})`);
console.log(JSON.stringify({ payloads: payloads.length, scans }));
