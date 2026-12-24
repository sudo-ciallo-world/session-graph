export const GRAPH_RUNTIME_KEY = "ctg:graph-runtime:v1";
export const GRAPH_RUNTIME_PREFIX = GRAPH_RUNTIME_KEY + ":";
const legacyRoots = [["semantic", "metrics"], ["replyChecks"], ["tabToConversation"],
  ["priority", "pendingTaskIds"], ["consoleReviewReceipts"]];
const roots = [...legacyRoots, ...["status", "lastRunAt", "lastError"].map(key => ["semantic", key])];
const agentFields = ["agentState", "agentTaskMessageId", "agentSourceError"];
// Every new agent message appends a ref; keeping refs in shards stops that from
// recompressing and rewriting the whole graph and its active view.
const nodeFields = { $nodeUpdatedAt: "updatedAt", $nodeMessageRefs: "messageRefs" };
const nodePath = path => Object.hasOwn(nodeFields, path[0]) || path[0] === "$nodeAgent";
const strippedNodeFields = version => ["updatedAt", ...(version >= 2 ? agentFields : []),
  ...(version >= 3 ? ["messageRefs"] : [])];
const at = (object, path) => path.reduce((value, key) => value?.[key], object);
function put(object, path, value, remove = false) {
  const [key, ...rest] = path;
  const next = { ...object };
  if (rest.length) next[key] = put(object?.[key], rest, value, remove);
  else if (remove) delete next[key];
  else next[key] = value;
  return next;
}
const keyFor = (path, part) => GRAPH_RUNTIME_PREFIX + JSON.stringify(path) + ":" + part;
function bucket(key) {
  let hash = 2166136261;
  for (let i = 0; i < key.length; i++) hash = Math.imul(hash ^ key.charCodeAt(i), 16777619);
  return (hash >>> 0) % 64;
}
export const isGraphRuntimeKey = key => key === GRAPH_RUNTIME_KEY || key.startsWith(GRAPH_RUNTIME_PREFIX);
export const hasGraphRuntimeChanges = changes => Object.keys(changes).some(isGraphRuntimeKey);
export function graphRuntimePaths(changes) {
  return Object.entries(changes).filter(([key]) => key.startsWith(GRAPH_RUNTIME_PREFIX))
    .map(([, change]) => (change.newValue || change.oldValue)?.path || []);
}

// Fixed hash buckets keep a single reply/tab change local. Large counter maps
// and arrays are partitioned too; no append-only patch log or delayed durability.
// `nodes: false` splits only the root paths (semantic/reorganization/...): the
// node-field shards and cold nodes are left out, for runtime-only writes.
export function splitGraphRuntime(graph, { nodes: withNodes = true } = {}) {
  let cold = { ...graph };
  delete cold._graphRuntimeBase;
  const descriptors = [], parts = {};
  function add(path, value) {
    if (value === undefined) return;
    const kind = Array.isArray(value) ? "array" : value && typeof value === "object" ? "map" : "value";
    const descriptor = { path, kind, parts: [] };
    if (kind === "array") descriptor.length = value.length;
    const groups = kind === "map" ? new Map() : null;
    if (groups) for (const [id, entry] of Object.entries(value)) {
      const index = bucket(id);
      if (!groups.has(index)) groups.set(index, []);
      groups.get(index).push([id, entry]);
    }
    const entries = kind === "map" ? [...groups].sort(([a], [b]) => a - b)
      .map(([index, items]) => [index, Object.fromEntries(items)]) :
      kind === "array" ? Array.from({ length: Math.ceil(value.length / 128) },
        (_, index) => [index, value.slice(index * 128, index * 128 + 128)]) : [[0, value]];
    for (const [index, data] of entries) {
      const key = keyFor(path, index);
      descriptor.parts.push(key);
      parts[key] = { path, kind, index, data };
    }
    descriptors.push(descriptor);
  }
  for (const path of roots) {
    add(path, at(graph, path));
    if (at(graph, path) !== undefined) cold = put(cold, path, undefined, true);
  }
  if (graph.reorganization !== undefined) {
    // Each counter map has its own buckets instead of copying all historical IDs.
    if (graph.reorganization && typeof graph.reorganization === "object" && !Array.isArray(graph.reorganization)) {
      for (const key of Object.keys(graph.reorganization).sort()) add(["reorganization", key], graph.reorganization[key]);
    } else add(["reorganization"], graph.reorganization);
    delete cold.reorganization;
  }
  if (!withNodes) {
    delete cold.nodes;
    return { cold, index: { version: 3, reorganization: Object.hasOwn(graph, "reorganization"), descriptors }, parts };
  }
  const times = {}, agents = {}, refs = {};
  cold.nodes = Object.fromEntries(Object.entries(graph.nodes || {}).map(([id, node]) => {
    const fields = agentFields.filter(key => Object.hasOwn(node.auto || {}, key));
    const hasTime = Object.hasOwn(node.auto || {}, "updatedAt");
    const hasRefs = Object.hasOwn(node.auto || {}, "messageRefs");
    if (!hasTime && !hasRefs && !fields.length) return [id, node];
    const auto = { ...node.auto };
    if (hasTime) { times[id] = auto.updatedAt; delete auto.updatedAt; }
    if (hasRefs) { refs[id] = auto.messageRefs; delete auto.messageRefs; }
    if (fields.length) {
      agents[id] = Object.fromEntries(fields.map(key => [key, auto[key]]));
      for (const key of fields) delete auto[key];
    }
    return [id, { ...node, auto }];
  }));
  add(["$nodeUpdatedAt"], times);
  add(["$nodeAgent"], agents);
  add(["$nodeMessageRefs"], refs);
  return { cold, index: { version: 3, reorganization: Object.hasOwn(graph, "reorganization"), descriptors }, parts };
}

