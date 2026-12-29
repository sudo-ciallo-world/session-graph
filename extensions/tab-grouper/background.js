// 标签按「任务/SG 项目」分组，并按 SG 重要度 + 每周计划自动排序。
// 本地管理页面固定进最左边的「本地管理面板」；越重要的组越靠右，每周计划最急的在最右。
// 支持：手动纠正口味信号（C1）、最近看过页面（C2）、登录页预检与跳转后重判（C3）、同窗口重复组合并与跟随改名（C4）。
importScripts('order-core.js');

const {
  isConversationUrl,
  isAuthOrInterstitialUrl,
  pruneCorrections,
  recordCorrection,
  noteMove,
  takeSettled,
  updateRecentList,
  pruneWaitRedirectMap,
  planWindowMergesAndRenames,
  planGroupMoves
} = self.TabOrderCore;

const BASE = 'http://127.0.0.1:3210/api/tab-group';
const LOCAL_GROUP = '本地管理面板';
const PENDING_TTL_MS = 10 * 60 * 1000; // 新标签 10 分钟内没打开真实网页就不管了
const LOG_LIMIT = 40;
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
const LOCAL_EXTENSIONS = new Set(['jniocpfkpdmlhepncpblchnpdicbbodk']); // SG（Cognitive Graph）面板
const NONE = chrome.tabGroups.TAB_GROUP_ID_NONE;
const NEW_TAB_DELAY_MS = 10000; // 新标签打开网页后先等 10 秒（有些网页标题出来慢），再拿最新标题问 AI、再挪
const ORDER_ALARM = 'tab-group-order';
const ORDER_PERIOD_MIN = 3;
const ORDER_DEBOUNCE_MS = 2000;
const SELF_MOVE_GRACE_MS = 1500;
const USER_DRAG_PAUSE_MS = 10 * 60 * 1000;
const LATE_CONV_COOLDOWN_MS = 15 * 60 * 1000;
const LATE_CONV_MAX_BATCH = 20;
const LEFT_LOOSE_MAX = 200;
const RECENT_WINDOWS_MAX = 20;

const openedAt = new Map();           // 标签 id → 第一次打开真实网页的时间
const selfMovingUntil = new Map();    // windowId → 自己挪动组的保护截止时间戳
const selfTabMovingUntil = new Map(); // tabId → 自己挪动标签的保护截止时间戳（C1，不记成用户纠正）
const orderTimers = new Map();        // windowId → 防抖定时器
const lastGroupTitles = new Map();    // groupId → 上次见到的组名（避免折叠/展开触发排序）
const tabGroupCache = new Map();      // tabId → { groupId, title }（用于 C1 反查挪动前组名）
const tabCreatedAt = new Map();       // tabId → 打开时间（刚打开 2 秒内浏览器自动塞进来源组，不算用户纠正）
const NEW_TAB_AUTO_GROUP_MS = 2000;
const CORRECTION_SETTLE_MS = 8000;    // 拖完停 8 秒、标签还开着，才算一次手动调整
const openMoves = new Map();          // tabId → 还没落定的手动挪动
const openRenames = new Map();        // groupId → 还没落定的改组名
const CORRECTION_BURST_MS = 5000;     // 一次动作挪很多标签（如右键「取消分组」）只记前 3 条
const CORRECTION_BURST_MAX = 3;
const sleep = ms => new Promise(r => setTimeout(r, ms));

