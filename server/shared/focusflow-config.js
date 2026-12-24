import { sameJsonContent } from "./json-content.js";
export const FOCUSFLOW_KEY = "ctg:focusflow:v1";
export const FOCUSFLOW_RUNTIME_KEY = "ctg:focusflow-runtime:v1";
export const RUNTIME_LIMIT = 128 * 1024;
export const CONFIG_CACHE_LIMIT = 16 * 1024 * 1024;
const hotFields = ["lastSync", "error", "rewardError", "syncDiagnostics"];
// The /state fingerprints change with every execution/focus tick while the task
// list stays the same; kept in the cold key they rewrote ~3.7 MB every few seconds.
// console_resume (per-task execution checkpoints) ticks the same way.
const stateFields = ["fingerprint", "tasks_fingerprint",
  "execution", "focus", "waiting_ai", "main_task_gate", "main_task_stall", "console_resume"];
const text = value => JSON.stringify(value);
const bytes = value => new TextEncoder().encode(value).byteLength;

export function slimFocusFlowConfig(cfg) {
  if (!Array.isArray(cfg?.state?.tasks)) return cfg;
  return { ...cfg, state: { ...cfg.state, tasks: cfg.state.tasks.map(task => {
    if (!task?.hidden || task.merged_into || task.merge_migration ||
        (!task.nodes && !task.planning_evidence)) return task;
    const { nodes, planning_evidence, ...rest } = task;
    return { ...rest, context_omitted: true };
  }) } };
}

export function mergeFocusFlowConfig(cold, runtime) {
  if (!cold?._runtimeOwner || runtime?.owner !== cold._runtimeOwner) return cold;
  return { ...cold, ...runtime.fields, state: { ...cold.state, ...runtime.state } };
}

function splitConfig(cfg, owner) {
  const cold = { ...slimFocusFlowConfig(cfg), _runtimeOwner: owner };
  cold.state = { ...cold.state };
  for (const key of ["error", "rewardError"]) {
    if (typeof cold[key] === "string" && cold[key].length > 4000)
      cold[key] = cold[key].slice(0, 4000) + " [truncated]";
  }
  const runtime = { owner, fields: {}, state: {} };
  // Oversize business values stay in the original key; never truncate task state.
  for (const [source, target, keys] of [
    [cold, runtime.fields, hotFields], [cold.state, runtime.state, stateFields],
  ]) {
    for (const key of keys) {
      if (!Object.hasOwn(source, key)) continue;
      target[key] = source[key];
      if (bytes(text(runtime)) <= RUNTIME_LIMIT) delete source[key];
      else delete target[key];
    }
  }
  return { cold, runtime };
}

const identity = cfg => text([cfg?.instanceId, cfg?.token, cfg?.focusflowSyncDisabled]);

// Only changed runtime fields are applied. A newer external value wins a
// collision; timestamps from a slow HTTP response cannot roll it backwards.
function rebaseRuntime(base, wanted, current) {
  if (text(base) === text(wanted)) return current;
  if (text(base) === text(current)) return wanted;
  if (base && wanted && current && !Array.isArray(wanted) &&
      typeof base === "object" && typeof wanted === "object" && typeof current === "object") {
    return Object.fromEntries([...new Set([...Object.keys(current), ...Object.keys(wanted), ...Object.keys(base)])]
      .map(key => [key, rebaseRuntime(base[key], wanted[key], current[key])])
      .filter(([, value]) => value !== undefined));
  }
  return current;
}

