import { GRAPH_STORAGE_KEY, AGENT_SESSIONS_KEY, mergeLiveAgentSessions } from "./graph-storage.js";
import { activeGraph } from "./active-graph.js";
import { hasGraphRuntimeChanges, applyGraphRuntimeChanges } from "./graph-runtime.js";

// Graph values are JSON data. Copy containers only; strings are immutable and
// shared. ~7x faster than structuredClone on a 11k-node graph, which ran for
// every queued job and every commit. Non-plain objects fall back.
export function cloneGraphValue(value) {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    const n = value.length, out = new Array(n);
    for (let i = 0; i < n; i++) out[i] = cloneGraphValue(value[i]);
    return out;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return structuredClone(value);
  const out = {};
  for (const key of Object.keys(value)) {
    if (key === "__proto__") Object.defineProperty(out, key, { value: cloneGraphValue(value[key]), enumerable: true, writable: true, configurable: true });
    else out[key] = cloneGraphValue(value[key]);
  }
  return out;
}

// Callers own their mutable copy; failed writes never poison the durable cache.
export function createGraphMemory(load, { ownWrite = () => false, projectActive = activeGraph, onCopy } = {}) {
  function copy(value, kind) {
    if (!onCopy) return cloneGraphValue(value);
    const start = performance.now(), result = cloneGraphValue(value);
    onCopy(kind, performance.now() - start);
    return result;
  }
  let graph = null, pending = null, revision = 0;
  let active = null;
  const sealed = new WeakSet();
  function seal(value) {
    if (value && typeof value === "object" && !sealed.has(value)) {
      for (const child of Object.values(value)) seal(child);
      Object.freeze(value); sealed.add(value);
    }
    return value;
  }
  function mutableRoots(value) {
    const result = { ...value };
    for (const key of Object.keys(result)) if (key !== "nodes" && key !== "edges")
      result[key] = cloneGraphValue(value[key]);
    return result;
  }
  async function current() {
    while (!graph) {
      if (!pending) {
        const started = revision;
        const operation = Promise.resolve().then(load).then(value => {
          if (started === revision) { graph = copy(value, "load"); active = null; }
        }).finally(() => { if (pending === operation) pending = null; });
        pending = operation;
      }
      await pending;
    }
    return graph;
  }
  return {
    read: async () => copy(await current(), "read"),
    mutableCopy: value => copy(value, "read"),
    // Read-only access to the cached graph, without a copy. Callers must not
    // mutate it or keep it across an await.
    view: () => current(),
    snapshot: async () => seal(await current()),
    rootDraft: async () => mutableRoots(seal(await current())),
    revision: () => revision,
    active: async () => {
      const value = await current();
      active ||= projectActive(value);
      return cloneGraphValue(active);
    },
    sessions: async () => cloneGraphValue((await current()).agentSessions || {}),
    presence: async () => {
      const value = await current();
      return cloneGraphValue({ agentSessions: value.agentSessions || {}, replyChecks: value.replyChecks || {} });
    },
    commit(value) {
      revision++;
      if (sealed.has(value.edges)) {
        graph = mutableRoots(value);
        if (!sealed.has(value.nodes)) graph.nodes = Object.fromEntries(Object.entries(value.nodes).map(
          ([id, node]) => [id, sealed.has(node) ? node : cloneGraphValue(node)]));
      }
      else graph = copy(value, "commit");
      active = null;
    },
    commitSessions(sessions) {
      revision++;
      if (graph) graph = { ...graph, agentSessions: cloneGraphValue(sessions) };
      active = null;
    },
    acceptChanges(changes, area) {
      if (area !== "local") return;
      if (hasGraphRuntimeChanges(changes)) {
        revision++;
        if (graph) graph = applyGraphRuntimeChanges(graph, changes);
        if (active) active = applyGraphRuntimeChanges(active, changes);
      }
      if (changes[GRAPH_STORAGE_KEY]) {
        revision++;
        active = null;
        // Our own write echoes back with the graph already committed in memory;
        // reparsing megabytes for it only delays every pending-row update.
        if (!(graph && ownWrite(changes[GRAPH_STORAGE_KEY].newValue))) graph = null;
      }
      if (changes[AGENT_SESSIONS_KEY]) {
        revision++;
        active = null;
        if (graph) graph = { ...graph, agentSessions: mergeLiveAgentSessions(graph.agentSessions,
          cloneGraphValue(changes[AGENT_SESSIONS_KEY].newValue || {})) };
      }
    },
  };
}
