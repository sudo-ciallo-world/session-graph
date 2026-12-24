// A native panel announces its actual document lifetime. The worker verifies
// SIDE_PANEL context; opening sidepanel.html in a tab must not hide the embed.
if (window.top === window) {
  let port;
  let stopped = false;
  function connect() {
    if (stopped) return;
    try {
      port = chrome.runtime.connect({ name: "sg-native-panel" });
      chrome.windows.getCurrent().then(win => port.postMessage({ windowId: win.id })).catch(() => {});
      port.onDisconnect.addListener(() => {
        if (!stopped) setTimeout(connect, 500);
      });
    } catch {}
  }
  window.addEventListener("pagehide", () => { stopped = true; port?.disconnect(); });
  connect();
}
