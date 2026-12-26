// 双击打开的报告换到统一入口（2026-12-26）。
// 直接双击 HTML（file://）时，填的答案只留在这个浏览器里，统一入口和手机上看是空的。
// 这里看到 file:// 的 HTML 就问 9872「这份是不是能填的报告」，是就把这个标签换成统一入口里的同一份；
// 统一入口没开、文件不在收录范围、页面没有能填的东西，都不动它。只换这个标签的地址，不切标签、不抢前台。
(() => {
  const ASK = 'http://127.0.0.1:9872/hub/where?p=';
  const LAST = 'reportOpen:last';                 // storage.local：最近一次换了哪个，排查用
  const busy = new Set();

  function pathOf(url) {
    if (!/^file:\/\/\/[a-z]:\//i.test(url || '')) return '';
    const p = url.slice(8).replace(/[?#].*$/, '');
    try { const d = decodeURIComponent(p); return /\.html?$/i.test(d) ? d : ''; } catch { return ''; }
  }

  async function move(tabId, url) {
    const p = pathOf(url);
    if (!p || busy.has(tabId)) return;
    busy.add(tabId);
    try {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), 4000);
      const r = await fetch(ASK + encodeURIComponent(p), { signal: ctl.signal }).finally(() => clearTimeout(t));
      if (!r.ok) return;
      const to = (await r.json()).url;
      if (!/^http:\/\/127\.0\.0\.1:9872\/hub\/f\//.test(to || '')) return;
      const tab = await chrome.tabs.get(tabId);
      if ((tab.pendingUrl || tab.url) !== url) return;   // 他已经去了别的页
      await chrome.tabs.update(tabId, { url: to + (url.match(/#.*$/)?.[0] || '') });
      await chrome.storage.local.set({ [LAST]: { p, at: Date.now() } });
    } catch {} finally { busy.delete(tabId); }
  }

  chrome.tabs.onUpdated.addListener((tabId, info) => { if (info.url) move(tabId, info.url); });
  chrome.tabs.onCreated.addListener(tab => { const u = tab.pendingUrl || tab.url; if (u) move(tab.id, u); });
  globalThis.__reportOpen = { pathOf, move };            // 测试用
})();