export function createFocusFlowConfigStore(storage = chrome.storage, makeDefault = () => ({
  instanceId: crypto.randomUUID(), statuses: {}, pending: [], state: { tasks: [] },
  focusflowSyncDisabled: false,
})) {
  let cached = null, initializing = null, generation = 0, tail = Promise.resolve();
  const baselines = new WeakMap();
  function retain(snapshot) {
    cached = snapshot.coldText.length * 2 + (text(snapshot.runtime) || "").length * 2 <= CONFIG_CACHE_LIMIT
      ? snapshot : null;
    return snapshot;
  }
  const snapshot = (cold, runtime) => ({ cold, runtime, coldText: text(cold) });
  const onChanged = (changes, area) => {
    if (area !== "local" || (!changes[FOCUSFLOW_KEY] && !changes[FOCUSFLOW_RUNTIME_KEY])) return;
    generation++;
    if (!cached) return;
    const cold = changes[FOCUSFLOW_KEY] ? changes[FOCUSFLOW_KEY].newValue : cached.cold;
    const runtime = changes[FOCUSFLOW_RUNTIME_KEY]
      ? changes[FOCUSFLOW_RUNTIME_KEY].newValue : cached.runtime;
    if (!cold) { cached = null; return; }
    // Hot events must not serialize the multi-megabyte task list.
    retain({ cold, runtime, coldText: changes[FOCUSFLOW_KEY] ? text(cold) : cached.coldText });
  };
  storage.onChanged.addListener(onChanged);
  async function acquire() {
    if (cached) return cached;
    if (!initializing) {
      initializing = (async () => {
        for (;;) {
          const revision = generation;
          const values = await storage.local.get([FOCUSFLOW_KEY, FOCUSFLOW_RUNTIME_KEY]);
          if (generation !== revision) continue;
          return retain(snapshot(values[FOCUSFLOW_KEY] || makeDefault(), values[FOCUSFLOW_RUNTIME_KEY]));
        }
      })().finally(() => { initializing = null; });
    }
    return initializing;
  }
  async function peek() {
    return withCurrent(current => mergeFocusFlowConfig(current.cold, current.runtime));
  }
  async function read() {
    return withCurrent(current => {
      const cfg = structuredClone(mergeFocusFlowConfig(current.cold, current.runtime));
      baselines.set(cfg, { coldText: current.coldText, runtime: structuredClone(current.runtime),
        identity: identity(current.cold) });
      return cfg;
    });
  }
  function save(cfg, extras = {}) {
    const operation = tail.then(() => withCurrent(async current => {
      const base = baselines.get(cfg);
      if (!base) throw new Error("FocusFlow save requires a tracked config read");
      if (base.identity !== identity(current.cold)) throw new Error("FocusFlow config changed; retry");
      if (!sameJsonContent(base.coldText, current.coldText)) throw new Error("FocusFlow tasks changed during sync; retry");
      const baseCold = current.cold;
      const paired = identity(cfg) === identity(baseCold);
      const owner = paired && baseCold._runtimeOwner || crypto.randomUUID();
      let { cold, runtime } = splitConfig(cfg, owner);
      let coldText = text(cold);
      const desiredRuntime = structuredClone(runtime);
      if (paired && current.runtime?.owner === owner) {
        runtime = rebaseRuntime(base.runtime, runtime, current.runtime);
      }
      if (bytes(text(runtime)) > RUNTIME_LIMIT) {
        ({ cold, runtime } = splitConfig(mergeFocusFlowConfig(cold, runtime), owner));
        coldText = text(cold);
      }
      const values = { ...extras };
      const coldChanged = !sameJsonContent(coldText, current.coldText);
      if (coldChanged) values[FOCUSFLOW_KEY] = cold;
      if (text(runtime) !== text(current.runtime)) values[FOCUSFLOW_RUNTIME_KEY] = runtime;
      const revision = generation;
      if (Object.keys(values).length) await storage.local.set(values);
      // Real onChanged may have already delivered a newer external snapshot.
      if (generation === revision) retain({ cold: !coldChanged ? current.cold :
        JSON.parse(coldText), runtime: structuredClone(runtime), coldText });
      baselines.set(cfg, { coldText, runtime: desiredRuntime, identity: identity(cold) });
      cfg._runtimeOwner = owner;
    }));
    tail = operation.catch(() => {});
    return operation;
  }
  return { read, peek, save, dispose() {
    storage.onChanged.removeListener?.(onChanged);
    cached = null;
  } };

  async function withCurrent(operation) {
    for (;;) {
      const revision = generation, value = await acquire();
      if (revision === generation) return operation(value);
    }
  }
}