function hostOf(url) {
  try { return new URL(url).hostname; } catch { return ''; }
}
function isLocal(url) {
  if (/^http:\/\/(127\.0\.0\.1|localhost):9872\//.test(url || '')) return false; // 9872 是报告正文，按内容分组，不进「本地管理面板」
  if (!url) return false;
  const host = hostOf(url);
  return url.startsWith('chrome-extension://') ? LOCAL_EXTENSIONS.has(host) : LOCAL_HOSTS.has(host);
}
function isSkippable(url, title = '') {
  if (isLocal(url)) return false;
  if (url?.startsWith('chrome-extension://') &&
      /\b(?:Read Frog|Translation Hub|Cometix Translate|Options\s*[-–—]\s*Brave)\b/i.test(title)) return false;
  return !url || /^(chrome|brave|edge|about|chrome-extension|devtools|view-source):/i.test(url);
}
function isDraggingError(err) {
  return /dragging|cannot be edited/i.test(String(err?.message || err || ''));
}
function markSelfMove(windowId) {
  selfMovingUntil.set(windowId, Date.now() + SELF_MOVE_GRACE_MS);
}
function markSelfTabMove(tabIds) {
  const until = Date.now() + SELF_MOVE_GRACE_MS;
  const arr = Array.isArray(tabIds) ? tabIds : [tabIds];
  for (const id of arr) {
    if (id != null) selfTabMovingUntil.set(id, until);
  }
}

async function getSettings() {
  const { enabled = true } = await chrome.storage.local.get('enabled');
  return { enabled };
}

// 用户在弹窗里存下的长期指示，每次问 AI 都带上。
async function standingRules() {
  const { rules = [] } = await chrome.storage.local.get('rules');
  return rules.map(r => r.text).filter(Boolean);
}

// ---- C1：用户手动纠正（chrome.storage.local，最多 30 条，14 天过期） ----
let correctionChain = Promise.resolve();
async function getCorrections(limit = 40) {
  const { corrections = [] } = await chrome.storage.local.get('corrections');
  // 「移到未分组」说不出该放哪，不发给后端；没有 v:2 的是旧版误记的，也不发
  return pruneCorrections(corrections, { now: Date.now() }).filter(c => c.v === 2 && c.to !== '未分组').slice(0, limit);
}
function pushCorrection(entry) {
  const job = correctionChain.then(async () => {
    const { corrections = [] } = await chrome.storage.local.get('corrections');
    const t = Date.now();
    const burst = (Array.isArray(corrections) ? corrections : []).filter(c =>
      c && c.from === entry.from && c.to === entry.to && t - Number(c.at) < CORRECTION_BURST_MS).length;
    if (burst >= CORRECTION_BURST_MAX) return;
    const next = recordCorrection(corrections, entry, { now: t });
    await chrome.storage.local.set({ corrections: next });
  });
  correctionChain = job.catch(() => {});
  return job;
}

// 落定后再记（12-24：以前 175 条里 166 条是关标签误记的，拖动路过的组也各记一条）
let settleTimer = null;
function scheduleSettle() {
  clearTimeout(settleTimer);
  settleTimer = setTimeout(() => { settleMoves().catch(() => {}); }, CORRECTION_SETTLE_MS + 200);
}
async function settleMoves() {
  const t = Date.now();
  for (const m of takeSettled(openMoves, t, CORRECTION_SETTLE_MS)) {
    let tab;
    try { tab = await chrome.tabs.get(m.id); } catch { continue; } // 标签已关：不是调整
    if (tab.windowId !== m.windowId) continue;                     // 拖去别的窗口：不是嫌分错
    await pushCorrection({ title: tab.title || '', url: tab.url || '', from: m.from, to: m.to });
  }
  for (const m of takeSettled(openRenames, t, CORRECTION_SETTLE_MS)) {
    if (m.from && m.to) await pushCorrection({ title: '', url: '', from: m.from, to: m.to, rename: true });
  }
  if (openMoves.size || openRenames.size) scheduleSettle();
}

// 启动时一次性同步 tabGroupCache 与 lastGroupTitles（事件驱动，不轮询）
async function syncTabGroupCache() {
  try {
    const [tabs, groups] = await Promise.all([chrome.tabs.query({}), chrome.tabGroups.query({})]);
    for (const g of groups) lastGroupTitles.set(g.id, g.title || '');
    for (const t of tabs) {
      const title = t.groupId !== NONE ? (lastGroupTitles.get(t.groupId) || '') : '未分组';
      tabGroupCache.set(t.id, { groupId: t.groupId, title });
    }
  } catch {}
}
syncTabGroupCache();

// ---- C2：每窗口最近看过的页面（storage.session，每窗口 6 条） ----
let recentChain = Promise.resolve();
async function getWindowRecent(windowId) {
  const { recentByWindow = {} } = await chrome.storage.session.get('recentByWindow');
  const list = Array.isArray(recentByWindow[String(windowId)]) ? recentByWindow[String(windowId)] : [];
  return list.slice(0, 6).map(({ title, host, group }) => ({ title, host, group }));
}
function pushWindowRecent(windowId, item) {
  const job = recentChain.then(async () => {
    const { recentByWindow = {} } = await chrome.storage.session.get('recentByWindow');
    const key = String(windowId);
    const nextList = updateRecentList(recentByWindow[key], item, { limit: 6 });
    recentByWindow[key] = nextList;
    const keys = Object.keys(recentByWindow);
    if (keys.length > RECENT_WINDOWS_MAX) {
      for (const k of keys.slice(0, keys.length - RECENT_WINDOWS_MAX)) delete recentByWindow[k];
    }
    await chrome.storage.session.set({ recentByWindow });
  });
  recentChain = job.catch(() => {});
  return job;
}

// ---- C3：无来源组登录页「等跳转」集合（storage.session，最多 50 个，30 分钟过期） ----
async function getWaitRedirectMap() {
  const { waitingAuthRedirect = {} } = await chrome.storage.session.get('waitingAuthRedirect');
  return pruneWaitRedirectMap(waitingAuthRedirect, { now: Date.now() });
}
async function setWaitRedirectMap(mutator) {
  const map = await getWaitRedirectMap();
  mutator(map);
  const pruned = pruneWaitRedirectMap(map, { now: Date.now() });
  await chrome.storage.session.set({ waitingAuthRedirect: pruned });
}

// ---- 新标签登记（service worker 会被回收，放在 storage.session 里） ----
async function pendingMap() {
  const { pending = {} } = await chrome.storage.session.get('pending');
  return pending;
}
async function setPending(mutator) {
  const pending = await pendingMap();
  mutator(pending);
  const now = Date.now();
  for (const [id, at] of Object.entries(pending)) if (now - at > PENDING_TTL_MS) delete pending[id];
  await chrome.storage.session.set({ pending });
}

// ---- 用户手动拖动暂停排序（10 分钟，存在 storage.session） ----
async function getPausedMap() {
  const { orderPausedUntil = {} } = await chrome.storage.session.get('orderPausedUntil');
  const now = Date.now();
  const clean = {};
  for (const [wid, until] of Object.entries(orderPausedUntil)) {
    if (Number(until) > now) clean[wid] = Number(until);
  }
  return clean;
}
async function pauseWindowOrder(windowId) {
  const map = await getPausedMap();
  map[String(windowId)] = Date.now() + USER_DRAG_PAUSE_MS;
  await chrome.storage.session.set({ orderPausedUntil: map });
}
async function isWindowPaused(windowId) {
  const map = await getPausedMap();
  return (map[String(windowId)] || 0) > Date.now();
}

// ---- handleNew 判定不分组的散标签（供对话标签迟到归组使用，不碰用户手动拖出组的标签） ----
async function getLeftLoose() {
  const { leftLoose = {} } = await chrome.storage.session.get('leftLoose');
  return leftLoose;
}
async function setLeftLoose(mutator) {
  const map = await getLeftLoose();
  mutator(map);
  const entries = Object.entries(map);
  if (entries.length > LEFT_LOOSE_MAX) {
    entries.sort((a, b) => (b[1]?.at || 0) - (a[1]?.at || 0));
    await chrome.storage.session.set({ leftLoose: Object.fromEntries(entries.slice(0, LEFT_LOOSE_MAX)) });
    return;
  }
  await chrome.storage.session.set({ leftLoose: map });
}
async function getLateAskedMap() {
  const { leftLooseAsked = {} } = await chrome.storage.session.get('leftLooseAsked');
  const now = Date.now();
  const clean = {};
  for (const [url, at] of Object.entries(leftLooseAsked)) {
    if (now - Number(at) < LATE_CONV_COOLDOWN_MS) clean[url] = Number(at);
  }
  return clean;
}

let logChain = Promise.resolve();
function addLog(entry) {
  const job = logChain.then(async () => {
    const { log = [] } = await chrome.storage.local.get('log');
    log.unshift({ at: Date.now(), ...entry });
    await chrome.storage.local.set({ log: log.slice(0, LOG_LIMIT) });
  });
  logChain = job.catch(() => {});
  return job;
}

// 所有改动标签组的操作串行执行，避免几个标签同时开时重复建同名组。
// 同时守住焦点：挪之前记下这个窗口正在看的标签，挪完如果变了就切回去（不抢窗口焦点）。
let moveChain = Promise.resolve();
async function activeTab(windowId) {
  try { return (await chrome.tabs.query({ windowId, active: true }))[0] || null; } catch { return null; }
}
async function restoreFocus(windowId, before) {
  if (!before) return;
  const now = await activeTab(windowId);
  try {
    const tab = await chrome.tabs.get(before.id);
    if (tab.windowId !== windowId) return;
    if (!now || now.id !== before.id) await chrome.tabs.update(before.id, { active: true });
    if (tab.groupId !== NONE) {
      const g = await chrome.tabGroups.get(tab.groupId);
      if (g.collapsed) await chrome.tabGroups.update(g.id, { collapsed: false });
    }
  } catch {}
}
function serial(fn, windowId) {
  const job = moveChain.then(async () => {
    const before = windowId == null ? null : await activeTab(windowId);
    try { return await fn(); } finally { await restoreFocus(windowId, before); }
  });
  moveChain = job.catch(() => {});
  return job;
}

// ---- 窗口快照 ----
// targetId：新开的这个标签即使被浏览器自动塞进了来源标签的组，也算可移动。
async function windowContext(windowId, targetId) {
  const [tabs, groups, corrections, recent] = await Promise.all([
    chrome.tabs.query({ windowId }),
    chrome.tabGroups.query({ windowId }),
    getCorrections(40),
    getWindowRecent(windowId)
  ]);
  for (const g of groups) lastGroupTitles.set(g.id, g.title || '');
  for (const t of tabs) {
    const title = t.groupId !== NONE ? (lastGroupTitles.get(t.groupId) || '') : '未分组';
    tabGroupCache.set(t.id, { groupId: t.groupId, title });
  }
  const named = groups.filter(g => g.title && g.title !== LOCAL_GROUP);
  const groupById = new Map(named.map(g => [g.id, g]));
  const tabById = new Map(tabs.map(t => [t.id, t]));
  const groupInfo = named.map(g => ({
    title: g.title, color: g.color,
    tabs: tabs.filter(t => t.groupId === g.id && t.id !== targetId).map(t => (t.title || '').slice(0, 60))
  }));
  const movable = tabs.filter(t => !t.pinned && !isSkippable(t.url, t.title) && !isLocal(t.url) &&
    (t.groupId === NONE || t.id === targetId));
  return {
    groups: groupInfo,
    tabs: movable.map(t => {
      const opener = t.openerTabId != null ? tabById.get(t.openerTabId) : null;
      const openerGroup = opener && opener.groupId !== NONE ? groupById.get(opener.groupId)?.title || '' : '';
      return {
        id: t.id,
        title: (t.title || '').slice(0, 100),
        url: (t.url || '').slice(0, 200),
        ...(openerGroup ? { openerGroup } : {})
      };
    }),
    ...(corrections.length ? { corrections } : {}),
    ...(recent.length ? { recent } : {})
  };
}

async function askArrange(payload, timeoutMs) {
  try {
    const res = await fetch(`${BASE}/arrange`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload), signal: AbortSignal.timeout(timeoutMs)
    });
    if (!res.ok) return { ok: false, reason: `后端 HTTP ${res.status}`, assignments: [] };
    return await res.json();
  } catch (err) {
    return { ok: false, reason: `后端连不上：${err.name === 'TimeoutError' ? '超时' : err.message}`, assignments: [] };
  }
}

