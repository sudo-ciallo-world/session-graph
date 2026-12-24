import { compressGraphText, decompressGraphText } from "./graph-compression.js";
import { activeGraph, activeRefsSignature } from "./active-graph.js";
import { FOCUSFLOW_KEY, FOCUSFLOW_RUNTIME_KEY, mergeFocusFlowConfig } from "./focusflow-config.js";
import { GRAPH_RUNTIME_KEY, splitGraphRuntime, mergeGraphRuntime, readGraphStorage,
  isGraphRuntimeKey, withMessageRefs } from "./graph-runtime.js";
import { sameJsonContent } from "./json-content.js";

export const GRAPH_STORAGE_KEY = "ctg:graph:v2";
export const AGENT_SESSIONS_KEY = "ctg:agent-sessions:v1";
export const ACTIVE_GRAPH_KEY = "ctg:active-graph:v1";
export const GRAPH_STORAGE_FORMAT = "session-graph-json-v1";
export const GRAPH_COMPRESSED_FORMAT = "session-graph-gzip-v1";
// Closed/accepted nodes and edges are most of the stored graph but rarely
// change. They live in their own key, so ordinary writes (semantic parses,
// node edits) stop restringifying and recompressing them. Readers merge it
// back in the original key order; the merged graph is unchanged.
export const GRAPH_ARCHIVE_KEY = "ctg:graph-archive:v1";
const GRAPH_ARCHIVE_FORMAT = "session-graph-archive-v1";
const ARCHIVE_MIN_TEXT = 1000000, LIVE_HIDDEN_LIMIT = 2000000;
const NO_ARCHIVE = { id: null, text: "", nodes: new Set(), edges: new Set() };
let decodedArchive = null;
let decodedSnapshot = null;
let graphWriteTail = Promise.resolve();
let decodedExpiry = null;
let persistedGraph = null;
let cacheStorage = null;
let cacheListenerStorage = null, cacheListener = null;
let cacheGeneration = 0;
const expectedWrites = new Map();
// Encoded snapshots compare by their immutable payload string; small values by JSON.
const writeToken = value => value === undefined ? "u" :
  (isEncodedGraph(value) || isGraphArchive(value)) && typeof value.data === "string" ? "e" + value.data :
    "j" + JSON.stringify(value);
function expectWrite(key, value) {
  const pending = expectedWrites.get(key);
  if (!pending) expectedWrites.set(key, [writeToken(value)]);
  else { pending.push(writeToken(value)); if (pending.length > 32) pending.splice(0, pending.length - 32); }
}
function watchGraphWrites() {
  if (cacheListenerStorage === chrome.storage) return;
  cacheListenerStorage?.onChanged?.removeListener?.(cacheListener);
  cacheListenerStorage = chrome.storage;
  expectedWrites.clear();
  cacheListener = (changes, area) => {
    if (area !== "local") return;
    for (const [key, change] of Object.entries(changes)) {
      if (![GRAPH_STORAGE_KEY, GRAPH_ARCHIVE_KEY, ACTIVE_GRAPH_KEY, AGENT_SESSIONS_KEY].includes(key) &&
          !isGraphRuntimeKey(key)) continue;
      // Several own writes of one key can be in flight; their echoes arrive in
      // order. Matching only the latest made earlier echoes look foreign and
      // forced a full stored-graph decode on the next write.
      const pending = expectedWrites.get(key), token = writeToken(change.newValue);
      const matched = pending ? pending.indexOf(token) : -1;
      if (matched < 0) {
        expectedWrites.delete(key);
        if (key === AGENT_SESSIONS_KEY && persistedGraph)
          persistedGraph = { ...persistedGraph, sessionsText: JSON.stringify(change.newValue) };
        else persistedGraph = null;
        cacheGeneration++;
      }
      else if (matched === pending.length - 1) expectedWrites.delete(key);
      else pending.splice(0, matched + 1);
    }
  };
  cacheListenerStorage.onChanged?.addListener(cacheListener);
}
// Encoded payloads this context wrote itself. Its own storage.onChanged echo
// must not throw away an in-memory graph that is already identical.
const ownGraphWrites = [];
export function isOwnGraphWrite(value) {
  const data = value?.data;
  if (typeof data !== "string" || !isEncodedGraph(value)) return false;
  const index = ownGraphWrites.indexOf(data);
  if (index < 0) return false;
  ownGraphWrites.splice(0, index + 1);
  return true;
}
export function releaseDecodedGraph() {
  clearTimeout(decodedExpiry);
  decodedExpiry = null;
  decodedSnapshot = null;
  decodedArchive = null;
}
function touchDecodedGraph() {
  clearTimeout(decodedExpiry);
  decodedExpiry = setTimeout(releaseDecodedGraph, 60000);
  decodedExpiry.unref?.();
}

