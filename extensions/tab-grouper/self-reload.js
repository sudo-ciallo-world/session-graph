// 免开窗自重载（通用版，2026-11-26）
// 用法：复制到扩展根目录，后台脚本里 importScripts('self-reload.js')（模块后台用 import './self-reload.js'），
// manifest 需要 "alarms"、"storage" 权限，根目录放 reload-token.txt。
// 改完扩展 → 往 reload-token.txt 写任意新内容 → 扩展自己重载。
// 新 token 生效后每 30 秒检查 3 小时，之后每 100 秒检查一次，给重载留 20 秒；后台常驻不休眠时另有 100 秒计时器兜底。
// 可选：顶层内容脚本在加载或切回前台时发送 { type: 'selfReload:wake' }。
(() => {
  const TOKEN_FILE = 'reload-token.txt';
  const ALARM = 'self-reload';
  const BASELINE = 'selfReload:baseline';   // storage.session：本次加载时的 token
  const STATE = 'selfReload:state';         // storage.local：{ token, armedUntil, at }
  const LAST_CHECK = 'selfReload:lastCheck';
  const ARM_MS = 3 * 60 * 60 * 1000;
  const MIN_CHECK_MS = 30_000;
  let pending;

  async function readToken() {
    try {
      const res = await fetch(chrome.runtime.getURL(TOKEN_FILE), { cache: 'no-store' });
      return res.ok ? (await res.text()).trim() : '';
    } catch { return ''; }
  }

  async function schedule(armedUntil) {
    const periodInMinutes = Date.now() < armedUntil ? 0.5 : 100 / 60;
    const alarm = await chrome.alarms.get(ALARM);
    if (alarm?.periodInMinutes !== periodInMinutes) {
      await chrome.alarms.create(ALARM, { periodInMinutes });
    }
  }

  async function checkNow() {
    const session = await chrome.storage.session.get([BASELINE, LAST_CHECK]);
    const now = Date.now();
    if (now >= session[LAST_CHECK] && now - session[LAST_CHECK] < MIN_CHECK_MS) return;
    await chrome.storage.session.set({ [LAST_CHECK]: now });
    const state = (await chrome.storage.local.get(STATE))[STATE] || {};
    let armedUntil = Number(state.armedUntil) || 0;
    const token = await readToken();
    const baseline = session[BASELINE];
    if (token) {
      if (!baseline) {
        if (state.token !== token) {
          const at = Date.now();
          armedUntil = at + ARM_MS;
          await chrome.storage.local.set({ [STATE]: { token, armedUntil, at } });
        }
        await chrome.storage.session.set({ [BASELINE]: token });
      } else if (token !== baseline) {
        chrome.runtime.reload();
        return;
      }
    }
    await schedule(armedUntil);
  }

  function check() {
    return pending ??= checkNow().catch(() => {}).finally(() => { pending = undefined; });
  }

  chrome.alarms.onAlarm.addListener(a => { if (a.name === ALARM) void check(); });
  chrome.runtime.onStartup.addListener(() => { void check(); });
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (message?.type !== 'selfReload:wake' || sender.id !== chrome.runtime.id ||
        !sender.tab || sender.frameId !== 0) return;
    void check().then(() => respond(true));
    return true;
  });
  void check();
  // 2026-12-08：扩展被常驻端口（如 bg-open）保活、后台一直不休眠时，闹钟偶尔会丢，顶层 check() 也不再跑，写 token 就失效。
  // 后台活着时每 100 秒自己补查一次（checkNow 有 30 秒去重，和闹钟撞上也只查一次）；后台休眠后计时器自然停。
  setInterval(() => { void check(); }, 100_000);
})();
