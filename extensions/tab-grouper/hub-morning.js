// 每天 11:00 打开统一入口的报告页（2026-12-23）。
// 已经开着统一入口就用那个标签，切到 #reports；没开才新建。只切标签，不把 Brave 抢到前台，任务栏闪一下提示。
// 11:00 时 Brave 没开：当天之后第一次启动时补一次。每天最多一次。
(() => {
  const HUB = 'http://127.0.0.1:9871/';
  const PAGE = HUB + '#reports';
  const ALARM = 'hub-morning';
  const DONE = 'hubMorning:last';      // storage.local：{ day, how, at }
  const HOUR = 11;

  const dayKey = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

  function nextAt(now) {
    const t = new Date(now);
    t.setHours(HOUR, 0, 0, 0);
    if (t <= now) t.setDate(t.getDate() + 1);
    return t.getTime();
  }

  // 统一入口自己的页面（根路径），不算报告原文 /hub/... 和嵌入页
  function isHub(url) {
    try { const u = new URL(url); return u.origin + '/' === HUB && u.pathname === '/'; } catch { return false; }
  }

  async function openReports() {
    const tabs = (await chrome.tabs.query({ windowType: 'normal' })).filter(t => !t.incognito && isHub(t.url || t.pendingUrl));
    tabs.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
    let tab = tabs[0], how = 'reused';
    if (tab) {
      tab = await chrome.tabs.update(tab.id, { url: PAGE, active: true });
    } else {
      how = 'created';
      const win = await chrome.windows.getLastFocused({ windowTypes: ['normal'] }).catch(() => null);
      const opts = { url: PAGE, active: true };
      if (win && win.type === 'normal' && !win.incognito) opts.windowId = win.id;
      tab = await chrome.tabs.create(opts);
    }
    const win = await chrome.windows.get(tab.windowId).catch(() => null);
    if (win && !win.focused) await chrome.windows.update(win.id, { drawAttention: true }).catch(() => {});
    return how;
  }

  let running = null;
  async function run() {
    const now = new Date();
    if (now.getHours() < HOUR) return;
    const day = dayKey(now);
    const last = (await chrome.storage.local.get(DONE))[DONE];
    if (!last) {                       // 刚装上的当天不补开
      await chrome.storage.local.set({ [DONE]: { day, how: 'installed', at: Date.now() } });
      return;
    }
    if (last.day === day) return;
    const how = await openReports();
    await chrome.storage.local.set({ [DONE]: { day, how, at: Date.now() } });
  }
  const check = () => (running ??= run().catch(() => {}).finally(() => { running = null; }));

  async function arm() {
    const a = await chrome.alarms.get(ALARM);
    if (!a || a.scheduledTime < Date.now() - 60_000) await chrome.alarms.create(ALARM, { when: nextAt(new Date()) });
  }

  chrome.alarms.onAlarm.addListener(async a => {
    if (a.name !== ALARM) return;
    await chrome.alarms.create(ALARM, { when: nextAt(new Date()) });
    check();
  });
  chrome.runtime.onStartup.addListener(() => { check(); });
  arm().then(check);
  globalThis.__hubMorning = { nextAt, isHub, run, openReports };   // 测试用
})();
