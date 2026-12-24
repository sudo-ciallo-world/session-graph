const FF = "ctg:focusflow:v1";
const CLOUD = "ctg:cloud-sync:v1";
const TQ = "ctg:taskquay:v1";
let pending;

export async function bootstrapLocalConnections() {
  if (pending) return pending;
  pending = (async () => {
    const stored = await chrome.storage.local.get([FF, CLOUD, TQ]);
    const ff = stored[FF];
    const needCloud = !stored[CLOUD];
    const needTaskquay = !stored[TQ]?.token && !stored[TQ]?.needsPairing;
    if ((!needCloud && !needTaskquay) || !ff?.token || ff.focusflowSyncDisabled) return false;
    if (!await chrome.permissions.contains({ origins: ["http://127.0.0.1/*"] })) return false;
    const response = await fetch("http://127.0.0.1:8767/api/session-graph/local-connections", {
      method: "POST", headers: { "Content-Type": "application/json", "X-Session-Graph-Token": ff.token },
      body: "{}", signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return false;
    const config = await response.json();
    // Re-read after the network request so a manual disable always wins.
    const latest = await chrome.storage.local.get([CLOUD, TQ]);
    const writes = {};
    if (!latest[CLOUD] && config.cloud?.token && config.cloud?.endpoint) {
      writes[CLOUD] = { ...config.cloud, enabled: true, deviceId: crypto.randomUUID(), lastSyncedAt: 0, lastError: "" };
    }
    if (!latest[TQ]?.token && !latest[TQ]?.needsPairing && config.taskquay?.token) {
      writes[TQ] = { jobs: [], workspaces: {}, ...latest[TQ], ...config.taskquay, needsPairing: false };
    }
    if (Object.keys(writes).length) await chrome.storage.local.set(writes);
    return Boolean(Object.keys(writes).length);
  })().catch(() => false).finally(() => { pending = null; });
  return pending;
}
