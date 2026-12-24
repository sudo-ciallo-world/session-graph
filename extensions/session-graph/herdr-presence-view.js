// Only visible extension surfaces supply fast ticks. Alarms cover hidden views.
export function installPresenceView({ visible = () => !document.hidden } = {}) {
  let timer, stopped = false, busy = false;
  async function refresh() {
    clearTimeout(timer);
    if (stopped || !visible()) return;
    if (!busy) {
      busy = true;
      try { await chrome.runtime.sendMessage({ type: "SG_AGENT_PRESENCE", payload: { automatic: true } }); }
      catch {} finally { busy = false; }
    }
    if (!stopped && visible()) timer = setTimeout(refresh, 3000);
  }
  document.addEventListener("visibilitychange", refresh);
  window.addEventListener("pagehide", () => { stopped = true; clearTimeout(timer); });
  void refresh();
  return { refresh };
}
