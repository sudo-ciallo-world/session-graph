export const CAPTURE_SITES = [
  { host: "chatgpt.com", name: "ChatGPT" },
  { host: "claude.ai", name: "Claude" },
  // 2026-12-31: Gemini 是后加的。没开过就不算故障，开过又丢了权限才报。
  { host: "gemini.google.com", name: "Gemini", optional: true },
];
export const CAPTURE_SEEN_KEY = "webCapture:granted";
// 2026-11-27: only a missing site permission is a real capture failure. A quiet tab is
// either asleep or waiting on an unread reply (which already sits in 要我处理), so the
// old "no capture for 6h" warning was removed.
export const captureOrigin = host => `https://${host}/*`;

export async function sitesWithoutAccess(permissions) {
  const granted = await Promise.all(CAPTURE_SITES.map(site => permissions.contains({ origins: [captureOrigin(site.host)] })));
  return CAPTURE_SITES.filter((_, i) => !granted[i]);
}

export function monitorWebCapture({ chrome, report }) {
  const { permissions, action, storage } = chrome;
  let missing = [], lastSent, serial = Promise.resolve();
  async function lost() {
    const without = await sitesWithoutAccess(permissions);
    const seen = new Set((await storage.local.get(CAPTURE_SEEN_KEY))[CAPTURE_SEEN_KEY] || []);
    const fresh = CAPTURE_SITES.filter(site => site.optional && !seen.has(site.host) && !without.includes(site));
    if (fresh.length) await storage.local.set({ [CAPTURE_SEEN_KEY]: [...seen, ...fresh.map(site => site.host)] });
    return without.filter(site => !site.optional || seen.has(site.host)).map(site => site.host);
  }
  function update(checkPermissions = false) {
    const task = serial.then(async () => {
      if (checkPermissions || lastSent === undefined) missing = await lost();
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