async function askOrder(groups, timeoutMs = 5000) {
  try {
    const res = await fetch(`${BASE}/order`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ groups }), signal: AbortSignal.timeout(timeoutMs)
    });
    if (!res.ok) return { ok: false, reason: `后端 HTTP ${res.status}` };
    const data = await res.json();
    if (!data?.ok || !data?.ranks) return { ok: false, reason: data?.reason || 'order 返回无效' };
    return data;
  } catch (err) {
    return { ok: false, reason: `后端连不上：${err.name === 'TimeoutError' ? '超时' : err.message}` };
  }
}

// 把一条分组结果落到浏览器上。只移动仍然没分组的标签（新标签 allowId 例外）。
async function applyAssignment(windowId, a, allowId) {
  const ids = [];
  for (const id of a.tabIds || []) {
    let tab;
    try { tab = await chrome.tabs.get(id); } catch { continue; }
    if (tab.windowId !== windowId || tab.pinned) continue;
    if (tab.groupId !== NONE && id !== allowId) continue;
    ids.push(id);
  }
  if (!ids.length) return { action: 'left', n: 0 };
  const existing = (await chrome.tabGroups.query({ windowId })).find(g => g.title === a.group);
  if (existing) {
    const toMove = [];
    for (const id of ids) if ((await chrome.tabs.get(id)).groupId !== existing.id) toMove.push(id);
    if (!toMove.length) return { action: 'already', n: 0 };
    markSelfTabMove(toMove);
    await chrome.tabs.group({ groupId: existing.id, tabIds: toMove });
    for (const id of toMove) tabGroupCache.set(id, { groupId: existing.id, title: existing.title });
    return { action: 'moved', n: toMove.length };
  }
  markSelfTabMove(ids);
  const groupId = await chrome.tabs.group({ tabIds: ids, createProperties: { windowId } });
  lastGroupTitles.set(groupId, a.group);
  await chrome.tabGroups.update(groupId, { title: a.group, color: a.color || 'blue' });
  for (const id of ids) tabGroupCache.set(id, { groupId, title: a.group });
  return { action: 'created', n: ids.length };
}

async function moveToLocal(tabIds, windowId) {
  markSelfTabMove(tabIds);
  const existing = (await chrome.tabGroups.query({ windowId })).find(g => g.title === LOCAL_GROUP);
  if (existing) {
    await chrome.tabs.group({ groupId: existing.id, tabIds });
    if (existing.color !== 'grey') await chrome.tabGroups.update(existing.id, { color: 'grey' });
    for (const id of tabIds) tabGroupCache.set(id, { groupId: existing.id, title: LOCAL_GROUP });
    return existing.id;
  }
  const groupId = await chrome.tabs.group({ tabIds, createProperties: { windowId } });
  lastGroupTitles.set(groupId, LOCAL_GROUP);
  await chrome.tabGroups.update(groupId, { title: LOCAL_GROUP, color: 'grey' });
  for (const id of tabIds) tabGroupCache.set(id, { groupId, title: LOCAL_GROUP });
  return groupId;
}

// 本地管理面板固定在最左边（固定标签之后）。
async function keepLocalLeftmost(windowId) {
  const group = (await chrome.tabGroups.query({ windowId })).find(g => g.title === LOCAL_GROUP);
  if (!group) return;
  const tabs = await chrome.tabs.query({ windowId });
  const pinned = tabs.filter(t => t.pinned).length;
  const first = tabs.find(t => !t.pinned);
  if (first && first.groupId === group.id) return;
  markSelfMove(windowId);
  await chrome.tabGroups.move(group.id, { index: pinned });
}