function parseGraph(text) {
  const graph = JSON.parse(text);
  if (!graph || typeof graph !== "object" || !graph.nodes || typeof graph.nodes !== "object") {
    throw new Error("Invalid stored Session Graph snapshot");
  }
  return graph;
}

export function isEncodedGraph(value) {
  return value?.storageFormat === GRAPH_STORAGE_FORMAT || value?.storageFormat === GRAPH_COMPRESSED_FORMAT;
}

export function decodeStoredGraph(value) {
  if (value?.storageFormat === GRAPH_STORAGE_FORMAT) return parseGraph(value.data);
  if (value?.storageFormat) throw new Error("Encoded Session Graph requires decodeGraphSnapshot");
  return value;
}

export async function decodeGraphSnapshot(value) {
  if (value?.storageFormat !== GRAPH_COMPRESSED_FORMAT) return decodeStoredGraph(value);
  if (typeof value.data !== "string") throw new Error("Invalid compressed Session Graph snapshot");
  if (decodedSnapshot?.data !== value.data) {
    const entry = { data: value.data, text: decompressGraphText(value.data) };
    decodedSnapshot = entry;
    entry.text.catch(() => { if (decodedSnapshot === entry) decodedSnapshot = null; });
  }
  touchDecodedGraph();
  // Only immutable text is shared. Every caller owns its mutable graph.
  return parseGraph(await decodedSnapshot.text);
}

// Chrome's nested value conversion and change-event copies dominate large
// snapshots. Keep one atomic key, encoding the graph once instead of traversing
// tens of thousands of nested dictionaries across each extension context.
// `text`, when given, is the graph's JSON already built by the caller; `graph`
// then only supplies the small projection fields.
export function encodeStoredGraph(graph, text) {
  if (!graph || graph.storageFormat || (text === undefined && Object.keys(graph.nodes || {}).length < 500)) return graph;
  return {
    storageFormat: GRAPH_STORAGE_FORMAT,
    data: text ?? JSON.stringify(graph),
    // Small hot projections remain readable without decoding the entire graph.
    view: graph.view || {},
    replyChecks: graph.replyChecks || {},
    tabToConversation: graph.tabToConversation || {},
    agentSessions: graph.agentSessions || {},
    graphRuntimeBase: graph._graphRuntimeBase,
    agentSessionsStorageVersion: graph.agentSessionsStorageVersion
  };
}

export async function encodeGraphSnapshot(graph, text) {
  const encoded = encodeStoredGraph(graph, text);
  if (encoded?.storageFormat !== GRAPH_STORAGE_FORMAT || encoded.data.length < 1000000 ||
      typeof CompressionStream !== "function") return structuredClone(encoded);
  const projection = structuredClone({
    view: encoded.view, replyChecks: encoded.replyChecks, tabToConversation: encoded.tabToConversation,
    agentSessions: encoded.agentSessions, agentSessionsStorageVersion: encoded.agentSessionsStorageVersion,
    graphRuntimeBase: encoded.graphRuntimeBase
  });
  const data = await compressGraphText(encoded.data);
  if (data.length >= encoded.data.length * 0.9) return { ...encoded, ...projection };
  decodedSnapshot = { data, text: Promise.resolve(encoded.data) };
  touchDecodedGraph();
  return { storageFormat: GRAPH_COMPRESSED_FORMAT, data, ...projection };
}

