import { semanticAdapter } from "./semantic-adapter.js";

const analyses = new Map();
function adoptOwner(owner) {
  for (const entry of analyses.values()) {
    if (owner && entry.owner && entry.owner !== owner) {
      entry.controller.abort(Object.assign(new Error("后台已重启，本次请求已中断"),
        { code: "MODEL_INTERRUPTED" }));
    }
  }
}
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === "SG_OFFSCREEN_OWNER") {
    adoptOwner(message.owner);
    sendResponse({ ok: true });
    return false;
  }
  if (message?.type === "SG_OFFSCREEN_CANCEL") {
    analyses.get(message.requestId)?.controller.abort(
      Object.assign(new Error("后台请求已取消"), { code: "MODEL_CHANNEL_TIMEOUT" }));
    sendResponse({ ok: true });
    return false;
  }
  if (message?.type !== "SG_OFFSCREEN_ANALYZE") {
    return false;
  }

  const payload = message.payload || {};
  // A new worker cannot consume callbacks belonging to its predecessor.
  adoptOwner(payload.owner);
  const requestId = payload.requestId || crypto.randomUUID();
  const controller = new AbortController();
  analyses.set(requestId, { controller, owner: payload.owner });
  const analyzer =
    payload.mode === "priority"
      ? semanticAdapter.analyzePriority
      : payload.mode === "reorganization"
        ? semanticAdapter.analyzeReorganization
        : semanticAdapter.analyzeIncrement;
  analyzer
    .call(semanticAdapter, payload.input, payload.settings, { signal: controller.signal })
    .then((result) => sendResponse({ ok: true, ...result }))
    .catch((error) =>
      sendResponse({
        ok: false,
        error: error.message || String(error),
        code: error.code || error.name || "MODEL_ERROR",
        model: error.model || "",
        timing: error.timing,
        retryable: error.retryable,
        status: error.status,
        restUntil: error.restUntil || 0,
      })
    )
    .finally(() => analyses.delete(requestId));
  return true;
});
