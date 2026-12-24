const status = document.querySelector("#status");
(async () => {
  if (!(await chrome.permissions.contains({ origins: ["http://127.0.0.1/*"] }))) {
    throw new Error("尚未授予本机访问权限；未改变权限或绑定状态。");
  }
  const response = await fetch("http://127.0.0.1:17676/bind", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
    cache: "no-store", signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error(`一次性配对助手返回 ${response.status}`);
  const value = await response.json();
  if (value.endpoint !== "http://127.0.0.1:7676" || typeof value.token !== "string" || !value.token) {
    throw new Error("配对助手返回无效，未保存。");
  }
  const key = "ctg:taskquay:v1";
  const old = (await chrome.storage.local.get(key))[key] || {};
  await chrome.storage.local.set({ [key]: {
    ...old, endpoint: value.endpoint, token: value.token, needsPairing: false,
  } });
  const state = await chrome.runtime.sendMessage({ type: "SG_TQ_STATE" });
  if (!state?.ok || !state.connected || state.transport !== "online") {
    throw new Error(state?.error || "已保存配对凭据，但本机在线状态尚未确认。");
  }
  document.documentElement.dataset.sgPaired = "true";
  status.textContent = `绑定成功：Taskquay 在线 · ${state.jobs?.length || 0} 条任务记录。未派发任何任务。`;
})().catch(error => {
  status.textContent = `绑定未完成：${error.message}`;
  document.documentElement.dataset.sgPaired = "false";
});