export const isGraphArchive = value => value?.storageFormat === GRAPH_ARCHIVE_FORMAT;
async function encodeGraphArchive(text, archiveId) {
  let data = text, compressed = false;
  if (text.length >= 1000000 && typeof CompressionStream === "function") {
    const packed = await compressGraphText(text);
    if (packed.length < text.length * 0.9) { data = packed; compressed = true; }
  }
  decodedArchive = { data, text: Promise.resolve(text) };
  return { storageFormat: GRAPH_ARCHIVE_FORMAT, archiveId, compressed, data };
}
function graphArchiveText(value) {
  if (!value.compressed) return Promise.resolve(value.data);
  if (decodedArchive?.data !== value.data) {
    const entry = { data: value.data, text: decompressGraphText(value.data) };
    decodedArchive = entry;
    entry.text.catch(() => { if (decodedArchive === entry) decodedArchive = null; });
  }
  touchDecodedGraph();
  return decodedArchive.text;
}
// Archived entries go back to their recorded positions in the full key order.
function interleave(live, archived, positions) {
  const liveEntries = Object.entries(live || {}), out = [];
  let next = 0;
  archived.forEach((entry, index) => {
    while (out.length < positions[index] && next < liveEntries.length) out.push(liveEntries[next++]);
    out.push(entry);
  });
  while (next < liveEntries.length) out.push(liveEntries[next++]);
  return Object.fromEntries(out);
}
function mergeArchivePayload(graph, payload) {
  const merged = { ...graph, nodes: interleave(graph.nodes, payload.nodes, payload.nodePositions),
    edges: interleave(graph.edges, payload.edges, payload.edgePositions) };
  delete merged._graphArchive;
  return merged;
}
// A decoded live graph names the archive it was written with. Both keys are
// committed in one set() and read in one get(), so a mismatch means a torn read.
export async function withGraphArchive(graph, value) {
  const id = graph?._graphArchive;
  if (!id) return graph;
  if (!isGraphArchive(value) || value.archiveId !== id) throw Error("Graph archive snapshot mismatch; retry read");
  return mergeArchivePayload(graph, JSON.parse(await graphArchiveText(value)));
}

