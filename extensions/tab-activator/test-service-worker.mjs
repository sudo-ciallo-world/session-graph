import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";


const ROOT = path.dirname(new URL(import.meta.url).pathname.replace(/^\/(.:)/, "$1"));
const WORKER = path.join(ROOT, "service-worker.js");

async function loadWorker(tabs, closeRequest = null) {
  const calls = { tabUpdates: [], tabRemovals: [], windowUpdates: [], fetches: [], alarms: [] };
  let alarmListener = null;
  let messageListener = null;
  let tabRemovedListener = null;
  let tabUpdatedListener = null;
  let tabCreatedListener = null;
  const chrome = {
    alarms: {
      create: (name, options) => calls.alarms.push({ name, options }),
      onAlarm: { addListener: (listener) => { alarmListener = listener; } },
    },
    runtime: {
      onInstalled: { addListener: () => {} },
      onStartup: { addListener: () => {} },
      onMessage: { addListener: (listener) => { messageListener = listener; } },
    },
    tabs: {
      query: async (query = {}) => query.url
        ? tabs.filter((tab) => /^http:\/\/(127\.0\.0\.1|localhost):5174\//.test(tab.url || ""))
        : tabs,
      update: async (id, options) => calls.tabUpdates.push({ id, options }),
      remove: async (id) => calls.tabRemovals.push(id),
      onRemoved: { addListener: (listener) => { tabRemovedListener = listener; } },
      onUpdated: { addListener: (listener) => { tabUpdatedListener = listener; } },
      onCreated: { addListener: (listener) => { tabCreatedListener = listener; } },
    },
    windows: {
      update: async (id, options) => calls.windowUpdates.push({ id, options }),
    },
  };
  const fetch = async (url, options = {}) => {
    calls.fetches.push({ url, options });
    if (url.endsWith("/api/browser-actions/pending")) {
      return { ok: true, json: async () => ({ request: closeRequest }) };
    }
    if (url.endsWith("/api/browser-focus/pending")) {
      return { ok: true, json: async () => ({ request: { id: "request-7", sequence: 7, reason: "deviation-60" } }) };
    }
    return { ok: true, json: async () => ({ ok: true }) };
  };
  const source = await fs.readFile(WORKER, "utf8");
  const context = { chrome, fetch, console, setTimeout, clearTimeout, URL };
  context.globalThis = context;
  vm.runInNewContext(source, context, { filename: WORKER });
  return {
    api: context.__focusFlowTabActivator,
    calls,
    alarmListener,
    messageListener,
    tabRemovedListener,
    tabUpdatedListener,
    tabCreatedListener,
  };
}

test("activates the most recently accessed existing Focus Flow tab", async () => {
  const { api, calls } = await loadWorker([
    { id: 3, windowId: 10, url: "http://127.0.0.1:5174/?page=execution", lastAccessed: 10 },
    { id: 8, windowId: 12, url: "http://127.0.0.1:5174/?page=settings", lastAccessed: 20 },
    { id: 9, windowId: 12, url: "https://example.com", lastAccessed: 30 },
  ]);

  await api.checkForFocusRequest();

  assert.equal(calls.tabUpdates.length, 1);
  assert.equal(calls.tabUpdates[0].id, 8);
  assert.equal(calls.tabUpdates[0].options.active, true);
  assert.equal(calls.windowUpdates.length, 1);
  assert.equal(calls.windowUpdates[0].id, 12);
  assert.equal(calls.windowUpdates[0].options.focused, true);
  assert.match(calls.fetches.at(-1).options.body, /"outcome":"activated"/);
});

test("acknowledges no-tab without creating or replacing a page", async () => {
  const { api, calls } = await loadWorker([{ id: 9, windowId: 12, url: "https://example.com", lastAccessed: 30 }]);

  await api.checkForFocusRequest();

  assert.equal(calls.tabUpdates.length, 0);
  assert.equal(calls.windowUpdates.length, 0);
  assert.match(calls.fetches.at(-1).options.body, /"outcome":"tab_not_found"/);
});

test("registers a 30-second alarm and exposes no tab creation API", async () => {
  const { calls, alarmListener } = await loadWorker([]);

  assert.equal(calls.alarms.length, 1);
  assert.equal(calls.alarms[0].name, "focusflow-check");
  assert.equal(calls.alarms[0].options.periodInMinutes, 0.5);
  assert.equal(typeof alarmListener, "function");
});

test("reports the open-tab inventory as soon as the worker starts", async () => {
  const { calls } = await loadWorker([
    { id: 8, windowId: 12, title: "个人项目搜索", url: "https://linux.do/search?q=个人项目" },
  ]);
  await new Promise((resolve) => setTimeout(resolve, 0));

  const request = calls.fetches.find((item) => item.url.endsWith("/api/browser-tabs/snapshot"));
  assert.ok(request);
  assert.equal(JSON.parse(request.options.body).tabs.length, 1);
});

test("reports only live non-FocusFlow HTTP tabs to the backend", async () => {
  const { api, calls } = await loadWorker([
    { id: 3, windowId: 10, title: "Focus Flow", url: "http://127.0.0.1:5174/?page=execution" },
    { id: 8, windowId: 12, title: "个人项目搜索", url: "https://linux.do/search?q=个人项目" },
    { id: 9, windowId: 12, title: "扩展", url: "chrome://extensions/" },
  ]);

  await api.syncOpenTabs();

  const request = calls.fetches.find((item) => item.url.endsWith("/api/browser-tabs/snapshot"));
  assert.ok(request);
  assert.deepEqual(JSON.parse(request.options.body), {
    tabs: [{ tab_id: 8, window_id: 12, title: "个人项目搜索", url: "https://linux.do/search?q=个人项目" }],
  });
});

test("reports the new inventory immediately after a browser tab closes", async () => {
  const tabs = [
    { id: 8, windowId: 12, title: "YouTube", url: "https://www.youtube.com/watch?v=closed" },
  ];
  const { api, calls, tabRemovedListener } = await loadWorker(tabs);
  await api.syncOpenTabs();
  tabs.splice(0, 1);

  assert.equal(typeof tabRemovedListener, "function");
  tabRemovedListener(8, { windowId: 12, isWindowClosing: false });
  await new Promise((resolve) => setTimeout(resolve, 0));

  const snapshots = calls.fetches.filter((item) => item.url.endsWith("/api/browser-tabs/snapshot"));
  assert.deepEqual(JSON.parse(snapshots.at(-1).options.body), { tabs: [] });
});

test("immediately activates the existing sender tab on a Focus Flow page message", async () => {
  const { calls, messageListener } = await loadWorker([]);
  let response = null;

  const keepChannelOpen = messageListener(
    { type: "focusflow-activate-existing-tab", reason: "planned-task-start" },
    { tab: { id: 44, windowId: 7 } },
    (value) => { response = value; },
  );
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(keepChannelOpen, true);
  assert.equal(calls.tabUpdates[0].id, 44);
  assert.equal(calls.windowUpdates[0].id, 7);
  assert.equal(response.outcome, "activated");
});

test("closes only the most recently accessed tab matching the requested offtrack domain", async () => {
  const { api, calls } = await loadWorker(
    [
      { id: 10, windowId: 1, url: "https://www.bilibili.com/video/old", lastAccessed: 10 },
      { id: 12, windowId: 1, url: "https://www.bilibili.com/video/current", lastAccessed: 30 },
      { id: 14, windowId: 1, url: "https://example.com/work", lastAccessed: 40 },
      { id: 16, windowId: 1, url: "http://127.0.0.1:5174/?page=execution", lastAccessed: 50 },
    ],
    {
      id: "close-1",
      action: "close_tab",
      target_url: "https://www.bilibili.com/video/current",
      target_domain: "www.bilibili.com",
    },
  );

  const result = await api.checkForCloseRequest();

  assert.equal(result.outcome, "closed");
  assert.deepEqual(calls.tabRemovals, [12]);
  assert.match(calls.fetches.at(-1).options.body, /"outcome":"closed"/);
});

test("refuses to close an unrelated active tab when the detected target is absent", async () => {
  const { api, calls } = await loadWorker(
    [
      { id: 21, windowId: 2, url: "https://example.com/work", active: true, lastAccessed: 50 },
      { id: 22, windowId: 2, url: "http://127.0.0.1:5174/", lastAccessed: 40 },
    ],
    {
      id: "close-2",
      action: "close_tab",
      target_url: "https://www.bilibili.com/video/missing",
      target_domain: "www.bilibili.com",
    },
  );

  const result = await api.checkForCloseRequest();

  assert.equal(result.outcome, "target_not_found");
  assert.deepEqual(calls.tabRemovals, []);
});
