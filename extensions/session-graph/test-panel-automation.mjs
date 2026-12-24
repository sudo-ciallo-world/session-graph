import test from "node:test";
import assert from "node:assert/strict";
import { installPanelAutomation, isChatPage } from "./panel-automation.js";

const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const event = () => {
  const callbacks = [];
  return { addListener: fn => callbacks.push(fn), emit: (...args) => callbacks.forEach(fn => fn(...args)), callbacks };
};
test("ChatGPT URL validation excludes spoofed domains", () => {
  assert.equal(isChatPage("https://chatgpt.com/c/123"), true);
  assert.equal(isChatPage("https://chat.openai.com/"), true);
  for (const url of ["https://chatgpt.com.evil.example", "http://chatgpt.com", "https://youtube.com", "invalid"])
    assert.equal(isChatPage(url), false);
});
test("automatic GPT panels do not call native open; fullscreen still hides/restores explicit native panels", async () => {
  const old = globalThis.chrome;
  let gesture = false;
  let closeCount = 0;
  const calls = [];
  const notices = [];
  let contexts = [];
  const session = {};
  const tabs = new Map([[1, { id: 1, windowId: 10, url: "https://chatgpt.com/", active: true }],
    [2, { id: 2, windowId: 20, url: "https://video.example/", active: true }]]);
  const options = new Map([[1, { enabled: true, path: "sidepanel.html" }],
    [2, { enabled: true, path: "sidepanel.html" }]]);
  const chrome = globalThis.chrome = {
    runtime: { id: "test", onMessage: event(), onConnect: event(),
      getContexts: async () => contexts },
    storage: { session: { get: async () => structuredClone(session),
      set: async values => Object.assign(session, structuredClone(values)) } },
    permissions: { getAll: async () => ({ origins: [] }), onAdded: event(), onRemoved: event() },
    scripting: { getRegisteredContentScripts: async () => [], executeScript: async () => [] },
    tabs: { sendMessage: async (id, message) => notices.push({ id, ...message }), get: async id => tabs.get(id), query: async query => [...tabs.values()].filter(t => !query.windowId || t.windowId === query.windowId),
      onActivated: event(), onUpdated: event(), onRemoved: event() },
    windows: { getAll: async () => [], onBoundsChanged: event(), onRemoved: event() },
    sidePanel: {
      open: args => { calls.push({ ...args, gesture }); return gesture ? Promise.resolve() : Promise.reject(new Error("gesture required")); },
      close: async () => { closeCount++; },
      getOptions: async ({ tabId }) => options.get(tabId),
      setOptions: async args => { options.set(args.tabId, args); },
    },
  };
  const send = (message, overrides = {}) => new Promise(resolve => {
    chrome.runtime.onMessage.callbacks[0](message, { id: "test", frameId: 0, tab: tabs.get(1), url: tabs.get(1).url, ...overrides }, resolve);
  });
  try {
    installPanelAutomation(); await tick();
    chrome.tabs.onActivated.emit({ tabId: 1, windowId: 10 }); await tick();
    assert.equal(calls.length, 0, "activation must never attempt a gesture-gated native open");
    gesture = true;
    const click = send({ type: "SG_PANEL_CLICK" });
    gesture = false;
    assert.equal((await click).ok, true);
    assert.equal(calls.length, 0, "legacy click listeners must not open duplicate native panels");
    const count = calls.length;
    await send({ type: "SG_PANEL_CLICK" });
    assert.equal(calls.length, count);
    assert.equal((await send({ type: "SG_PANEL_CLICK" }, { frameId: 1 })).ok, false);
    assert.equal((await send({ type: "SG_PANEL_READY" }, { url: "https://evil.example" })).ok, false);
    // Browser without onOpened/onClosed: only verified native documents hide
    // the embed. An ordinary tab/iframe cannot impersonate native presence.
    const port = { name: "sg-native-panel", sender: { id: "test", documentId: "native-doc" },
      onMessage: event(), onDisconnect: event() };
    chrome.runtime.onConnect.emit(port);
    port.onMessage.emit({ windowId: 10 }); await tick();
    assert.equal(notices.some(n => n.visible), false);
    contexts = [{ documentId: "native-doc", windowId: 10 }];
    port.onMessage.emit({ windowId: 10 }); await tick(); await tick();
    assert.equal(notices.at(-1).visible, true);
    assert.equal((await send({ type: "SG_PANEL_READY" })).nativeVisible, true);
    const enter = send({ type: "SG_PANEL_FULLSCREEN", active: true });
    const leave = send({ type: "SG_PANEL_FULLSCREEN", active: false });
    await Promise.all([enter, leave]);
    assert.equal(closeCount, 0, "rapidly exiting fullscreen must not close a visible panel afterward");
    assert.equal(options.get(1).enabled, true);
    await send({ type: "SG_PANEL_FULLSCREEN", active: true });
    assert.equal(closeCount, 1, "an already open native panel must close during fullscreen");
    chrome.windows.onBoundsChanged.emit({ id: 10, state: "normal" }); await tick();
    assert.equal(options.get(1).enabled, false,
      "a normal browser window state must not cancel video-element fullscreen");
    await send({ type: "SG_PANEL_FULLSCREEN", active: false });
    assert.equal(options.get(1).enabled, true);
    contexts = [];
    port.onDisconnect.emit(); await tick();
    assert.equal(notices.at(-1).visible, false);
    chrome.windows.onBoundsChanged.emit({ id: 20, state: "fullscreen" }); await tick();
    assert.equal(options.get(2).enabled, false);
    assert.equal(options.get(1).enabled, true, "another window must not be affected");
    chrome.windows.onBoundsChanged.emit({ id: 20, state: "normal" }); await tick();
    assert.equal(options.get(2).enabled, true);
    await send({ type: "SG_PANEL_FULLSCREEN", active: true });
    assert.equal(options.get(1).enabled, false);
    assert.equal(closeCount, 1, "a closed native panel must not be closed again");
    await send({ type: "SG_PANEL_CLICK" });
    assert.equal(calls.length, count);
    await send({ type: "SG_PANEL_FULLSCREEN", active: false });
    assert.equal(options.get(1).enabled, true);
    await send({ type: "SG_PANEL_FULLSCREEN", active: true });
    // Simulate a worker restart while the page is fullscreen.
    for (const owner of [chrome.runtime, chrome.tabs, chrome.windows, chrome.permissions])
      for (const value of Object.values(owner)) if (value?.callbacks) value.callbacks.length = 0;
    installPanelAutomation(); await tick();
    await send({ type: "SG_PANEL_FULLSCREEN", active: false });
    assert.equal(options.get(1).enabled, true, "exit after restart must restore the pre-fullscreen option");
    await send({ type: "SG_PANEL_FULLSCREEN", active: true });
    chrome.tabs.onUpdated.emit(1, { status: "loading" }, tabs.get(1)); await tick();
    assert.equal(options.get(1).enabled, true, "navigation must not leave the tab disabled");
  } finally { globalThis.chrome = old; }
});