// Writes are captured per node/edge at call time, so the live and archive
// halves can be assembled without restringifying the whole graph.
const indexLikeKey = /^(?:0|[1-9]\d*)$/;
const plainMap = value => Boolean(value) && typeof value === "object" && !Array.isArray(value);
function captureEntries(map) {
  const ids = Object.keys(map), keys = new Array(ids.length), texts = new Array(ids.length);
  for (let i = 0; i < ids.length; i++) {
    const text = JSON.stringify(map[ids[i]]);
    // Integer-like keys reorder in JS objects; such a graph is stored whole.
    if (text === undefined || indexLikeKey.test(ids[i]) || ids[i] === "__proto__") return null;
    keys[i] = JSON.stringify(ids[i]) + ":";
    texts[i] = text;
  }
  return { ids, keys, texts };
}
function captureCold(cold) {
  const whole = () => { const text = JSON.stringify(cold); return { splittable: false, full: () => text, live: () => text }; };
  if (!plainMap(cold.nodes) || !plainMap(cold.edges)) return whole();
  const nodes = captureEntries(cold.nodes), edges = captureEntries(cold.edges);
  if (!nodes || !edges) return whole();
  const token = crypto.randomUUID();
  const marks = ["@sg-nodes-" + token, "@sg-edges-" + token];
  const meta = JSON.stringify({ ...cold, nodes: marks[0], edges: marks[1] });
  const at = marks.map(mark => meta.indexOf(JSON.stringify(mark)));
  const order = at[0] < at[1] ? [0, 1] : [1, 0];
  const objectText = (entries, skip) => {
    let out = "{", first = true;
    for (let i = 0; i < entries.ids.length; i++) if (!skip?.has(entries.ids[i])) {
      out += (first ? "" : ",") + entries.keys[i] + entries.texts[i];
      first = false;
    }
    return out + "}";
  };
  const splice = parts => {
    const [a, b] = order, size = mark => JSON.stringify(marks[mark]).length;
    return meta.slice(0, at[a]) + parts[a] + meta.slice(at[a] + size(a), at[b]) + parts[b] + meta.slice(at[b] + size(b));
  };
  const pairs = (entries, set) => {
    let out = "[", first = true;
    const positions = [];
    for (let i = 0; i < entries.ids.length; i++) if (set.has(entries.ids[i])) {
      out += (first ? "[" : ",[") + entries.keys[i].slice(0, -1) + "," + entries.texts[i] + "]";
      first = false;
      positions.push(i);
    }
    return [out + "]", JSON.stringify(positions)];
  };
  return {
    splittable: true, nodes, edges,
    full: () => splice([objectText(nodes), objectText(edges)]),
    live: archive => splice([objectText(nodes, archive.nodes), objectText(edges, archive.edges)]),
    archive: (nodeSet, edgeSet) => {
      const [nodeText, nodePositions] = pairs(nodes, nodeSet), [edgeText, edgePositions] = pairs(edges, edgeSet);
      return `{"nodes":${nodeText},"edges":${edgeText},"nodePositions":${nodePositions},"edgePositions":${edgePositions}}`;
    },
    projection: base => {
      const parsed = JSON.parse(meta);
      return { view: parsed.view, replyChecks: parsed.replyChecks, tabToConversation: parsed.tabToConversation,
        agentSessions: parsed.agentSessions, agentSessionsStorageVersion: parsed.agentSessionsStorageVersion,
        _graphRuntimeBase: base, nodes: {} };
    },
  };
}
const archiveState = (id, text, payload) => ({ id, text, payload,
  nodes: new Set(payload.nodes.map(([key]) => key)), edges: new Set(payload.edges.map(([key]) => key)) });
// Moves closed parts into the archive only when the archive is rewritten anyway
// or enough closed content piled up in the live half.
function planArchive(capture, archive, archiveChanged, view) {
  let hidden = 0;
  for (const [entries, set, shown] of [[capture.nodes, archive.nodes, view.nodes], [capture.edges, archive.edges, view.edges]])
    for (let i = 0; i < entries.ids.length; i++)
      if (!set.has(entries.ids[i]) && !Object.hasOwn(shown || {}, entries.ids[i])) hidden += entries.texts[i].length;
  if (!archiveChanged && hidden < (archive.id ? LIVE_HIDDEN_LIMIT : ARCHIVE_MIN_TEXT)) return archive;
  const nodes = new Set(capture.nodes.ids.filter(id => !Object.hasOwn(view.nodes || {}, id)));
  const edges = new Set(capture.edges.ids.filter(id => !Object.hasOwn(view.edges || {}, id)));
  const text = capture.archive(nodes, edges);
  return text.length < ARCHIVE_MIN_TEXT ? NO_ARCHIVE : { id: crypto.randomUUID(), text, nodes, edges };
}
// Both sides are JSON.stringify output: a length difference is a content difference.
const sameStoredJson = (left, right) => left === right ||
  (typeof left === "string" && typeof right === "string" && left.length === right.length && sameJsonContent(left, right));

