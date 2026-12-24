(() => {
  if (globalThis.__sgFullscreen || window.top !== window) return;
  globalThis.__sgFullscreen = true;
  // Only one boolean is sent; no DOM text, URLs, titles or video data.
  const report = () => {
    try {
      chrome.runtime.sendMessage({
        type: "SG_PANEL_FULLSCREEN", active: !!document.fullscreenElement,
      }).catch(() => {});
    } catch {}
  };
  document.addEventListener("fullscreenchange", report);
  window.addEventListener("pageshow", report);
  report();
})();