// 没分组的标签放到所有分组后面：排在某个分组前面的散标签挪到最后一个分组紧后面（保持原顺序）。
async function tidyLoose(windowId) {
  const tabs = (await chrome.tabs.query({ windowId })).sort((a, b) => a.index - b.index);
  const lastGrouped = Math.max(-1, ...tabs.filter(t => t.groupId !== NONE).map(t => t.index));
  const loose = tabs.filter(t => !t.pinned && t.groupId === NONE && t.index < lastGrouped).map(t => t.id);
  if (!loose.length) return 0;
  markSelfTabMove(loose);
  for (const id of loose.slice().reverse()) {
    const now = (await chrome.tabs.query({ windowId })).filter(t => t.groupId !== NONE);
    const last = Math.max(...now.map(t => t.index));
    await chrome.tabs.move(id, { index: last });
  }
  const sucked = [];
  for (const id of loose) { try { if ((await chrome.tabs.get(id)).groupId !== NONE) sucked.push(id); } catch {} }
  if (sucked.length) {
    markSelfTabMove(sucked);
    await chrome.tabs.ungroup(sucked);
  }
  return loose.length;
}

async function tidyWindow(windowId) {
  await tidyLoose(windowId);
  await keepLocalLeftmost(windowId);
}

// ---- 组按重要度排序 + C4 重复组合并与跟随项目改名（批量合并所有普通窗口成一次 order 请求） ----
async function orderWindows(targetWindowIds) {
  const paused = await getPausedMap();
  const now = Date.now();
  let windowIds = targetWindowIds;
  if (!windowIds) {
    const wins = await chrome.windows.getAll({ windowTypes: ['normal'] });
    windowIds = wins.map(w => w.id);
  }

  const snapshots = [];
  const uniqueGroups = new Map();
  for (const wid of windowIds) {
    if ((paused[String(wid)] || 0) > now) continue;
    let tabs, groups;
    try {
      [tabs, groups] = await Promise.all([chrome.tabs.query({ windowId: wid }), chrome.tabGroups.query({ windowId: wid })]);
    } catch { continue; }
    if (!groups.length) continue;
    snapshots.push({ windowId: wid, tabs, groups });
    const countByGroup = new Map();
    for (const t of tabs) {
      if (!t.pinned && t.groupId !== NONE) countByGroup.set(t.groupId, (countByGroup.get(t.groupId) || 0) + 1);
    }
    for (const g of groups) {
      const cnt = countByGroup.get(g.id) || 0;
      if (g.title && g.title !== LOCAL_GROUP) {
        const prev = uniqueGroups.get(g.title);
        if (!prev || cnt > prev.count) uniqueGroups.set(g.title, { title: g.title, color: g.color, count: cnt });
      }
      lastGroupTitles.set(g.id, g.title || '');
    }
  }
  if (!snapshots.length) return { ok: true, movedWindows: 0 };

  let ranks = {};
  let mergeList = [];
  let renameList = [];
  if (uniqueGroups.size > 0) {
    const r = await askOrder([...uniqueGroups.values()]);
    if (!r.ok) return { ok: false, reason: r.reason, movedWindows: 0 }; // 后端失败绝不合并、不改名、不挪动
    ranks = r.ranks || {};
    mergeList = Array.isArray(r.merge) ? r.merge : [];
    renameList = Array.isArray(r.rename) ? r.rename : [];
  }

  let movedWindows = 0;
  for (const snap of snapshots) {
    const preMaint = planWindowMergesAndRenames(snap.groups, snap.tabs, { merge: mergeList, rename: renameList });
    const prePlan = planGroupMoves(snap.groups, snap.tabs, ranks);
    if (!preMaint.merges.length && !preMaint.renames.length && !prePlan.needsMove) continue; // 完全无需改动：零写 API

    const outcome = await serial(async () => {
      if (await isWindowPaused(snap.windowId)) return { movedCount: 0, mergedLogs: [], renamedLogs: [] };
      let tabs, groups;
      try {
        [tabs, groups] = await Promise.all([
          chrome.tabs.query({ windowId: snap.windowId }),
          chrome.tabGroups.query({ windowId: snap.windowId })
        ]);
      } catch { return { movedCount: 0, mergedLogs: [], renamedLogs: [] }; }

      const mergedLogs = [];
      const renamedLogs = [];
      const maint = planWindowMergesAndRenames(groups, tabs, { merge: mergeList, rename: renameList });

      // C4-1：同窗口内合并重复组
      for (const m of maint.merges) {
        try {
          markSelfMove(snap.windowId);
          markSelfTabMove(m.tabIds);
          await chrome.tabs.group({ groupId: m.intoGroupId, tabIds: m.tabIds });
          for (const id of m.tabIds) tabGroupCache.set(id, { groupId: m.intoGroupId, title: m.intoTitle });
          mergedLogs.push(m);
        } catch (err) {
          if (isDraggingError(err)) return { movedCount: 0, mergedLogs, renamedLogs };
        }
      }

      // C4-2：跟随 SG 项目简称改名（不触发排序暂停，也不触发 onUpdated 二次防抖）
      for (const rn of maint.renames) {
        try {
          lastGroupTitles.set(rn.groupId, rn.to);
          markSelfMove(snap.windowId);
          await chrome.tabGroups.update(rn.groupId, { title: rn.to });
          for (const t of tabs) {
            if (t.groupId === rn.groupId) tabGroupCache.set(t.id, { groupId: rn.groupId, title: rn.to });
          }
          renamedLogs.push(rn);
        } catch (err) {
          if (isDraggingError(err)) return { movedCount: 0, mergedLogs, renamedLogs };
        }
      }

      if (mergedLogs.length || renamedLogs.length) {
        try {
          [tabs, groups] = await Promise.all([
            chrome.tabs.query({ windowId: snap.windowId }),
            chrome.tabGroups.query({ windowId: snap.windowId })
          ]);
        } catch { return { movedCount: 0, mergedLogs, renamedLogs }; }
      }

      const plan = planGroupMoves(groups, tabs, ranks);
      if (!plan.needsMove) return { movedCount: 0, mergedLogs, renamedLogs };
      let applied = 0;
      for (const m of plan.moves) {
        try {
          markSelfMove(snap.windowId);
          await chrome.tabGroups.move(m.groupId, { index: m.index });
          applied += 1;
        } catch (err) {
          if (isDraggingError(err)) return { movedCount: applied ? plan.targetOrder.length : 0, mergedLogs, renamedLogs };
          throw err;
        }
      }
      if (applied > 0) {
        markSelfMove(snap.windowId);
        await tidyLoose(snap.windowId).catch(err => { if (!isDraggingError(err)) throw err; });
      }
      return { movedCount: applied > 0 ? plan.targetOrder.length : 0, mergedLogs, renamedLogs };
    }, snap.windowId).catch(err => {
      if (isDraggingError(err)) return { movedCount: 0, mergedLogs: [], renamedLogs: [] };
      return { movedCount: 0, mergedLogs: [], renamedLogs: [] };
    });

    for (const m of outcome.mergedLogs) {
      await addLog({
        title: `合并重复组：${m.fromTitle} → ${m.intoTitle}`,
        trigger: 'order',
        group: m.intoTitle,
        color: m.intoColor,
        action: 'moved',
        via: 'rule',
        reason: `${m.tabIds.length} 个标签`
      });
    }
    for (const rn of outcome.renamedLogs) {
      await addLog({
        title: `跟随项目改名：${rn.from} → ${rn.to}`,
        trigger: 'order',
        group: rn.to,
        color: rn.color,
        action: 'moved',
        via: 'rule'
      });
    }
    if (outcome.movedCount > 0) {
      movedWindows += 1;
      await addLog({ title: `按重要度重排 ${outcome.movedCount} 个组`, trigger: 'order', action: 'moved', via: 'rule' });
    }
  }
  return { ok: true, movedWindows };
}

