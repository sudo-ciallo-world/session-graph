// Compare incoming structured-clone snapshots once at ingestion, without
// allocating a graph-sized JSON string. Renders use shared object identities.
import { createTaskProjectionIndex, effectiveType, nodeEstimateSnapshot } from "./graph-core.js";

const TREE_FIELDS = ["nodes", "edges", "now", "view", "bindings", "tabToConversation", "agentSessions"];
const PRIORITY_FIELDS = ["items", "orderedTaskIds", "excludedTaskIds"];
const objectIds = new WeakMap();
let nextObjectId = 1;

function equalValue(a, b) {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const aKeys = Object.keys(a), bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (const key of aKeys) {
    if (!Object.hasOwn(b, key) || !equalValue(a[key], b[key])) return false;
  }
  return true;
}

function shareEntries(previous, incoming) {
  if (previous === incoming || !previous || !incoming) return incoming;
  const keys = Object.keys(incoming), entries = {};
  let changed = keys.length !== Object.keys(previous).length;
  for (const key of keys) {
    const same = Object.hasOwn(previous, key) && equalValue(previous[key], incoming[key]);
    Object.defineProperty(entries, key, { value: same ? previous[key] : incoming[key],
      enumerable: true, configurable: true, writable: true });
    if (!same) changed = true;
  }
  return changed ? entries : previous;
}

export function shareGraphTree(previous, incoming) {
  if (!previous) return { graph: incoming, changed: true };
  const graph = { ...incoming, priority: { ...incoming.priority } };
  let changed = false;
  for (const field of TREE_FIELDS) {
    if (field === "nodes" || field === "edges") {
      graph[field] = shareEntries(previous[field], incoming[field]);
      if (graph[field] !== previous[field]) changed = true;
      continue;
    }
    if (equalValue(previous[field], incoming[field])) graph[field] = previous[field];
    else changed = true;
  }
  for (const field of PRIORITY_FIELDS) {
    if (equalValue(previous.priority?.[field], incoming.priority?.[field])) {
      graph.priority[field] = previous.priority?.[field];
    } else changed = true;
  }
  return { graph, changed };
}

function identity(value) {
  if (!value || typeof value !== "object") return String(value);
  if (!objectIds.has(value)) objectIds.set(value, nextObjectId++);
  return objectIds.get(value);
}

export function graphTreeIdentity(graph) {
  return [
    ...TREE_FIELDS.map(field => identity(graph[field])),
    ...PRIORITY_FIELDS.map(field => identity(graph.priority?.[field])),
  ].join(":");
}

export function createNodeEstimateReader() {
  let signature = "", projection = null;
  const estimates = new Map();
  return (graph, node) => {
    const next = graphTreeIdentity(graph);
    if (signature !== next) {
      signature = next; projection = null; estimates.clear();
    }
    if (!estimates.has(node.id)) {
      if (!projection && effectiveType(node) === "Project") projection = createTaskProjectionIndex(graph);
      estimates.set(node.id, nodeEstimateSnapshot(graph, node, projection));
    }
    return estimates.get(node.id);
  };
}
