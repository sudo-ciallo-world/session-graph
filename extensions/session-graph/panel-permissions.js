const button = document.querySelector("#enable-video-collapse");
const origins = ["http://*/*", "https://*/*"];
async function refresh() {
  const enabled = await chrome.permissions.contains({ origins });
  button.textContent = enabled ? "全屏自动收起已启用" : "启用视频全屏自动收起";
  button.disabled = enabled;
}
button?.addEventListener("click", async () => {
  try {
    // This is the only new permission prompt, and is directly user initiated.
    await chrome.permissions.request({ origins });
    await refresh();
  } catch { button.textContent = "授权未完成，点击重试"; }
});
if (button) refresh().catch(() => {});
