// 后台开标签（2026-11-23）：Claude Code 发 artifact/报告时不抢焦点。
// Claude Code 的 BROWSER = BgOpen.exe，
// 它通过本机程序通道 com.xi.bgopen 把网址送到这里，这里用 active:false 在后台开标签，然后回 ok。
// 通道连着时后台脚本不会被休眠；断了每分钟重连一次。没回 ok，BgOpen 会照原来的方式打开，链接不丢。
(() => {
  const HOST = 'com.xi.bgopen';
  const ALARM = 'bg-open-keep';
  const MUSIC_CHECK = 'bg-open-music-check';
  const REPORT = 'http://127.0.0.1:8767/focus-loop/api/auto-music/result';
  const RELOAD_WAIT_MS = 20_000;
  const RELOAD_POLL_MS = 500;
  const RELOAD_COOLDOWN_MS = 5 * 60 * 1000;
  const RETRY_AFTER_RELOAD = new Set(['listener-unavailable', 'player-unavailable', 'unconfirmed', 'not-playing', 'play-failed']);
  const wait = ms => typeof setTimeout === 'function' ? new Promise(r => setTimeout(r, ms)) : Promise.resolve();
  let port = null;
  let playedTab = null;
  let playlistInFlight = null;
  const reloadedAt = new Map();

  // 只接受第一招从本机管道送来的专用请求。普通网址（包括手动打开歌单）仍在后台开。
  function isPlaylist(value) {
    try {
      const u = new URL(value);
      return (u.origin === 'https://www.bilibili.com' || u.origin === 'https://bilibili.com')
        && !u.username && !u.password && /^\/list\/ml1000003172\/?$/.test(u.pathname);
    } catch { return false; }
  }

  function samePlaylist(tab) {
    // 不唤醒已丢弃的标签，不打断用户正在进行的导航。
    return tab && !tab.incognito && !tab.discarded && !tab.frozen && !tab.pendingUrl
      && Number.isInteger(tab.id) && isPlaylist(tab.url);
  }

  function stillPlaylist(tab) {
    return tab && !tab.incognito && !tab.discarded && !tab.frozen
      && Number.isInteger(tab.id) && isPlaylist(tab.url)
      && (!tab.pendingUrl || isPlaylist(tab.pendingUrl));
  }

  // 扩展重载后旧歌单页会断联；仅在没出声时后台刷新一次（不切标签），等脚本和播放器就绪再起播。
  async function reloadAndPlay(tabId) {
    if (typeof chrome.tabs.reload !== 'function') return 'listener-unavailable';
    const now = Date.now();
    if (now - (reloadedAt.get(tabId) || 0) < RELOAD_COOLDOWN_MS) return 'listener-unavailable';
    const fresh = await chrome.tabs.get(tabId).catch(() => null);
    if (!samePlaylist(fresh)) return 'tab-closed';
    if (fresh.audible) return 'listener-unavailable';
    reloadedAt.set(tabId, now);
    const reloaded = await chrome.tabs.reload(tabId).then(() => true, () => false);
    if (!reloaded) return 'tab-closed';

    const deadline = Date.now() + RELOAD_WAIT_MS;
    const maxAttempts = Math.ceil(RELOAD_WAIT_MS / RELOAD_POLL_MS);
    let lastStatus = 'listener-unavailable';
    for (let i = 0; i < maxAttempts && Date.now() < deadline; i++) {
      await wait(RELOAD_POLL_MS);
      const h = new Date().getHours();
      if (h >= 2 && h < 10) return 'quiet-hours';
      const tabs = await chrome.tabs.query({ windowType: 'normal' }).catch(() => null);
      if (!tabs) return 'query-failed';
      const tab = tabs.find(t => t.id === tabId);
      if (!tab) return 'tab-closed';
      if (!stillPlaylist(tab)) return 'left-playlist';
      if (tabs.some(t => t.id !== tabId && t.audible && !t.mutedInfo?.muted)) return 'other-audio';
      const status = await chrome.tabs.sendMessage(tabId, { type: 'bgOpen:playPlaylist' }, { frameId: 0 })
        .catch(() => 'listener-unavailable');
      lastStatus = status;
      if (status === 'already-playing') return 'playing';
      if (!RETRY_AFTER_RELOAD.has(status)) return status;
    }
    return lastStatus;
  }

  async function playPlaylist(probe = false) {
    const h = new Date().getHours();
    if (!probe && h >= 2 && h < 10) return 'quiet-hours';
    for (let pass = 0; pass < 2; pass++) {
      const tabs = await chrome.tabs.query({ windowType: 'normal' });
      const matches = tabs.filter(samePlaylist);
      if (!matches.length) return 'no-playlist';
      // 正常情况不改网址、不刷新；已有多个时先选有声音的，其次最近用的。
      matches.sort((a, b) => Number(!!b.audible) - Number(!!a.audible)
        || (b.lastAccessed || 0) - (a.lastAccessed || 0));
      const current = await chrome.tabs.get(matches[0].id).catch(() => null);
      if (!samePlaylist(current)) continue;
      if (tabs.some(t => t.id !== current.id && t.audible && !t.mutedInfo?.muted)) return 'other-audio';
      if (probe) return chrome.tabs.sendMessage(current.id, { type: 'bgOpen:ping' }, { frameId: 0 }).catch(() => 'listener-unavailable'); // 只验通路，不出声
      playedTab = current.id;
      const status = await chrome.tabs.sendMessage(current.id, { type: 'bgOpen:playPlaylist' }, { frameId: 0 })
        .catch(() => 'listener-unavailable');
      if (status === 'listener-unavailable' && !current.audible) {
        return reloadAndPlay(current.id);
      }
      return status;
    }
    return 'tab-closed';
  }

  function report(id, status) {
    return fetch(REPORT, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, status }) }).catch(() => {});
  }

  // 8767 自动放的歌（带 ff_src 编号）：报一次放没放出来，5 分钟后再看一眼还在不在响。
  async function followUp(id, status) {
    await report(id, status);
    if (status !== 'playing' && status !== 'finished') return;
    await chrome.storage.local.set({ 'bgOpen:musicCheck': { id, tab: playedTab } });
    await chrome.alarms.create(MUSIC_CHECK, { delayInMinutes: 5 });
  }

  async function checkMusic() {
    const saved = (await chrome.storage.local.get('bgOpen:musicCheck'))['bgOpen:musicCheck'];
    if (!saved) return;
    await chrome.storage.local.remove('bgOpen:musicCheck');
    const tab = await chrome.tabs.get(saved.tab).catch(() => null);
    // audible 会漏报（12-25 核对切歌记录：3 次报「停了」其实都在放），所以先问播放器自己。
    const media = tab && await chrome.tabs.sendMessage(tab.id, { type: 'bgOpen:state' }, { frameId: 0 }).catch(() => null);
    if (media?.playing) return report(saved.id, tab.mutedInfo?.muted || media.silent ? 'silent' : 'still-playing');
    await report(saved.id, tab?.audible && !tab.mutedInfo?.muted ? 'still-playing' : 'stopped');
  }

  async function requestPlaylist(source) {
    let status;
    try { status = await playPlaylist(); } catch { status = 'query-failed'; }
    chrome.storage.local.set({ 'bgOpen:lastPlaylist': { status, at: Date.now() } }).catch(() => {});
    if (source) followUp(source, status).catch(() => {});
    return status === 'playing' || status === 'already-playing';
  }

  async function openInBackground(url) {
    const u = new URL(url);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    if (isPlaylist(url) && u.searchParams.get('ff_probe') === '1') {
      const status = await playPlaylist(true).catch(() => 'query-failed');
      await chrome.storage.local.set({ 'bgOpen:lastProbe': { status, at: Date.now() } });
      return status === 'ready';
    }
    if (isPlaylist(url) && u.searchParams.get('ff_reuse') === '1' && u.searchParams.get('ff_autoplay') === '1') {
      if (!playlistInFlight) {
        playlistInFlight = requestPlaylist(/^\d+$/.test(u.searchParams.get('ff_src') || '') ? Number(u.searchParams.get('ff_src')) : 0).finally(() => { playlistInFlight = null; });
      }
      return playlistInFlight;
    }
    const win = await chrome.windows.getLastFocused({ windowTypes: ['normal'] }).catch(() => null);
    const opts = { url, active: false };
    if (win && win.id != null && win.type === 'normal') opts.windowId = win.id;
    await chrome.tabs.create(opts);
    return true;
  }

  function note(event, error) {
    chrome.storage.local.set({ 'bgOpen:status': { event, error: String(error || ''), at: Date.now() } }).catch(() => {});
  }

  function connect() {
    if (port) return;
    try { port = chrome.runtime.connectNative(HOST); note('connect'); }
    catch (e) { port = null; note('connect-throw', e && e.message); return; }
    port.onMessage.addListener(async msg => {
      if (!msg || typeof msg.url !== 'string') return;
      let ok = false;
      try { ok = await openInBackground(msg.url); } catch {}
      try { port?.postMessage({ id: msg.id, ok }); } catch {}
    });
    port.onDisconnect.addListener(() => { note('disconnect', chrome.runtime.lastError?.message); port = null; });
  }

  connect();
  chrome.runtime.onStartup.addListener(connect);
  chrome.alarms.get(ALARM).then(a => { if (!a) chrome.alarms.create(ALARM, { periodInMinutes: 1 }); });
  chrome.alarms.onAlarm.addListener(a => { if (a.name === ALARM) connect(); if (a.name === MUSIC_CHECK) checkMusic().catch(() => {}); });
})();
