window.addEventListener("message", (event) => {
  if (event.source !== window) return;
  if (event.data?.type === "focusflow-check-close-request") {
    chrome.runtime.sendMessage({ type: "focusflow-check-close-request" }).catch(() => {});
    return;
  }
  if (event.data?.type !== "focusflow-activate-existing-tab") return;
  chrome.runtime.sendMessage({
    type: "focusflow-activate-existing-tab",
    reason: String(event.data.reason || "reminder").slice(0, 80),
  }).catch(() => {});
});