export async function readLocal(keys) {
  const wantsGraph = keys == null || keys === GRAPH_STORAGE_KEY ||
    (Array.isArray(keys) ? keys.includes(GRAPH_STORAGE_KEY) : Object.hasOwn(keys, GRAPH_STORAGE_KEY));
  let requested = wantsGraph && keys != null
    ? [...new Set([...(typeof keys === "string" ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys)),
      AGENT_SESSIONS_KEY, GRAPH_ARCHIVE_KEY])] : keys;
  const includes = key => keys == null || keys === key ||
    (Array.isArray(keys) ? keys.includes(key) : typeof keys === "object" && Object.hasOwn(keys, key));
  if (includes(FOCUSFLOW_KEY) && requested != null) {
    requested = [...new Set([...(typeof requested === "string" ? [requested] :
      Array.isArray(requested) ? requested : Object.keys(requested)), FOCUSFLOW_RUNTIME_KEY])];
  }
  const values = wantsGraph ? await readGraphStorage(requested) : await chrome.storage.local.get(requested);
  if (values[FOCUSFLOW_KEY]) values[FOCUSFLOW_KEY] =
    mergeFocusFlowConfig(values[FOCUSFLOW_KEY], values[FOCUSFLOW_RUNTIME_KEY]);
  if (!includes(FOCUSFLOW_RUNTIME_KEY)) delete values[FOCUSFLOW_RUNTIME_KEY];
  if (Object.hasOwn(values, GRAPH_STORAGE_KEY)) {
    values[GRAPH_STORAGE_KEY] = mergeAgentSessions(mergeGraphRuntime(await withGraphArchive(
      await decodeGraphSnapshot(values[GRAPH_STORAGE_KEY]), values[GRAPH_ARCHIVE_KEY]), values), values[AGENT_SESSIONS_KEY]);
    if (keys != null && keys !== AGENT_SESSIONS_KEY &&
        !(Array.isArray(keys) ? keys.includes(AGENT_SESSIONS_KEY) : typeof keys === "object" &&
          Object.hasOwn(keys, AGENT_SESSIONS_KEY))) delete values[AGENT_SESSIONS_KEY];
  }
  if (keys != null) for (const key of Object.keys(values))
    if (isGraphRuntimeKey(key) && !includes(key)) delete values[key];
  // The archive is part of the graph; it is never handed out on its own.
  if (wantsGraph) delete values[GRAPH_ARCHIVE_KEY];
  return values;
}

export function mergeAgentSessions(graph, sessions) {
  if (!graph) return graph;
  if (graph.agentSessionsStorageVersion === 1) {
    if (sessions !== undefined && (graph.agentSessions !== undefined || Object.keys(sessions).length))
      graph.agentSessions = mergeLiveAgentSessions(graph.agentSessions, sessions);
    delete graph.agentSessionsStorageVersion;
  }
  return graph;
}

export function mergeLiveAgentSessions(previous, live) {
  return { ...Object.fromEntries(Object.entries(previous || {}).filter(([, s]) => s.open === false)),
    ...live };
}
const liveAgentSessions = sessions =>
  Object.fromEntries(Object.entries(sessions || {}).filter(([, s]) => s.open !== false));

export function agentSessionsSignature(sessions) {
  return JSON.stringify(sessions, (key, value) =>
    key === "observedAt" || key === "closureObservedOpenAt" ? undefined : value);
}