async function orderGroups(windowId) {
  return orderWindows(windowId == null ? undefined : [windowId]);
}

function scheduleOrder(windowId) {
  const key = windowId == null ? 'all' : windowId;
  const old = orderTimers.get(key);
  if (old) clearTimeout(old);
  orderTimers.set(key, setTimeout(async () => {
    orderTimers.delete(key);
    try {
      if (!(await getSettings()).enabled) return;
      await orderGroups(windowId);
    } catch {}
  }, ORDER_DEBOUNCE_MS));
}

// ---- 对话标签迟到的归组（只走 SG 直接认，绝不调模型） ----
async function retryLateConversationTabs() {
  const looseMap = await getLeftLoose();
  const ids = Object.keys(looseMap);
  if (!ids.length) return 0;

  const askedMap = await getLateAskedMap();
  const now = Date.now();
  const byWindow = new Map();
  const staleIds = [];
  let picked = 0;

  for (const idStr of ids) {
    const id = Number(idStr);
    let tab;
    try { tab = await chrome.tabs.get(id); } catch { staleIds.push(idStr); continue; }
    if (!tab || tab.pinned || tab.groupId !== NONE) { staleIds.push(idStr); continue; }
    if (!isConversationUrl(tab.url)) continue;
    if ((now - (askedMap[tab.url] || 0)) < LATE_CONV_COOLDOWN_MS) continue;
    if (picked >= LATE_CONV_MAX_BATCH) break;
    if (!byWindow.has(tab.windowId)) byWindow.set(tab.windowId, []);
    byWindow.get(tab.windowId).push(tab);
    picked += 1;
  }

  if (staleIds.length) {
    await setLeftLoose(m => { for (const k of staleIds) delete m[k]; });
  }
  if (!picked) return 0;

  let groupedTotal = 0;
  const newlyAsked = { ...askedMap };
  const groupedIds = [];

  for (const [windowId, tabs] of byWindow.entries()) {
    const ctx = await windowContext(windowId);
    const wantedIds = new Set(tabs.map(t => t.id));
    const filteredTabs = ctx.tabs.filter(t => wantedIds.has(t.id));
    if (!filteredTabs.length) continue;
    for (const t of tabs) newlyAsked[t.url] = now;

    const r = await askArrange({ mode: 'window', noModel: true, groups: ctx.groups, tabs: filteredTabs }, 15000);
    if (!r.ok || !r.assignments?.length) continue;

    for (const a of r.assignments) {
      try {
        const done = await serial(async () => {
          const res = await applyAssignment(windowId, a);
          await tidyWindow(windowId);
          return res;
        }, windowId);
        if (done.n > 0) {
          groupedTotal += done.n;
          for (const tid of a.tabIds || []) groupedIds.push(String(tid));
          await addLog({
            title: (a.titles || []).slice(0, 3).join(' / ').slice(0, 80),
            trigger: 'late-sg',
            group: a.group,
            color: a.color,
            action: done.action,
            via: 'rule',
            reason: 'SG 迟到识别'
          });
        }
      } catch {}
    }
  }

  await chrome.storage.session.set({ leftLooseAsked: newlyAsked });
  if (groupedIds.length) {
    await setLeftLoose(m => { for (const k of groupedIds) delete m[k]; });
  }
  return groupedTotal;
}

// 等到「打开网页满 10 秒」；期间用户自己把它拖进了别的组就不再动它。
async function waitBeforeMove(tab, startedAt) {
  const since = openedAt.get(tab.id) || startedAt;
  openedAt.delete(tab.id);
  const wait = since + NEW_TAB_DELAY_MS - Date.now();
  if (wait > 0) await sleep(wait);
  try {
    const cur = await chrome.tabs.get(tab.id);
    return cur.groupId === tab.groupId ? cur : null;
  } catch { return null; }
}

