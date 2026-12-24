import { graphFixture } from "./test-graphw-fixture.mjs";
import { activeGraph } from "./active-graph.js";
import { normalizeGraph } from "./graph-core.js";
import { writeLocal, encodeStoredGraph, encodeGraphSnapshot, decodeGraphSnapshot,
  GRAPH_STORAGE_KEY as KEY, ACTIVE_GRAPH_KEY as ACTIVE } from "./graph-storage.js";
import { readGraphStorage, mergeGraphRuntime, applyGraphRuntimeChanges, hasGraphRuntimeChanges } from "./graph-runtime.js";

export async function writer(mode) {
  const graph = graphFixture();
  async function save() {
    if (mode === "before") {
      const snapshot = { ...graph, agentSessionsStorageVersion: 1 };
      const active = structuredClone(encodeStoredGraph(activeGraph(snapshot)));
      const encoded = await encodeGraphSnapshot(snapshot);
      await chrome.storage.local.set({ [KEY]: encoded, [ACTIVE]: active, "ctg:agent-sessions:v1": {} });
    } else await writeLocal({ [KEY]: graph });
  }
  await save();
  return { async change() { graph.semantic.metrics.totalCalls++; await save(); },
    inputBytes: JSON.stringify(graph).length };
}
export async function listener(mode) {
  const stored = await readGraphStorage([ACTIVE]);
  let graph = normalizeGraph(mergeGraphRuntime(await decodeGraphSnapshot(stored[ACTIVE]), stored));
  const stats = { events: 0, handlerMs: 0, peakJsBytes: 0, lastCount: graph.semantic.metrics.totalCalls, errors: [] };
  chrome.storage.onChanged.addListener(async (changes, area) => {
    if (area !== "local") return;
    const start = performance.now();
    try {
      if (mode === "before") {
        if (!changes[ACTIVE]) return;
        // The previous initial-view path decodes and normalizes the entire base.
        graph = normalizeGraph(await decodeGraphSnapshot(changes[ACTIVE].newValue));
      } else {
        if (!hasGraphRuntimeChanges(changes)) return;
        graph = applyGraphRuntimeChanges(graph, changes);
      }
      stats.events++;
      stats.handlerMs += performance.now() - start;
      stats.lastCount = graph.semantic.metrics.totalCalls;
      stats.peakJsBytes = Math.max(stats.peakJsBytes, performance.memory?.usedJSHeapSize || 0);
    } catch (error) { stats.errors.push(error.message); }
  });
  return stats;
}
