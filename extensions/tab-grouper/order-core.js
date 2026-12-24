// 纯函数：标签组目标顺序计算、是否需要挪动、对话/登录页识别、纠正与最近访问管理、同窗口合并改名计划
// （供 background.js 通过 importScripts 和 Node 单测共用）
(function (root) {
  const LOCAL_GROUP = '本地管理面板';
  const DEFAULT_RANK = 300;
  const CORRECTION_MAX = 60;
  const CORRECTION_TTL_MS = 60 * 24 * 60 * 60 * 1000;
  const RECENT_LIMIT = 6;
  const WAIT_REDIRECT_MAX = 50;
  const WAIT_REDIRECT_TTL_MS = 30 * 60 * 1000;

  const AUTH_HOSTS = new Set([
    'accounts.google.com',
    'login.microsoftonline.com',
    'appleid.apple.com',
    'challenges.cloudflare.com'
  ]);
  const AUTH_PATH_RE = /(?:^|\/)(?:login|signin|sign-in|oauth2?|authorize|callback|sso|2fa|verify)(?:\/|$|\.)/i;
  const BLANK_OR_NEWTAB_RE = /^(?:about:blank|chrome:\/\/newtab|brave:\/\/newtab|edge:\/\/newtab)(?:\/|\?|#|$)/i;

  function clean(v) {
    return typeof v === 'string' ? v.trim() : '';
  }

  function sliceChars(text, n) {
    return Array.from(clean(text)).slice(0, n).join('');
  }

  function shortHostPath(rawUrl, maxChars = 80) {
    const s = clean(rawUrl);
    if (!s) return '';
    try {
      const u = new URL(s);
      return sliceChars(`${u.hostname}${u.pathname === '/' ? '' : u.pathname}`, maxChars);
    } catch {
      return sliceChars(s, maxChars);
    }
  }

  function normalizeGroupName(name) {
    const s = clean(name);
    if (!s) return '';
    let out = '';
    for (const ch of s) {
      const code = ch.charCodeAt(0);
      if (code === 0x3000) out += ' ';
      else if (code >= 0xff01 && code <= 0xff5e) out += String.fromCharCode(code - 0xfee0);
      else out += ch;
    }
    return out.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
  }

  function isConversationUrl(rawUrl) {
    if (typeof rawUrl !== 'string' || !rawUrl) return false;
    let u;
    try { u = new URL(rawUrl); } catch { return false; }
    const host = u.hostname.toLowerCase();
    if (host === 'chatgpt.com' || host === 'www.chatgpt.com' || host === 'chat.openai.com') {
      return /^(?:\/g\/[^/]+)?\/c\/[0-9a-f-]{8,64}(?:\/|$)/i.test(u.pathname);
    }
    if (host === 'claude.ai' || host === 'www.claude.ai') {
      return /^\/chat\/[0-9a-f-]{8,64}(?:\/|$)/i.test(u.pathname);
    }
    return false;
  }

  function isBlankOrNewtabUrl(rawUrl) {
    const s = clean(rawUrl);
    if (!s) return true;
    return BLANK_OR_NEWTAB_RE.test(s);
  }

  function isAuthOrInterstitialUrl(rawUrl) {
    const s = clean(rawUrl);
    if (!s) return true;
    if (BLANK_OR_NEWTAB_RE.test(s)) return true;
    let u;
    try { u = new URL(s); } catch { return false; }
    const host = u.hostname.toLowerCase();
    const pathname = u.pathname.toLowerCase();
    if (AUTH_HOSTS.has(host)) return true;
    if (host === 'github.com' && (pathname === '/login' || pathname.startsWith('/login/'))) return true;
    if (AUTH_PATH_RE.test(pathname)) return true;
    return false;
  }

  // ---- C1：用户手动纠正列表管理（最多 30 条，14 天过期，不记本地管理面板） ----
  function pruneCorrections(list, opts = {}) {
    const now = opts.now ?? Date.now();
    const maxItems = opts.maxItems ?? CORRECTION_MAX;
    const ttlMs = opts.ttlMs ?? CORRECTION_TTL_MS;
    const arr = Array.isArray(list) ? list : [];
    const valid = arr.filter(c => c && typeof c === 'object' && Number(c.at) > 0 && (now - Number(c.at)) <= ttlMs);
    valid.sort((a, b) => Number(b.at) - Number(a.at));
    return valid.slice(0, maxItems);
  }

  function recordCorrection(list, entry, opts = {}) {
    const now = opts.now ?? Date.now();
    const localGroup = opts.localGroup || LOCAL_GROUP;
    const from = clean(entry?.from) || '未分组';
    const to = clean(entry?.to) || '未分组';
    if (from === to) return pruneCorrections(list, opts);
    if (from === localGroup || to === localGroup) return pruneCorrections(list, opts);
    const item = {
      at: now,
      title: sliceChars(entry?.title || '', 60),
      url: shortHostPath(entry?.url || '', 80),
      from,
      to,
      ...(entry?.rename ? { rename: true } : {}),
      v: 2 // 12-24 起「落定才记」的记录；更早的混着关标签和路过的组，不再用
    };
    const next = [item, ...(Array.isArray(list) ? list : [])];
    return pruneCorrections(next, opts);
  }

  // 手动调整等它落定再记：拖动时路过的组不算；关标签时浏览器会先报一次「移出组」，也不算。
  // open：标签 id → { from, to, windowId, at }。note 记一次变化，take 取出已经停了 settleMs 的。
  function noteMove(open, id, move, now) {
    const cur = open.get(id);
    open.set(id, { from: cur ? cur.from : move.from, to: move.to, windowId: cur ? cur.windowId : move.windowId, at: now });
  }
  function takeSettled(open, now, settleMs) {
    const out = [];
    for (const [id, m] of [...open]) {
      if (now - m.at < settleMs) continue;
      open.delete(id);
      if (clean(m.from) !== clean(m.to)) out.push({ id, ...m });
    }
    return out;
  }

  // ---- C2：窗口内最近看过的页面（每窗口 6 条，去重同一标签） ----
  function updateRecentList(list, item, opts = {}) {
    const limit = opts.limit ?? RECENT_LIMIT;
    const title = sliceChars(item?.title || '', 60);
    const host = sliceChars(item?.host || '', 60);
    const group = clean(item?.group || '');
    const tabId = item?.tabId;
    if (!title && !host) return Array.isArray(list) ? list.slice(0, limit) : [];
    const prev = Array.isArray(list) ? list : [];
    const filtered = prev.filter(x => {
      if (!x) return false;
      if (tabId != null && x.tabId != null && x.tabId === tabId) return false;
      if (x.host === host && x.title === title) return false;
      return true;
    });
    const entry = { ...(tabId != null ? { tabId } : {}), title, host, group };
    return [entry, ...filtered].slice(0, limit);
  }

  // ---- C3：无来源组登录页「等跳转」集合（最多 50 个，30 分钟过期） ----
  function pruneWaitRedirectMap(map, opts = {}) {
    const now = opts.now ?? Date.now();
    const maxItems = opts.maxItems ?? WAIT_REDIRECT_MAX;
    const ttlMs = opts.ttlMs ?? WAIT_REDIRECT_TTL_MS;
    const entries = Object.entries(map && typeof map === 'object' ? map : {})
      .filter(([, v]) => v && Number(v.at) > 0 && (now - Number(v.at)) <= ttlMs);
    entries.sort((a, b) => Number(b[1].at) - Number(a[1].at));
    return Object.fromEntries(entries.slice(0, maxItems));
  }

  // ---- C4：单窗口内的合并与改名执行计划 ----
  function planWindowMergesAndRenames(groups, tabs, opts = {}) {
    const localGroup = opts.localGroup || LOCAL_GROUP;
    const backendMerge = Array.isArray(opts.merge) ? opts.merge : [];
    const backendRename = Array.isArray(opts.rename) ? opts.rename : [];
    const groupTabsMap = new Map(); // groupId -> tabIds[]
    for (const t of tabs || []) {
      if (t.pinned || t.groupId == null || t.groupId < 0) continue;
      if (!groupTabsMap.has(t.groupId)) groupTabsMap.set(t.groupId, []);
      groupTabsMap.get(t.groupId).push(t.id);
    }

    const active = (groups || [])
      .filter(g => g && g.title && g.title !== localGroup && (groupTabsMap.get(g.id)?.length || 0) > 0)
      .map(g => ({ id: g.id, title: g.title, color: g.color, tabIds: groupTabsMap.get(g.id).slice() }));

    const merges = [];
    const mergedGroupIds = new Set();

    // 1. 同窗口里规范化后完全同名的多个 groupId，合进标签多的那个
    const byNorm = new Map();
    for (const g of active) {
      const n = normalizeGroupName(g.title);
      if (!n) continue;
      if (!byNorm.has(n)) byNorm.set(n, []);
      byNorm.get(n).push(g);
    }
    for (const bucket of byNorm.values()) {
      if (bucket.length < 2) continue;
      bucket.sort((a, b) => b.tabIds.length - a.tabIds.length);
      const keep = bucket[0];
      for (let i = 1; i < bucket.length; i++) {
        const src = bucket[i];
        mergedGroupIds.add(src.id);
        merges.push({
          fromGroupId: src.id,
          fromTitle: src.title,
          intoGroupId: keep.id,
          intoTitle: keep.title,
          intoColor: keep.color,
          tabIds: src.tabIds.slice()
        });
      }
    }

    // 2. 后端返回的 { from, into }，仅当 from 和 into 都在本窗口里时执行
    const aliveByTitle = new Map();
    for (const g of active) {
      if (!mergedGroupIds.has(g.id) && !aliveByTitle.has(g.title)) aliveByTitle.set(g.title, g);
    }
    for (const m of backendMerge) {
      const fromTitle = clean(m?.from);
      const intoTitle = clean(m?.into);
      if (!fromTitle || !intoTitle || fromTitle === intoTitle) continue;
      if (fromTitle === localGroup || intoTitle === localGroup) continue;
      const src = aliveByTitle.get(fromTitle);
      const dst = aliveByTitle.get(intoTitle);
      if (!src || !dst || src.id === dst.id || mergedGroupIds.has(src.id) || mergedGroupIds.has(dst.id)) continue;
      mergedGroupIds.add(src.id);
      aliveByTitle.delete(fromTitle);
      merges.push({
        fromGroupId: src.id,
        fromTitle: src.title,
        intoGroupId: dst.id,
        intoTitle: dst.title,
        intoColor: dst.color,
        tabIds: src.tabIds.slice()
      });
    }

    // 3. 后端返回的 { from, to } 改名（不改将被合走的组，且目标名不与本窗口现有组冲突）
    const occupiedTitles = new Set([...aliveByTitle.keys()]);
    const renames = [];
    for (const r of backendRename) {
      const from = clean(r?.from);
      const to = clean(r?.to);
      if (!from || !to || from === to || from === localGroup || to === localGroup) continue;
      const target = aliveByTitle.get(from);
      if (!target || mergedGroupIds.has(target.id)) continue;
      if (occupiedTitles.has(to)) continue;
      occupiedTitles.delete(from);
      occupiedTitles.add(to);
      renames.push({ groupId: target.id, from, to, color: target.color });
    }

    return { merges, renames };
  }

  function computeTargetOrder(groups, tabs, ranks, opts = {}) {
    const localGroup = opts.localGroup || LOCAL_GROUP;
    const sortedTabs = (tabs || []).slice().sort((a, b) => a.index - b.index);
    const stats = new Map(); // groupId -> { minIndex, count }
    for (const t of sortedTabs) {
      if (t.pinned || t.groupId == null || t.groupId < 0) continue;
      const cur = stats.get(t.groupId);
      if (!cur) stats.set(t.groupId, { minIndex: t.index, count: 1 });
      else cur.count += 1;
    }

    const activeGroups = [];
    for (const g of groups || []) {
      const st = stats.get(g.id);
      if (!st || !st.count) continue;
      activeGroups.push({
        id: g.id,
        title: g.title || '',
        color: g.color || '',
        minIndex: st.minIndex,
        count: st.count
      });
    }

    activeGroups.sort((a, b) => a.minIndex - b.minIndex);
    const currentOrder = activeGroups.map((g, idx) => ({ ...g, origPos: idx }));

    const rankOf = g => {
      const v = ranks && Object.prototype.hasOwnProperty.call(ranks, g.title) ? ranks[g.title] : undefined;
      return typeof v === 'number' && Number.isFinite(v) ? v : DEFAULT_RANK;
    };

    const targetOrder = currentOrder.slice().sort((a, b) => {
      const aLocal = a.title === localGroup;
      const bLocal = b.title === localGroup;
      if (aLocal !== bLocal) return aLocal ? -1 : 1;
      const diff = rankOf(a) - rankOf(b);
      if (diff !== 0) return diff;
      return a.origPos - b.origPos;
    });

    return { currentOrder, targetOrder };
  }

  function planGroupMoves(groups, tabs, ranks, opts = {}) {
    const sortedTabs = (tabs || []).slice().sort((a, b) => a.index - b.index);
    const pinnedCount = sortedTabs.filter(t => t.pinned).length;
    const { currentOrder, targetOrder } = computeTargetOrder(groups, sortedTabs, ranks, opts);
    if (!targetOrder.length) {
      return { needsMove: false, pinnedCount, currentOrder, targetOrder, moves: [] };
    }

    // 从左往右模拟放置：每次只把目标组往左挪到 cursor，不会产生向右挪动时的索引偏移歧义
    let strip = sortedTabs.slice();
    let cursor = pinnedCount;
    const moves = [];
    for (const g of targetOrder) {
      const curPos = strip.findIndex(t => t.groupId === g.id);
      if (curPos === -1) continue;
      const groupTabs = strip.filter(t => t.groupId === g.id);
      if (curPos !== cursor) {
        moves.push({ groupId: g.id, title: g.title, index: cursor });
        const rest = strip.filter(t => t.groupId !== g.id);
        rest.splice(cursor, 0, ...groupTabs);
        strip = rest;
      }
      cursor += groupTabs.length;
    }

    return {
      needsMove: moves.length > 0,
      pinnedCount,
      currentOrder,
      targetOrder,
      moves
    };
  }

  const api = {
    LOCAL_GROUP,
    DEFAULT_RANK,
    CORRECTION_MAX,
    CORRECTION_TTL_MS,
    RECENT_LIMIT,
    WAIT_REDIRECT_MAX,
    WAIT_REDIRECT_TTL_MS,
    normalizeGroupName,
    shortHostPath,
    isConversationUrl,
    isBlankOrNewtabUrl,
    isAuthOrInterstitialUrl,
    pruneCorrections,
    recordCorrection,
    noteMove,
    takeSettled,
    updateRecentList,
    pruneWaitRedirectMap,
    planWindowMergesAndRenames,
    computeTargetOrder,
    planGroupMoves
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.TabOrderCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : self);