// ---- 新开的标签 ----
async function handleNew(tab) {
  const startedAt = Date.now();
  const base = { title: (tab.title || '').slice(0, 80), host: hostOf(tab.url || ''), trigger: 'new' };
  if (isLocal(tab.url)) {
    try {
      const cur = await waitBeforeMove(tab, startedAt);
      if (!cur) return addLog({ ...base, action: 'left', via: 'rule', reason: '已关掉或你已手动挪过' });
      await serial(async () => {
        await moveToLocal([tab.id], cur.windowId);
        await tidyWindow(cur.windowId);
      }, cur.windowId);
      scheduleOrder(cur.windowId);
      return addLog({ ...base, group: LOCAL_GROUP, action: 'moved', via: 'rule' });
    } catch (err) {
      return addLog({ ...base, action: 'failed', via: 'error', reason: `移动失败：${err.message}` });
    }
  }
  // 先等满 10 秒再问 AI：这时标题已经出来了（之前先问再等，AI 常只看到 mail.example.edu 这种网址当标题）
  const waited = await waitBeforeMove(tab, startedAt);
  if (!waited) return addLog({ ...base, action: 'left', via: 'rule', reason: '已关掉或你已手动挪过' });
  base.title = (waited.title || base.title).slice(0, 80);
  base.host = hostOf(waited.url || '') || base.host;
  const ctx = await windowContext(waited.windowId, tab.id);
  const r = await askArrange({ mode: 'one', target: tab.id, ...ctx, instructions: { standing: await standingRules() } }, 60000);
  const a = (r.assignments || [])[0];
  if (!r.ok) return addLog({ ...base, action: 'left', via: 'error', reason: r.reason });
  // AI 思考期间用户又把它拖走/关掉了 → 不动
  let cur;
  try { cur = await chrome.tabs.get(tab.id); } catch { cur = null; }
  if (!cur || cur.groupId !== waited.groupId) return addLog({ ...base, action: 'left', via: (r.via === 'sg' || r.via === 'rule') ? 'rule' : 'ai', reason: '已关掉或你已手动挪过' });

  // C3：没有来源组的登录/验证页 → 记进「等跳转」集合，之后跳到非登录页时再判一次（只一次）
  if (!a && (r.authWaitRedirect || isAuthOrInterstitialUrl(cur.url))) {
    await setWaitRedirectMap(m => { m[String(tab.id)] = { at: Date.now(), url: (cur.url || '').slice(0, 200) }; });
    return addLog({ ...base, action: 'left', via: 'rule', reason: '登录页等待跳转' });
  }

  if (!a) {
    // 不用分组：从（浏览器自动塞进的）来源组里拿出来，放到最后面，并记入 leftLoose 供对话迟到归组
    try {
      await serial(async () => {
        if (cur.groupId !== NONE) {
          markSelfTabMove(tab.id);
          await chrome.tabs.ungroup(tab.id);
        }
        markSelfTabMove(tab.id);
        await chrome.tabs.move(tab.id, { index: -1 });
        if ((await chrome.tabs.get(tab.id)).groupId !== NONE) {
          markSelfTabMove(tab.id);
          await chrome.tabs.ungroup(tab.id);
        }
        tabGroupCache.set(tab.id, { groupId: NONE, title: '未分组' });
        await tidyWindow(cur.windowId);
      }, cur.windowId);
      await setLeftLoose(m => { m[String(tab.id)] = { url: cur.url || tab.url || '', at: Date.now() }; });
      scheduleOrder(cur.windowId);
      return addLog({ ...base, action: 'left', via: (r.via === 'sg' || r.via === 'rule') ? 'rule' : 'ai', reason: 'AI 判断不用分组，放到最后面' });
    } catch (err) {
      return addLog({ ...base, action: 'failed', via: 'error', reason: `移动失败：${err.message}` });
    }
  }
  try {
    const done = await serial(async () => {
      const res = await applyAssignment(cur.windowId, a, tab.id);
      await tidyWindow(cur.windowId);
      return res;
    }, cur.windowId);
    await setLeftLoose(m => { delete m[String(tab.id)]; });
    await setWaitRedirectMap(m => { delete m[String(tab.id)]; });
    scheduleOrder(cur.windowId);
    const others = (a.tabIds || []).filter(id => id !== tab.id).length;
    const viaLabel = (r.via === 'sg' || r.via === 'rule') ? 'rule' : 'ai';
    const baseReason = r.via === 'sg' ? 'SG 直接认' : (r.via === 'rule' && r.reason ? r.reason : '');
    const extraReason = others ? `连同 ${others} 个没分组的标签一起` : '';
    return addLog({
      ...base,
      group: a.group,
      color: a.color,
      action: done.action,
      via: viaLabel,
      reason: [baseReason, extraReason].filter(Boolean).join('，') || undefined
    });
  } catch (err) {
    return addLog({ ...base, group: a.group, action: 'failed', via: 'error', reason: `移动失败：${err.message}` });
  }
}

// ---- 弹窗里的「整理当前窗口」：一次把整个窗口没分组的标签交给后端 ----
async function sortWindow(windowId, now = '') {
  const tabs = await chrome.tabs.query({ windowId, pinned: false });
  const loose = tabs.filter(t => t.groupId === NONE && !isSkippable(t.url, t.title));
  const local = loose.filter(t => isLocal(t.url)).map(t => t.id);
  let moved = 0;
  if (local.length) {
    await serial(() => moveToLocal(local, windowId), windowId);
    moved += local.length;
    await addLog({ title: `本地页面 ${local.length} 个`, trigger: 'manual', group: LOCAL_GROUP, action: 'moved', via: 'rule' });
  }
  const ctx = await windowContext(windowId);
  let reason;
  if (ctx.tabs.length) {
    const r = await askArrange({ mode: 'window', ...ctx, instructions: { standing: await standingRules(), now } }, 90000);
    if (!r.ok) reason = r.reason;
    const viaLabel = (r.via === 'sg' || r.via === 'rule') ? 'rule' : 'ai';
    for (const a of r.assignments || []) {
      try {
        const done = await serial(() => applyAssignment(windowId, a), windowId);
        moved += done.n;
        await addLog({ title: (a.titles || []).slice(0, 3).join(' / ').slice(0, 80), trigger: 'manual',
          group: a.group, color: a.color, action: done.action, via: viaLabel, reason: `${a.tabIds.length} 个标签` });
      } catch (err) {
        await addLog({ title: a.group, trigger: 'manual', action: 'failed', via: 'error', reason: `移动失败：${err.message}` });
      }
    }
    if (!r.ok) await addLog({ title: '整理当前窗口', trigger: 'manual', action: 'left', via: 'error', reason: r.reason });
  }
  await serial(() => tidyWindow(windowId), windowId);
  scheduleOrder(windowId);
  return { total: local.length + ctx.tabs.length, moved, error: reason };
}

// ---- 全部重新分组：拆掉所有旧组（本地管理面板除外）再让 AI 从头分 ----
async function regroupWindow(windowId, now, trigger) {
  const [tabs, corrections, recent] = await Promise.all([
    chrome.tabs.query({ windowId, pinned: false }),
    getCorrections(40),
    getWindowRecent(windowId)
  ]);
  const movable = tabs.filter(t => !isSkippable(t.url, t.title) && !isLocal(t.url));
  let r = { ok: true, assignments: [] };
  if (movable.length) {
    r = await askArrange({
      mode: 'window',
      groups: [],
      instructions: { standing: await standingRules(), now },
      ...(corrections.length ? { corrections } : {}),
      ...(recent.length ? { recent } : {}),
      tabs: movable.map(t => ({ id: t.id, title: (t.title || '').slice(0, 100), url: (t.url || '').slice(0, 200) }))
    }, 90000);
    if (!r.ok) {
      await addLog({ title: '全部重新分组', trigger, action: 'left', via: 'error', reason: `没动：${r.reason}` });
      return { total: movable.length, moved: 0, groups: 0, error: r.reason };
    }
  }
  const res = await serial(async () => {
    const nowTabs = await chrome.tabs.query({ windowId, pinned: false });
    const lg = (await chrome.tabGroups.query({ windowId })).find(g => g.title === LOCAL_GROUP);
    const old = nowTabs.filter(t => t.groupId !== NONE && (!lg || t.groupId !== lg.id)).map(t => t.id);
    if (old.length) {
      markSelfTabMove(old);
      await chrome.tabs.ungroup(old);
      for (const id of old) tabGroupCache.set(id, { groupId: NONE, title: '未分组' });
    }
    const localNow = nowTabs.filter(t => isLocal(t.url) && (!lg || t.groupId !== lg.id)).map(t => t.id);
    if (localNow.length) await moveToLocal(localNow, windowId);
    let moved = 0;
    const viaLabel = (r.via === 'sg' || r.via === 'rule') ? 'rule' : 'ai';
    for (const a of r.assignments) {
      try {
        const done = await applyAssignment(windowId, a);
        moved += done.n;
        await addLog({ title: (a.titles || []).slice(0, 3).join(' / ').slice(0, 80), trigger, group: a.group,
          color: a.color, action: done.action, via: viaLabel, reason: `${a.tabIds.length} 个标签` });
      } catch (err) {
        await addLog({ title: a.group, trigger, action: 'failed', via: 'error', reason: `移动失败：${err.message}` });
      }
    }
    await tidyWindow(windowId);
    return { total: movable.length, moved, groups: r.assignments.length };
  }, windowId);
  scheduleOrder(windowId);
  return res;
}

