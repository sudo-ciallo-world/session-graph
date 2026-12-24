const CHATGPT = new Set(["chatgpt.com", "chat.openai.com", "claude.ai"]);
export function isChatPage(url) {
  try { const u = new URL(url); return u.protocol === "https:" && CHATGPT.has(u.hostname); }
  catch { return false; }
}

export function installPanelAutomation() {
  const diagnostics = [];
  globalThis.__sgPanelDiagnostics = diagnostics;
  const trace = (event, tabId, detail = "") => {
    diagnostics.push({ at: Date.now(), event, tabId, detail });
    if (diagnostics.length > 30) diagnostics.shift();
  };
  const openWindows = new Set();
  const openWindowsKey = "sg:panel:open-windows";
  const saveOpenWindows = () => chrome.storage.session.set({ [openWindowsKey]: [...openWindows] }).catch(() => {});
  const publishNativeVisibility = (windowId, visible) => {
    chrome.tabs.query({ windowId }).then(tabs => Promise.all(
      tabs.filter(tab => isChatPage(tab.url) && !tab.discarded).map(tab =>
        chrome.tabs.sendMessage(tab.id, { type: "SG_PANEL_NATIVE_VISIBILITY", visible }).catch(() => {}))
    )).catch(() => {});
  };
  const markOpen = windowId => {
    if (!Number.isInteger(windowId) || windowId < 0) return;
    openWindows.add(windowId);
    saveOpenWindows();
    publishNativeVisibility(windowId, true);
  };
  const nativePorts = new Map();
  const markClosed = windowId => {
    openWindows.delete(windowId);
    saveOpenWindows();
    publishNativeVisibility(windowId, false);
  };
  chrome.runtime.onConnect.addListener(port => {
    if (port.name !== "sg-native-panel" || port.sender?.id !== chrome.runtime.id) return;
    let gone = false;
    port.onDisconnect.addListener(() => {
      gone = true;
      const windowId = nativePorts.get(port);
      nativePorts.delete(port);
      if (Number.isInteger(windowId) && ![...nativePorts.values()].includes(windowId)) markClosed(windowId);
    });
    port.onMessage.addListener(async message => {
      if (!Number.isInteger(message?.windowId) || message.windowId < 0) return;
      try {
        const contexts = await chrome.runtime.getContexts({ contextTypes: ["SIDE_PANEL"] });
        if (gone || !contexts.some(context => context.documentId === port.sender.documentId)) return;
        await ready;
        if (gone) return;
        nativePorts.set(port, message.windowId);
        markOpen(message.windowId);
      } catch {}
    });
  });
  const fullscreenWindows = new Set();
  const fullscreenIntent = new Map();
  const windowFullscreenWindows = new Set();
  const pageFullscreenTabs = new Map();
  const hasPageFullscreen = windowId => [...pageFullscreenTabs.values()].includes(windowId);
  const suspended = new Map();
  const queues = new Map();
  const key = "sg:panel:suspended";
  const ready = chrome.storage.session.get([key, openWindowsKey]).then(data => {
    for (const windowId of data[openWindowsKey] || []) openWindows.add(windowId);
    for (const [id, saved] of data[key] || []) {
      suspended.set(id, saved);
      fullscreenWindows.add(saved.windowId);
    }
  });
  const persist = () => chrome.storage.session.set({ [key]: [...suspended] });
  const enqueue = (id, fn) => {
    const job = (queues.get(id) || ready).catch(() => {}).then(fn);
    queues.set(id, job);
    job.finally(() => { if (queues.get(id) === job) queues.delete(id); }).catch(() => {});
    return job;
  };
  async function activate(tabId) {
    const tab = await chrome.tabs.get(tabId);
    if (!tab.active || !isChatPage(tab.url)) return;
    // Automatic ChatGPT UI lives in panel-page.js now. The native panel remains
    // an explicit toolbar action, never a rejected request or deferred page click.
    trace("page-panel-active", tab.id);
  }
  async function suspend(windowId) {
    const tabs = await chrome.tabs.query({ windowId, active: true });
    for (const tab of tabs) {
      if (!suspended.has(tab.id)) {
        const options = await chrome.sidePanel.getOptions({ tabId: tab.id });
        suspended.set(tab.id, { windowId, options });
        await persist();
      }
      await chrome.sidePanel.setOptions({ tabId: tab.id, enabled: false });
    }
    // Disabling an already open native panel only changes its availability;
    // it does not close the visible panel. Wait until the fullscreen transition
    // settles before closing, so the video itself stays fullscreen.
    const nativePresent = openWindows.has(windowId) ||
      Boolean((await chrome.runtime.getContexts({ contextTypes: ["SIDE_PANEL"] })
        .catch(() => [])).length);
    if (nativePresent && chrome.sidePanel.close) {
      await new Promise(resolve => setTimeout(resolve, 250));
      if (fullscreenWindows.has(windowId) && fullscreenIntent.get(windowId) !== false) {
        await chrome.sidePanel.close({ windowId }).catch(() => {});
      }
    }
    await persist();
  }
  async function restore(windowId, onlyTabId) {
    for (const [tabId, saved] of suspended) {
      if (saved.windowId !== windowId || (onlyTabId !== undefined && onlyTabId !== tabId)) continue;
      await chrome.sidePanel.setOptions({ tabId, enabled: saved.options.enabled !== false,
        ...(saved.options.path ? { path: saved.options.path } : {}) }).catch(() => {});
      suspended.delete(tabId);
    }
    if (![...suspended.values()].some(saved => saved.windowId === windowId)) fullscreenWindows.delete(windowId);
    await persist();
  }
  function fullscreen(windowId, active) {
    fullscreenIntent.set(windowId, active);
    if (active) fullscreenWindows.add(windowId);
    else fullscreenWindows.delete(windowId);
    return enqueue(windowId, () => {
      if (fullscreenIntent.get(windowId) !== active) return;
      if (active) fullscreenWindows.add(windowId);
      else fullscreenWindows.delete(windowId);
      return active ? suspend(windowId) : restore(windowId);
    });
  }
  chrome.windows.onBoundsChanged.addListener(win => {
    if (win.state === "fullscreen") {
      windowFullscreenWindows.add(win.id);
      fullscreen(win.id, true).catch(() => {});
    } else if (windowFullscreenWindows.delete(win.id)) {
      fullscreen(win.id, hasPageFullscreen(win.id)).catch(() => {});
    }
  });
  chrome.tabs.onActivated.addListener(({ tabId, windowId }) => {
    const work = fullscreenWindows.has(windowId)
      ? enqueue(windowId, () => suspend(windowId)) : activate(tabId);
    work.catch(() => {});
  });
  chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
    if (change.status === "loading") ready.then(() => {
      const saved = suspended.get(tabId);
      if (saved) return enqueue(saved.windowId, () => restore(saved.windowId, tabId));
    }).catch(() => {});
    if (tab.active && (change.url || change.status === "complete")) activate(tabId).catch(() => {});
  });
  chrome.tabs.onRemoved.addListener(id => {
    pageFullscreenTabs.delete(id);
    const saved = suspended.get(id);
    suspended.delete(id);
    if (saved && ![...suspended.values()].some(row => row.windowId === saved.windowId))
      fullscreenWindows.delete(saved.windowId);
    persist().catch(() => {});
  });
  chrome.windows.onRemoved.addListener(id => {
    openWindows.delete(id);
    saveOpenWindows();
    fullscreenWindows.delete(id);
    fullscreenIntent.delete(id);
    windowFullscreenWindows.delete(id);
    for (const [tabId, windowId] of pageFullscreenTabs)
      if (windowId === id) pageFullscreenTabs.delete(tabId);
    for (const [tabId, saved] of suspended) if (saved.windowId === id) suspended.delete(tabId);
    persist().catch(() => {});
  });
  chrome.sidePanel.onOpened?.addListener(info => markOpen(info.windowId));
  chrome.sidePanel.onClosed?.addListener(info => {
    markClosed(info.windowId);
  });
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (!message?.type?.startsWith("SG_PANEL_")) return false;
    const tab = sender.tab;
    let webSender = false;
    try { webSender = ["http:", "https:"].includes(new URL(sender.url).protocol); } catch {}
    if (sender.id !== chrome.runtime.id || sender.frameId !== 0 || !tab || !webSender) {
      respond({ ok: false }); return false;
    }
    if (message.type === "SG_PANEL_READY") {
      if (!tab.active || !isChatPage(sender.url)) { respond({ ok: false }); return false; }
      ready.then(async () => {
        const contexts = await chrome.runtime.getContexts?.({ contextTypes: ["SIDE_PANEL"] });
        const nativeVisible = Boolean(contexts?.length && (openWindows.has(tab.windowId) ||
          contexts.some(context => context.windowId === tab.windowId)));
        respond({ ok: true, nativeVisible });
      }).catch(() => respond({ ok: false }));
      return true;
    }
    if (message.type === "SG_PANEL_CLICK") {
      // Ignore old content-script listeners left in already loaded GPT pages.
      respond({ ok: true, skipped: true });
      return false;
    }
    if (message.type === "SG_PANEL_FULLSCREEN" && typeof message.active === "boolean") {
      if (!tab.active && (message.active || !suspended.has(tab.id))) {
        respond({ ok: false }); return false;
      }
      if (message.active) pageFullscreenTabs.set(tab.id, tab.windowId);
      else pageFullscreenTabs.delete(tab.id);
      fullscreen(tab.windowId, windowFullscreenWindows.has(tab.windowId) ||
        hasPageFullscreen(tab.windowId)).then(() => respond({ ok: true }),
        () => respond({ ok: false }));
      return true;
    }
    return false;
  });
  // Recover fullscreen options after a worker restart without reading page content.
  ready.then(() => chrome.windows.getAll()).then(async windows => {
    for (const win of windows) {
      if (win.state === "fullscreen") windowFullscreenWindows.add(win.id);
      if (win.state !== "fullscreen" && fullscreenWindows.has(win.id)) {
        const [tab] = await chrome.tabs.query({ windowId: win.id, active: true });
        const pageFullscreen = tab && await chrome.scripting.executeScript({
          target: { tabId: tab.id }, func: () => Boolean(document.fullscreenElement)
        }).then(results => results[0]?.result).catch(() => false);
        if (pageFullscreen) pageFullscreenTabs.set(tab.id, win.id);
      }
      if (windowFullscreenWindows.has(win.id) || hasPageFullscreen(win.id))
        await fullscreen(win.id, true);
      else if (fullscreenWindows.has(win.id)) await restore(win.id);
    }
  }).catch(() => {});
  let registrations = Promise.resolve();
  function registerFullscreenPages() {
    registrations = registrations.catch(() => {}).then(async () => {
      const grants = await chrome.permissions.getAll();
      const matches = (grants.origins || []).filter(origin => /^(https?:\/\/|\*:\/\/)/.test(origin));
      const id = "sg-fullscreen-state";
      const existing = await chrome.scripting.getRegisteredContentScripts({ ids: [id] });
      const sameMatches = existing.length === 1 &&
        JSON.stringify([...(existing[0].matches || [])].sort()) === JSON.stringify([...matches].sort()) &&
        existing[0].js?.length === 1 && existing[0].js[0] === "panel-fullscreen.js" &&
        existing[0].runAt === "document_start";
      // Registrations survive worker suspension. Do not reinject every website
      // each time a tab switch wakes this worker.
      if (sameMatches) return;
      if (existing.length) await chrome.scripting.unregisterContentScripts({ ids: [id] });
      if (!matches.length) return;
      await chrome.scripting.registerContentScripts([{ id, matches,
        js: ["panel-fullscreen.js"], runAt: "document_start", persistAcrossSessions: true }]);
      const tabs = await chrome.tabs.query({ url: matches });
      await Promise.all(tabs.filter(tab => !tab.discarded).map(tab => chrome.scripting.executeScript({
        target: { tabId: tab.id }, files: ["panel-fullscreen.js"],
      }).catch(() => {})));
    });
    return registrations;
  }
  chrome.permissions.onAdded.addListener(() => registerFullscreenPages().catch(() => {}));
  chrome.permissions.onRemoved.addListener(() => registerFullscreenPages().catch(() => {}));
  registerFullscreenPages().catch(() => {});
  // Upgrade already loaded GPT pages once per extension lifetime/version, not
  // every service-worker wake. This replaces orphaned pre-reload iframe code.
  ready.then(async () => {
    const versionKey = "sg:panel:page-version";
    if ((await chrome.storage.session.get(versionKey))[versionKey] === 17) return;
    const tabs = await chrome.tabs.query({
      url: ["https://chatgpt.com/*", "https://chat.openai.com/*", "https://claude.ai/*"]
    });
    await Promise.all(tabs.filter(tab => !tab.discarded).map(tab => chrome.scripting.executeScript({
      target: { tabId: tab.id }, files: ["panel-page.js"],
    }).catch(() => {})));
    await chrome.storage.session.set({ [versionKey]: 17 });
  }).catch(() => {});
}
