import { isEncodedGraph, isGraphArchive, GRAPH_STORAGE_KEY, AGENT_SESSIONS_KEY } from "./graph-storage.js";
import { isGraphRuntimeKey } from "./graph-runtime.js";

export const VIEW_STORAGE_KEYS = [
  GRAPH_STORAGE_KEY, AGENT_SESSIONS_KEY, "ctg:inbox:v1", "ctg:priority-settings:v1",
];

// Storage change events already contain the committed snapshot. Re-reading it
// in every Graph/sidepanel adds another browser IPC copy of the entire graph.
// Cache encoded values only: each reader still gets its own mutable graph.
export function createViewSnapshotReader(get, keys = VIEW_STORAGE_KEYS) {
  const values = {};
  const revisions = new Map();
  let ready = false, loading = null;
  function acceptChanges(changes, area) {
    if (area !== "local") return;
    for (const key of Object.keys(changes).filter(key => keys.includes(key) || isGraphRuntimeKey(key))) {
      if (!Object.hasOwn(changes, key)) continue;
      revisions.set(key, (revisions.get(key) || 0) + 1);
      if (changes[key].newValue === undefined) delete values[key];
      else values[key] = changes[key].newValue;
    }
  }
  async function read() {
    if (!ready) {
      if (!loading) {
        const started = new Map(revisions);
        loading = Promise.resolve().then(() => get(keys)).then(stored => {
          for (const key of new Set([...keys, ...Object.keys(stored).filter(isGraphRuntimeKey)])) {
            // An event arriving during get() is newer than that read.
            if ((revisions.get(key) || 0) !== (started.get(key) || 0)) continue;
            if (Object.hasOwn(stored, key)) values[key] = stored[key];
          }
          ready = true;
        }).finally(() => { loading = null; });
      }
      await loading;
    }
    return Object.fromEntries(Object.entries(values).map(([key, value]) => [
      key, isEncodedGraph(value) || isGraphArchive(value)
        ? value : structuredClone(value),
    ]));
  }
  return { read, acceptChanges };
}