async function regroupAll(now = '', trigger = 'regroup') {
  const wins = await chrome.windows.getAll({ windowTypes: ['normal'] });
  const results = await Promise.all(wins.map(w => regroupWindow(w.id, now, trigger)));
  const sum = results.reduce((s, x) => ({ total: s.total + x.total, moved: s.moved + x.moved, groups: s.groups + x.groups }), { total: 0, moved: 0, groups: 0 });
  const errors = results.map(x => x.error).filter(Boolean);
  return { ...sum, windows: wins.length, error: errors.length === results.length && errors.length ? errors[0] : undefined,
    partial: errors.length && errors.length < results.length ? `${errors.length} 个窗口没动：${errors[0]}` : undefined };
}

// ---- 一次性迁移：只拆掉 order 接口判为按网站命名的组，拆完对该窗口跑 sortWindow ----
async function migrateSiteGroups(instruction = '') {
  const wins = await chrome.windows.getAll({ windowTypes: ['normal'] });
  const uniqueGroups = new Map();
  const winGroups = [];
  for (const w of wins) {
    const groups = await chrome.tabGroups.query({ windowId: w.id });
    winGroups.push({ windowId: w.id, groups });
    for (const g of groups) {
      if (g.title && g.title !== LOCAL_GROUP && !uniqueGroups.has(g.title)) {
        uniqueGroups.set(g.title, { title: g.title, color: g.color });
      }
    }
  }
  if (!uniqueGroups.size) return { windows: wins.length, dissolved: 0, moved: 0 };
  const ord = await askOrder([...uniqueGroups.values()]);
  if (!ord.ok) return { windows: wins.length, dissolved: 0, moved: 0, error: ord.reason };
  const badSet = new Set(Array.isArray(ord.bad) ? ord.bad : []);
  if (!badSet.size) {
    // 没有要拆的组也立刻排一次序，不用等 3 分钟的闹钟
    await orderWindows().catch(() => {});
    return { windows: wins.length, dissolved: 0, moved: 0 };
  }

  let dissolved = 0;
  let moved = 0;
  for (const { windowId, groups } of winGroups) {
    const badGroupIds = new Set(groups.filter(g => badSet.has(g.title)).map(g => g.id));
    if (!badGroupIds.size) continue;
    dissolved += badGroupIds.size;
    await serial(async () => {
      const tabs = await chrome.tabs.query({ windowId, pinned: false });
      const toUngroup = tabs.filter(t => badGroupIds.has(t.groupId)).map(t => t.id);
      if (toUngroup.length) {
        markSelfTabMove(toUngroup);
        await chrome.tabs.ungroup(toUngroup);
        for (const id of toUngroup) tabGroupCache.set(id, { groupId: NONE, title: '未分组' });
      }
    }, windowId);
    const sorted = await sortWindow(windowId, instruction);
    moved += sorted.moved || 0;
  }
  await orderWindows();
  return { windows: wins.length, dissolved, moved };
}

// ---- 定时闹钟初始化 ----
async function ensureOrderAlarm() {
  try {
    const existing = await chrome.alarms.get(ORDER_ALARM);
    if (!existing) await chrome.alarms.create(ORDER_ALARM, { periodInMinutes: ORDER_PERIOD_MIN });
  } catch {}
}
ensureOrderAlarm();

chrome.runtime.onStartup.addListener(() => {
  ensureOrderAlarm();
  syncTabGroupCache();
});

// 扩展更新后，如果包里的 regroup-request.json 是新的编号，就按 mode 执行迁移或全部重分。
chrome.runtime.onInstalled.addListener(async () => {
  await ensureOrderAlarm();
  await syncTabGroupCache();
  try {
    const req = await (await fetch(chrome.runtime.getURL('regroup-request.json'))).json();
    const { lastRegroupId } = await chrome.storage.local.get('lastRegroupId');
    if (!req?.id || req.id === lastRegroupId) return;
    await chrome.storage.local.set({ lastRegroupId: req.id });
    if (req.mode === 'site-groups') {
      const r = await migrateSiteGroups(req.instruction || '');
      await addLog({
        title: `迁移按网站命名的组（${r.windows} 个窗口）`,
        trigger: 'auto',
        action: r.error ? 'left' : (r.dissolved ? 'moved' : 'left'),
        via: r.error ? 'error' : 'rule',
        reason: r.error || (r.dissolved ? `拆掉 ${r.dissolved} 个网站组，重分 ${r.moved} 个标签` : '没有需要拆的按网站命名的组')
      });
      return;
    }
    const r = await regroupAll(req.instruction || '', 'auto');
    await addLog({ title: `自动全部重新分组（${r.windows} 个窗口）`, trigger: 'auto', action: r.error ? 'left' : 'moved',
      via: r.error ? 'error' : 'ai', reason: r.error || `分成 ${r.groups} 组，移动 ${r.moved} 个` });
  } catch {}
});

// ---- 事件 ----
chrome.alarms.onAlarm.addListener(async alarm => {
  if (alarm?.name !== ORDER_ALARM) return;
  if (!(await getSettings()).enabled) return;
  try { await retryLateConversationTabs(); } catch {}
  try { await orderWindows(); } catch {}
});

chrome.tabGroups.onUpdated.addListener(group => {
  const prev = lastGroupTitles.get(group.id);
  const next = group.title || '';
  if (prev === next) return;
  lastGroupTitles.set(group.id, next);
  // 用户给已有名字的组改名（自己改名前会先更新 lastGroupTitles，走不到这里）
  if ((prev || openRenames.has(group.id)) && prev !== LOCAL_GROUP && next !== LOCAL_GROUP) {
    noteMove(openRenames, group.id, { from: prev || '', to: next, windowId: group.windowId }, Date.now());
    scheduleSettle();
  }
  for (const [tid, info] of tabGroupCache.entries()) {
    if (info.groupId === group.id) info.title = next;
  }
  if (next) scheduleOrder(group.windowId);
});