// The active view is selected from the graph as it was before refs became shards.
const messageRefsPrefix = keyFor(["$nodeMessageRefs"], "");
export function withMessageRefs(cold, partTexts) {
  const refs = Object.assign({}, ...Object.entries(partTexts)
    .filter(([key]) => key.startsWith(messageRefsPrefix)).map(([, text]) => JSON.parse(text).data));
  return applyValue(cold, ["$nodeMessageRefs"], refs);
}
export function runtimePartKeys(index) {
  return [1, 2, 3].includes(index?.version) ? index.descriptors.flatMap(item => item.parts) : [];
}
function applyValue(graph, path, value, remove = false) {
  if (!nodePath(path)) return put(graph, path, value, remove);
  const nodes = { ...graph.nodes };
  for (const [id, time] of Object.entries(value || {})) if (nodes[id]) {
    const auto = { ...nodes[id].auto };
    const field = nodeFields[path[0]];
    if (field) {
      if (time === undefined) delete auto[field];
      else auto[field] = time;
    } else {
      for (const field of agentFields) delete auto[field];
      if (time) Object.assign(auto, structuredClone(time));
    }
    nodes[id] = { ...nodes[id], auto };
  }
  return { ...graph, nodes };
}
export function mergeGraphRuntime(graph, values) {
  if (!graph?._graphRuntimeBase) return graph;
  const index = values[GRAPH_RUNTIME_KEY];
  if (index?.base !== graph._graphRuntimeBase) throw Error("Graph runtime snapshot mismatch; retry read");
  let merged = { ...graph };
  delete merged._graphRuntimeBase;
  // A reused view may contain timestamps removed since its previous snapshot.
  merged.nodes = Object.fromEntries(Object.entries(merged.nodes || {}).map(([id, node]) => {
    const fields = strippedNodeFields(index.version).filter(key => Object.hasOwn(node.auto || {}, key));
    if (!fields.length) return [id, node];
    const auto = { ...node.auto };
    for (const key of fields) delete auto[key];
    return [id, { ...node, auto }];
  }));
  for (const path of index.version >= 2 ? roots : legacyRoots)
    if (at(merged, path) !== undefined) merged = put(merged, path, undefined, true);
  if (index.reorganization) merged.reorganization = {};
  else delete merged.reorganization;
  for (const descriptor of index.descriptors) {
    let value = descriptor.kind === "map" ? {} : descriptor.kind === "array" ? [] : undefined;
    for (const key of descriptor.parts) {
      const part = values[key];
      if (!part) throw Error("Missing graph runtime shard; retry read");
      if (descriptor.kind === "map") value = { ...value, ...structuredClone(part.data) };
      else if (descriptor.kind === "array") value.push(...structuredClone(part.data));
      else value = structuredClone(part.data);
    }
    merged = applyValue(merged, descriptor.path, value);
  }
  return merged;
}