export function writeLocal(values) {
  if (!Object.hasOwn(values, GRAPH_STORAGE_KEY)) return chrome.storage.local.set(
    Object.hasOwn(values, AGENT_SESSIONS_KEY)
      ? { ...values, [AGENT_SESSIONS_KEY]: liveAgentSessions(values[AGENT_SESSIONS_KEY]) } : values);
  return queueGraphWrite(prepareGraphWrite(values));
}
function queueGraphWrite(commit) {
  const operation = graphWriteTail.then(commit);
  graphWriteTail = operation.catch(() => {});
  return operation;
}
// Everything cold except nodes/edges (key order kept). A runtime-only write
// proves with it that sessions, priority questions, view etc. are untouched.
const graphShape = graph => `${Object.keys(graph.nodes || {}).length}/${Object.keys(graph.edges || {}).length}`;
const coldMetaText = ({ nodes, edges, ...rest }, graph) => JSON.stringify({ rest, shape: graphShape(graph) });
function graphWriteInput(values) {
  const { [GRAPH_STORAGE_KEY]: graph, ...other } = values;
  if (graph.viewStats) throw new Error("Cannot persist a partial Session Graph view");
  const extras = structuredClone({ ...other, [AGENT_SESSIONS_KEY]: liveAgentSessions(graph.agentSessions) });
  const snapshot = { ...graph, agentSessionsStorageVersion: 1 };
  if (graph.agentSessions === undefined) delete snapshot.agentSessions;
  else snapshot.agentSessions = Object.fromEntries(Object.entries(graph.agentSessions)
    .filter(([, session]) => session.open === false));
  return { other, extras, snapshot };
}
// Runtime-only commit for writes that change nothing but runtime roots
// (semantic status/metrics, reorganization state, reply checks...). The caller
// guarantees nodes and edges equal this context's last committed write; every
// other cold field is checked. Skips stringifying ~25k nodes/edges just to learn
// that nothing structural changed. Any doubt runs the full write in its place,
// inside the same queue slot, so stored results are identical either way.
export function writeGraphRuntime(values) {
  if (!Object.hasOwn(values, GRAPH_STORAGE_KEY)) return writeLocal(values);
  const { other, extras, snapshot } = graphWriteInput(values);
  const split = splitGraphRuntime(snapshot, { nodes: false });
  delete split.cold._graphArchive;
  const metaText = coldMetaText(split.cold, snapshot);
  const rootTexts = Object.fromEntries(Object.entries(split.parts).map(([key, value]) => [key, JSON.stringify(value)]));
  return queueGraphWrite(async () => {
    watchGraphWrites();
    if (cacheStorage !== chrome.storage.local) { cacheStorage = chrome.storage.local; persistedGraph = null; }
    if (!persistedGraph?.metaText || persistedGraph.metaText !== metaText) return prepareGraphWrite(values)();
    // Another page may have rewritten the graph (new base) without this context
    // having heard yet. Its index then differs from ours: drop the cache, and the
    // full write re-reads storage and decides from what is really there.
    const storedIndex = (await chrome.storage.local.get(GRAPH_RUNTIME_KEY))[GRAPH_RUNTIME_KEY];
    const known = persistedGraph;
    if (!known || storedIndex?.base !== known.base ||
        JSON.stringify({ ...storedIndex, base: undefined }) !== known.indexText) {
      persistedGraph = null;
      return prepareGraphWrite(values)();
    }
    const nodeDescriptors = JSON.parse(known.indexText).descriptors.filter(item => String(item.path[0]).startsWith("$node"));
    const partTexts = { ...rootTexts };
    for (const key of nodeDescriptors.flatMap(item => item.parts)) {
      if (typeof known.partTexts[key] !== "string") return prepareGraphWrite(values)();
      partTexts[key] = known.partTexts[key];
    }
    const index = { ...split.index, descriptors: [...split.index.descriptors, ...nodeDescriptors] };
    const indexText = JSON.stringify(index);
    const generation = cacheGeneration;
    const writes = { ...extras };
    const sessionsText = JSON.stringify(extras[AGENT_SESSIONS_KEY]);
    if (sameStoredJson(known.sessionsText, sessionsText)) delete writes[AGENT_SESSIONS_KEY];
    for (const [key, text] of Object.entries(rootTexts))
      if (!sameStoredJson(known.partTexts[key], text)) writes[key] = JSON.parse(text);
    const removed = Object.keys(known.partTexts).filter(key => !Object.hasOwn(partTexts, key));
    for (const key of removed) writes[key] = null;
    if (known.indexText !== indexText) writes[GRAPH_RUNTIME_KEY] = { ...JSON.parse(indexText), base: known.base };
    for (const [key, value] of Object.entries(writes)) expectWrite(key, value);
    if (expectedWrites.size > 2048) expectedWrites.clear();
    try {
      if (Object.keys(writes).length) await chrome.storage.local.set(writes);
    } catch (error) {
      expectedWrites.clear();
      persistedGraph = null;
      throw error;
    }
    persistedGraph = generation === cacheGeneration ? { ...known, indexText, partTexts, sessionsText } : null;
    for (const key of removed) expectWrite(key, undefined);
    if (removed.length && chrome.storage.local.remove)
      await chrome.storage.local.remove(removed).catch(() => {});
    return { structural: false, runtimeOnly: Object.keys(other).length === 0, writtenKeys: Object.keys(writes) };
  });
}
function prepareGraphWrite(values) {
  const { other, extras, snapshot } = graphWriteInput(values);
  const split = splitGraphRuntime(snapshot);
  delete split.cold._graphArchive;
  const metaText = coldMetaText(split.cold, snapshot);
  // Capture at call time, before the queue yields. Only structural changes pay
  // for projection/compression; all commits remain immediate and atomic.
  const capture = captureCold(split.cold);
  const partTexts = Object.fromEntries(Object.entries(split.parts).map(([key, value]) => [key, JSON.stringify(value)]));
  const indexText = JSON.stringify(split.index);
  const refsSignature = activeRefsSignature(Object.assign({}, ...Object.values(split.parts)
    .filter(part => part.path[0] === "$nodeMessageRefs").map(part => part.data)));
  return async () => {
    watchGraphWrites();
    if (cacheStorage !== chrome.storage.local) { cacheStorage = chrome.storage.local; persistedGraph = null; }
    const generation = cacheGeneration;
    for (let attempt = 0; !persistedGraph; attempt++) {
      if (attempt === 8) throw Error("Graph changed repeatedly while preparing write; retry");
      const readGeneration = cacheGeneration;
      const stored = await readGraphStorage([GRAPH_STORAGE_KEY, GRAPH_ARCHIVE_KEY, ACTIVE_GRAPH_KEY, AGENT_SESSIONS_KEY]);
      const raw = await decodeGraphSnapshot(stored[GRAPH_STORAGE_KEY]);
      let archive = NO_ARCHIVE;
      if (raw?._graphArchive) {
        const value = stored[GRAPH_ARCHIVE_KEY];
        archive = isGraphArchive(value) && value.archiveId === raw._graphArchive ? value : null;
        if (archive) {
          const text = await graphArchiveText(value);
          archive = archiveState(value.archiveId, text, JSON.parse(text));
        }
      }
      if (readGeneration !== cacheGeneration) continue;
      if (archive && raw?._graphRuntimeBase && raw._graphRuntimeBase === stored[GRAPH_RUNTIME_KEY]?.base &&
          stored[ACTIVE_GRAPH_KEY]) {
        const base = raw._graphRuntimeBase;
        delete raw._graphRuntimeBase;
        delete raw._graphArchive;
        persistedGraph = { liveText: JSON.stringify(raw), base, archive,
          sessionsText: JSON.stringify(stored[AGENT_SESSIONS_KEY]),
          indexText: JSON.stringify({ ...stored[GRAPH_RUNTIME_KEY], base: undefined }),
          partTexts: Object.fromEntries(Object.entries(stored).filter(([key, value]) =>
            isGraphRuntimeKey(key) && key !== GRAPH_RUNTIME_KEY && value != null)
            .map(([key, value]) => [key, JSON.stringify(value)])) };
      }
      break;
    }
    // The live half is compared against what is stored; the archive only by its
    // own exact text, so edits outside closed parts never touch it.
    let archive = capture.splittable && persistedGraph?.archive || NO_ARCHIVE;
    let liveText = capture.live(archive);
    const archiveChanged = Boolean(archive.id) && capture.archive(archive.nodes, archive.edges) !== archive.text;
    const changed = !persistedGraph || archiveChanged || Boolean(persistedGraph.archive.id) !== Boolean(archive.id) ||
      !sameStoredJson(persistedGraph.liveText, liveText);
    const base = changed ? crypto.randomUUID() : persistedGraph.base;
    const writes = { ...extras };
    const sessionsText = JSON.stringify(extras[AGENT_SESSIONS_KEY]);
    if (sameStoredJson(persistedGraph?.sessionsText, sessionsText)) delete writes[AGENT_SESSIONS_KEY];
    for (const [key, text] of Object.entries(partTexts)) {
      if (!sameStoredJson(persistedGraph?.partTexts[key], text)) writes[key] = JSON.parse(text);
    }
    const removed = Object.keys(persistedGraph?.partTexts || {}).filter(key => !Object.hasOwn(partTexts, key));
    for (const key of removed) writes[key] = null;
    if (changed || persistedGraph.indexText !== indexText)
      writes[GRAPH_RUNTIME_KEY] = { ...JSON.parse(indexText), base };
    // Refs live in shards but can still pull an Inbox chain into the active view.
    if (changed || persistedGraph?.refsSignature !== refsSignature) {
      // An unchanged archive's text equals its stored text, so its parsed entries
      // are reused and only the live half is parsed. Nothing below mutates nodes.
      const cold = { ...(archive.id && !archiveChanged
        ? mergeArchivePayload(JSON.parse(liveText), archive.payload ??= JSON.parse(archive.text))
        : JSON.parse(capture.full())), _graphRuntimeBase: base };
      const view = activeGraph(withMessageRefs(cold, partTexts));
      writes[ACTIVE_GRAPH_KEY] = await encodeGraphSnapshot({ ...view,
        nodes: Object.fromEntries(Object.keys(view.nodes).map(id => [id, cold.nodes[id]])) });
      if (changed) {
        const previous = persistedGraph?.archive || NO_ARCHIVE;
        const next = capture.splittable ? planArchive(capture, archive, archiveChanged, view) : NO_ARCHIVE;
        if (next !== archive) { archive = next; liveText = capture.live(archive); }
        if (archive.id !== previous.id) {
          writes[GRAPH_ARCHIVE_KEY] = archive.id ? await encodeGraphArchive(archive.text, archive.id) : null;
          if (!archive.id && previous.id) removed.push(GRAPH_ARCHIVE_KEY);
        }
        writes[GRAPH_STORAGE_KEY] = archive.id
          ? await encodeGraphSnapshot(capture.projection(base), liveText.slice(0, -1) +
            `,"_graphArchive":${JSON.stringify(archive.id)},"_graphRuntimeBase":${JSON.stringify(base)}}`)
          : await encodeGraphSnapshot(cold);
      }
    }
    if (changed) {
      const encoded = writes[GRAPH_STORAGE_KEY];
      if (typeof encoded?.data === "string") {
        ownGraphWrites.push(encoded.data);
        if (ownGraphWrites.length > 2) ownGraphWrites.shift();
      }
    }
    // The base, index, shards, sessions and user-operation extras commit together.
    // A killed worker cannot acknowledge a half-written snapshot.
    for (const [key, value] of Object.entries(writes)) expectWrite(key, value);
    if (expectedWrites.size > 2048) expectedWrites.clear();
    try {
      if (Object.keys(writes).length) await chrome.storage.local.set(writes);
    } catch (error) {
      expectedWrites.clear();
      persistedGraph = null;
      throw error;
    }
    persistedGraph = generation === cacheGeneration
      ? { liveText, archive, base, indexText, partTexts, sessionsText, refsSignature, metaText } : null;
    for (const key of removed) expectWrite(key, undefined);
    if (removed.length && chrome.storage.local.remove)
      await chrome.storage.local.remove(removed).catch(() => {});
    return { structural: changed, runtimeOnly: !changed && Object.keys(other).length === 0,
      writtenKeys: Object.keys(writes) };
  };
}