chrome.tabGroups.onMoved.addListener(async group => {
  if (Date.now() < (selfMovingUntil.get(group.windowId) || 0)) return;
  await pauseWindowOrder(group.windowId).catch(() => {});
});

chrome.tabGroups.onRemoved.addListener(group => {
  lastGroupTitles.delete(group.id);
});

// C2：记录窗口内最近看过的页面（事件驱动，每窗口 6 条）
chrome.tabs.onActivated.addListener(async ({ tabId, windowId }) => {
  try {
    const tab = await chrome.tabs.get(tabId);
    if (!tab || isSkippable(tab.url, tab.title) || isLocal(tab.url)) return;
    let groupTitle = '';
    if (tab.groupId !== NONE) {
      groupTitle = lastGroupTitles.get(tab.groupId) || '';
      if (!groupTitle) {
        try {
          const g = await chrome.tabGroups.get(tab.groupId);
          groupTitle = g?.title || '';
          if (groupTitle) lastGroupTitles.set(tab.groupId, groupTitle);
        } catch {}
      }
      if (groupTitle === LOCAL_GROUP) groupTitle = '';
    }
    tabGroupCache.set(tabId, { groupId: tab.groupId, title: tab.groupId === NONE ? '未分组' : (groupTitle || '') });
    pushWindowRecent(windowId, {
      tabId,
      title: tab.title || '',
      host: hostOf(tab.url || ''),
      group: groupTitle
    });
  } catch {}
});

chrome.tabs.onCreated.addListener(async tab => {
  tabCreatedAt.set(tab.id, Date.now());
  const initTitle = tab.groupId !== NONE ? (lastGroupTitles.get(tab.groupId) || '') : '未分组';
  tabGroupCache.set(tab.id, { groupId: tab.groupId, title: initTitle });
  if (tab.pinned || !(await getSettings()).enabled) return;
  await setPending(p => { p[tab.id] = Date.now(); });
});

chrome.tabs.onUpdated.addListener(async (tabId, info, tab) => {
  // C1：监听用户手动把标签移出/移入某个组，记录口味纠正，且不再自动挪这个标签
  if (Object.prototype.hasOwnProperty.call(info, 'groupId')) {
    const prev = tabGroupCache.get(tabId);
    const prevGroupId = prev ? prev.groupId : NONE;
    const prevTitle = prevGroupId === NONE ? '未分组' : (lastGroupTitles.get(prevGroupId) || prev?.title || '');
    const newGroupId = info.groupId;
    let newTitle = '未分组';
    if (newGroupId !== NONE) {
      newTitle = lastGroupTitles.get(newGroupId) || '';
      if (!newTitle) {
        try {
          const g = await chrome.tabGroups.get(newGroupId);
          newTitle = g?.title || '';
          if (newTitle) lastGroupTitles.set(newGroupId, newTitle);
        } catch {}
      }
    }
    tabGroupCache.set(tabId, { groupId: newGroupId, title: newTitle });

    const isSelf = Date.now() < (selfTabMovingUntil.get(tabId) || 0) ||
      Date.now() < (selfMovingUntil.get(tab.windowId) || 0) || // 扩展自己给组排队时，旁边的散标签可能被浏览器带进组，不是用户拖的
      Date.now() - (tabCreatedAt.get(tabId) || 0) < NEW_TAB_AUTO_GROUP_MS;
    if (!isSelf && prevGroupId !== newGroupId) {
      // 用户手动挪过：从 leftLoose 和 waitingAuthRedirect 移除，保证以后不再自动挪它
      setLeftLoose(m => { delete m[String(tabId)]; }).catch(() => {});
      setWaitRedirectMap(m => { delete m[String(tabId)]; }).catch(() => {});
      if (prevTitle && newTitle && prevTitle !== newTitle && prevTitle !== LOCAL_GROUP && newTitle !== LOCAL_GROUP) {
        noteMove(openMoves, tabId, { from: prevTitle, to: newTitle, windowId: tab.windowId }, Date.now());
        scheduleSettle();
      }
    }
  }

  if (info.url && !openedAt.has(tabId) && !isSkippable(info.url, tab.title)) openedAt.set(tabId, Date.now());

  if (info.status === 'complete') {
    // 正常新标签流程
    const pending = await pendingMap();
    if (pending[tabId]) {
      if (isSkippable(tab.url, tab.title)) return; // 还在新标签页，等用户输网址
      await setPending(p => { delete p[tabId]; });
      if (!(await getSettings()).enabled) return;
      await handleNew(tab);
      return;
    }
  }

  // C3：等待跳转的登录页跳到了非登录页（含传统跳转与 SPA 路由跳转）→ 按新标签流程再判一次（只一次）
  if ((info.status === 'complete' || (info.url && tab.status === 'complete')) &&
      !isSkippable(tab.url, tab.title) && !isAuthOrInterstitialUrl(tab.url)) {
    const waiting = await getWaitRedirectMap();
    if (waiting[String(tabId)]) {
      await setWaitRedirectMap(m => { delete m[String(tabId)]; });
      if ((await getSettings()).enabled && tab.groupId === NONE && !tab.pinned) {
        await handleNew(tab);
      }
    }
  }
});

chrome.tabs.onRemoved.addListener(tabId => {
  openMoves.delete(tabId);
  openedAt.delete(tabId);
  tabGroupCache.delete(tabId);
  selfTabMovingUntil.delete(tabId);
  tabCreatedAt.delete(tabId);
  setPending(p => { delete p[tabId]; });
  setLeftLoose(m => { delete m[String(tabId)]; }).catch(() => {});
  setWaitRedirectMap(m => { delete m[String(tabId)]; }).catch(() => {});
});

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg?.type === 'sort-window') {
    sortWindow(msg.windowId, msg.instruction || '').then(reply, err => reply({ error: err.message }));
    return true;
  }
  if (msg?.type === 'regroup-all') {
    regroupAll(msg.instruction || '').then(reply, err => reply({ error: err.message }));
    return true;
  }
  return false;
});

// 免开窗自重载：改写 reload-token.txt 即可（通用版见 ../_shared/self-reload.js）
importScripts('self-reload.js');

// 后台开标签：Claude Code 发 artifact 时不抢焦点（见 bg-open.js）
importScripts('bg-open.js');

// 每天 11:00 打开统一入口的报告页
importScripts('hub-morning.js');

// 双击打开的报告换到统一入口，填的答案才存得下来
importScripts('report-open.js');
