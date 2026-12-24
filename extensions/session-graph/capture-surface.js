export function installCaptureSurface(api = chrome) {
  let opening = Promise.resolve(), pendingTabId = null;
  const captureURL = api.runtime.getURL("capture.html");
  const isQuick = tab => {
    const url = tab.url || tab.pendingUrl;
    return url?.startsWith(captureURL) && new URL(url).searchParams.get("mode") !== "full";
  };
  const serial = fn => {
    const job = opening.catch(() => {}).then(fn);
    opening = job.catch(() => {});
    return job;
  };
  async function find() {
    const found = (await api.tabs.query({})).filter(isQuick).sort((a, b) => a.id - b.id)[0];
    if (found) return found;
    if (pendingTabId && api.tabs.get) {
      try {
        const tab = await api.tabs.get(pendingTabId);
        if (isQuick({ ...tab, url: tab.url || tab.pendingUrl || captureURL })) return tab;
      } catch { pendingTabId = null; }
    }
    return null;
  }
  return {
    open: () => serial(async () => {
      const tab = await find();
      if (tab) {
        await api.windows.update(tab.windowId, { focused: true });
        await api.tabs.update(tab.id, { active: true });
        return tab;
      }
      const window = await api.windows.create({ url: captureURL + "?launcher=raycast",
        type: "popup", width: 480, height: 270, focused: true });
      pendingTabId = window.tabs?.[0]?.id || null;
      return window.tabs?.[0];
    }),
    claim: tab => serial(async () => {
      if (!Number.isInteger(tab?.id) || !isQuick(tab)) throw Error("无法确认收集页身份");
      const existing = await find();
      return { ok: true, ownerTabId: existing?.id || tab.id, ownTabId: tab.id };
    }),
  };
}
