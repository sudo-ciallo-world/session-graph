const sites = ["chatgpt.com", "claude.ai"];
// 2026-11-27: only a missing site permission is a real capture failure. A quiet tab is
// either asleep or waiting on an unread reply (which already sits in 要我处理), so the
// old "no capture for 6h" warning was removed.
const origin = site => `https://${site}/*`;

export function monitorWebCapture({ chrome, report }) {
  const { permissions, action } = chrome;
  let missing = [], lastSent, serial = Promise.resolve();
  function update(checkPermissions = false) {
    const task = serial.then(async () => {
      if (checkPermissions || lastSent === undefined) {
        const granted = await Promise.all(sites.map(site => permissions.contains({ origins: [origin(site)] })));
        missing = sites.filter((_, i) => !granted[i]);
      }
      const warning = missing.length ? `网页抓取已停：${missing.join("、")}` : "";
      const state = JSON.stringify({ missing });
      if (state === lastSent) return;
      await Promise.all([action.setBadgeText({ text: warning ? "!" : "" }),
        action.setBadgeBackgroundColor({ color: "#b42318" }),
        action.setTitle({ title: warning || "打开 ChatGPT Session Graph" })]);
      await report({ missing, stale: [] });
      lastSent = state;
    });
    serial = task.catch(() => {});
    return task;
  }
  async function captured() {}
  return { update, captured };
}