// Storage listeners patch metadata in place at the graph's ownership boundary.
// Nodes/edges retain identity; no decompression, parse or tree rebuild is needed.
export function applyGraphRuntimeChanges(graph, changes) {
  if (!graph) return graph;
  let next = graph;
  const indexChange = changes[GRAPH_RUNTIME_KEY];
  const index = indexChange?.newValue;
  const descriptors = new Map((index?.descriptors || []).map(item => [JSON.stringify(item.path), item]));
  if (index) for (const descriptor of index.descriptors) {
    const old = indexChange.oldValue?.descriptors?.find(item =>
      JSON.stringify(item.path) === JSON.stringify(descriptor.path));
    if (old?.kind !== descriptor.kind && !nodePath(descriptor.path))
      next = applyValue(next, descriptor.path,
        descriptor.kind === "map" ? {} : descriptor.kind === "array" ? [] : undefined);
  }
  const cleanRemoved = () => { if (indexChange?.oldValue) {
    const paths = new Set((index?.descriptors || []).map(item => JSON.stringify(item.path)));
    for (const descriptor of indexChange.oldValue.descriptors || []) {
      const replacement = (index?.descriptors || []).some(item =>
        item.path.slice(0, Math.min(item.path.length, descriptor.path.length))
          .every((key, position) => key === descriptor.path[position]));
      if (!paths.has(JSON.stringify(descriptor.path)) && !replacement)
        next = applyValue(next, descriptor.path, undefined, true);
    }
    if (indexChange.oldValue.reorganization && !index?.reorganization)
      next = put(next, ["reorganization"], undefined, true);
  } };
  for (const [key, change] of Object.entries(changes)) {
    if (!key.startsWith(GRAPH_RUNTIME_PREFIX)) continue;
    const part = change.newValue || change.oldValue;
    if (!part) continue;
    const { path, kind } = part;
    const descriptor = descriptors.get(JSON.stringify(path));
    if (index && (!descriptor || descriptor.kind !== kind)) continue;
    if (kind === "map") {
      const value = nodePath(path) ? {} : { ...at(next, path) };
      for (const id of Object.keys(change.oldValue?.kind === "map" ? change.oldValue.data : {})) {
        if (nodePath(path)) value[id] = undefined;
        else delete value[id];
      }
      for (const [id, item] of Object.entries(change.newValue?.data || {}))
        Object.defineProperty(value, id, { value: structuredClone(item), enumerable: true, configurable: true, writable: true });
      next = applyValue(next, path, value);
    } else if (kind === "array") {
      const value = [...(at(next, path) || [])];
      const offset = part.index * 128;
      for (let i = offset; i < Math.min(value.length, offset + 128); i++) delete value[i];
      for (const [position, item] of (change.newValue?.data || []).entries())
        value[offset + position] = structuredClone(item);
      next = applyValue(next, path, value);
    } else next = applyValue(next, path, structuredClone(change.newValue?.data), !change.newValue);
  }
  if (index) for (const descriptor of index.descriptors) {
    if (descriptor.kind === "array")
      next = put(next, descriptor.path, (at(next, descriptor.path) || []).slice(0, descriptor.length));
    else if (descriptor.kind === "map" && at(next, descriptor.path) === undefined && !nodePath(descriptor.path))
      next = put(next, descriptor.path, {});
  }
  cleanRemoved();
  if (index?.reorganization && !index.descriptors.some(item =>
    item.path.length === 1 && item.path[0] === "reorganization") && next.reorganization == null)
    next = { ...next, reorganization: {} };
  return next;
}

export async function readGraphStorage(keys, storage = chrome.storage.local) {
  const list = keys == null ? null : typeof keys === "string" ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys);
  for (let attempt = 0; attempt < 8; attempt++) {
    const initial = (await storage.get([GRAPH_RUNTIME_KEY]))[GRAPH_RUNTIME_KEY];
    const values = await storage.get(list == null ? null : [...new Set([...list, GRAPH_RUNTIME_KEY, ...runtimePartKeys(initial)])]);
    if (JSON.stringify(initial) === JSON.stringify(values[GRAPH_RUNTIME_KEY])) return values;
  }
  throw Error("Graph changed repeatedly during read; retry");
}
