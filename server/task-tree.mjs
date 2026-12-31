// 悬浮窗主任务用的任务树：和扩展主面板「没做完」视图同一套规则，只给一个任务下面的卡。
// 规则（与扩展 graph.js / graph-core.js 对齐）：
//   只留来源对话还开着的卡，以及用户自己建的卡；它们的上级一起留；
//   已验收的整枝不显示；问题/结论/下一步已解决的收起来只计数，下面没做完的接到最近一张还显示的卡上；
//   同一个任务下面只按做事顺序排，前置任务排在等它的任务前面。
import { nameUntitled, openWebTab } from './ui-reads.mjs';
import { dependencyRows } from './step-sync.mjs';

const OWN = new Set(['desktop', 'user', 'inbox']);
const WEIGHT = { extreme: 4, high: 3, medium: 2, low: 1 };
const typeOf = data => data.user?.type ?? data.type;
const isTask = data => ['Task', 'Project'].includes(typeOf(data));
const statusOf = data => data.user?.status || data.auto?.status || 'normal';
const settled = data => !isTask(data) && (data.user?.accepted === true || statusOf(data) === 'resolved');
const closed = data => isTask(data) && (data.user?.accepted === true || statusOf(data) === 'resolved');
const hidden = data => Boolean(data.user?.deleted || data.user?.mergedInto || data.auto?.mergedInto ||
  data.auto?.agentEmpty || data.auto?.replaced);
// 大类整理给的分类；他手动改过的以他为准。没分类的新卡跟着「直接推进」，排在后面。
export const laneOf = data => data.user?.lane || data.tidy?.lane || (data.tidy?.ask ? 'ask' : '');
const LANE_RANK = { push: 0, daily: 1, optional: 2, ask: 3 };
const orderOf = data => Number(data.user?.order ?? data.displayOrder ?? data.auto?.order) || 0;

// 悬浮窗问「这几张卡后来怎样了」：accepted 用户验收过，resolved AI 判定已解决，gone 删了或并走了，waiting 在等待，open 还没做完。
export function cardStates(store, ids) {
  return Object.fromEntries(ids.map(id => {
    const data = store.row('nodes', id)?.data;
    return [id, !data || hidden(data) ? 'gone' : data.user?.accepted === true ? 'accepted' :
      settled(data) || closed(data) ? 'resolved' : data.status === 'waiting' ? 'waiting' : 'open'];
  }));
}

/** 并走了的卡现在由哪张卡接着：{旧卡: 接手的卡}。接手的那张也没了就不给。 */
export function mergedInto(store, ids) {
  const found = {};
  for (const id of ids) {
    let at = id, data = store.row('nodes', id)?.data;
    for (let hops = 0; data && hops < 8; hops++) {
      const next = data.user?.mergedInto || data.auto?.mergedInto;
      if (!next) break;
      at = next; data = store.row('nodes', next)?.data;
    }
    if (at !== id && data && !hidden(data)) found[id] = { id: at, title: data.user?.title || data.auto?.title || data.title || '' };
  }
  return found;
}

/** 从 `starts` 往下，和主面板「没做完」同一条规则：哪些卡没被收掉（scope），其中哪些该显示（kept）。 */
export function openCards(store, starts, stopAt, tasksOnly = false) {
  const { nodes, children, savedRefs } = store.visibleTree;
  const sessions = store.readRows(`SELECT id,version,data FROM sessions INDEXED BY sessions_state WHERE deleted=0
    AND source IN ('herdr','web') AND state IN ('open','working','idle','blocked','done','dormant')`);
  const live = new Set(), current = new Set();
  for (const { id, data } of sessions) {
    if (data.state === 'dormant' || data.hasTask === false || (data.source === 'web' && !openWebTab(data))) continue;
    live.add(id);
    if (data.nodeId) current.add(data.nodeId);
  }

  // 整枝往下走；验收过的任务连同下面都不要，等待中的例外（主面板也一直留着）。
  const scope = [], stack = [...starts], seen = new Set([stopAt]);
  while (stack.length) {
    const id = stack.pop(), row = nodes.get(id);
    if (seen.has(id) || !row) continue;
    seen.add(id);
    if (hidden(row.data) || closed(row.data)) continue;
    scope.push(id);
    stack.push(...children.get(id) ?? []);
  }
  const refsOf = store.db.prepare('SELECT data FROM meta WHERE id=? AND deleted=0');
  const kept = new Set();
  // 只要任务时：先看任务自己，再看下面的卡；上级已经定下要留的，就不用再翻这张卡的来源。
  const order = tasksOnly ? [...scope.filter(id => isTask(nodes.get(id).data)), ...scope.filter(id => !isTask(nodes.get(id).data))] : scope;
  for (const id of order) {
    const { data } = nodes.get(id);
    if (kept.has(id) || tasksOnly && !isTask(data) && kept.has(data.parentId)) continue;
    if (!(OWN.has(data.source?.createdBy) || current.has(id) || data.status === 'waiting' ||
        data.tidy?.order || data.tidy?.ask || data.user?.lane)) {
      // Cache source ids, never the open/closed decision. Missing rows use the
      // current node's automatic references. An explicit empty list overrides it.
      const active = ref => ref?.messageId && live.has(ref.conversationId);
      if (!data.user?.messageRefs?.some(active)) {
        const cache = store.db.isTransaction ? null : savedRefs;
        let refs = cache?.get(id);
        if (refs === undefined) {
          const row = refsOf.get('refs:' + id);
          refs = row ? (JSON.parse(row.data).refs ?? []).filter(ref => ref?.messageId).map(ref => ref.conversationId) : null;
          cache?.set(id, refs);
        }
        if (!(refs ? refs.some(cid => live.has(cid)) : data.auto?.messageRefs?.some(active))) continue;
      }
    }
    for (let at = id; at && at !== stopAt && !kept.has(at); at = nodes.get(at)?.data.parentId) kept.add(at);
  }
  return { sessions, scope, kept };
}

export const titlesFor = (store, rows, sessions) => {
  // 会话卡常常还叫「未命名节点」，用和主面板同一套起名规则。
  const names = { nodes: Object.fromEntries(rows) };
  nameUntitled(store, names, sessions);
  return (id, data) => data.user?.title || names.nodes[id]?.auto?.title || data.title || '未命名节点';
};

/** 能拿来当前置的任务：主面板里没做完的任务和项目，带上它属于哪个项目。只装别的项目的分类不算任务。 */
export function taskChoices(store) {
  store.tree();
  const { nodes } = store.visibleTree;
  const top = [...nodes].filter(([, row]) => !nodes.has(row.data.parentId)).map(([id]) => id);
  const { sessions, scope, kept } = openCards(store, top, null, true);
  const folders = new Set(scope.filter(id => typeOf(nodes.get(id).data) === 'Project').map(id => nodes.get(id).data.parentId));
  const tasks = scope.filter(id => kept.has(id) && isTask(nodes.get(id).data) && !folders.has(id)).map(id => [id, nodes.get(id).data]);
  const titleOf = titlesFor(store, tasks, sessions), tiers = store.tiers();
  const rank = new Map((store.priorityValue().orderedTaskIds ?? []).map((id, index) => [id, index]));
  const place = id => rank.get(id) ?? Number.MAX_SAFE_INTEGER;
  return tasks.map(([id, data]) => {
    const under = [];
    for (let at = data.parentId; nodes.has(at) && under.length < 50; at = nodes.get(at).data.parentId) under.push(at);
    const project = under.find(at => isTask(nodes.get(at).data) && !folders.has(at)) ?? under.at(-1);
    return { id, title: titleOf(id, data).slice(0, 200), tier: tiers.get(id) ?? '',
      ...(project && { under, project: titleOf(project, nodes.get(project).data).slice(0, 80) }),
      ...(data.status === 'waiting' && { waiting: true }) };
  }).sort((a, b) => Number(!!a.waiting) - Number(!!b.waiting) || (WEIGHT[b.tier] ?? 0) - (WEIGHT[a.tier] ?? 0) || place(a.id) - place(b.id) || (a.id < b.id ? -1 : 1));
}

export function taskTree(store, taskId) {
  store.tree();
  const { nodes, children } = store.visibleTree;
  const priority = store.priorityValue(), tiers = store.tiers();
  const rank = new Map((priority.orderedTaskIds ?? []).map((id, index) => [id, index]));
  const dependencies = dependencyRows(store), first = new Map();
  for (const row of dependencies) if (row.open) first.set(row.from, [...first.get(row.from) ?? [], row.to]);

  // 2026-12-27: @root returns top-level open Projects/Tasks with open leaf counts (lazy drill-down),
  // matching the SG main panel's top row without serializing the entire graph at once.
  if (taskId === '@root') {
    const top = [...nodes].filter(([, row]) => !nodes.has(row.data.parentId)).map(([id]) => id);
    const { sessions, scope, kept } = openCards(store, top, null);
    const roots = top.filter(id => kept.has(id) && isTask(nodes.get(id).data));
    const titleOf = titlesFor(store, roots.map(id => [id, nodes.get(id).data]), sessions);
    const leafCount = id => {
      let count = 0;
      const stack = [...children.get(id) ?? []], seen = new Set([id]);
      while (stack.length) {
        const cur = stack.pop();
        if (seen.has(cur) || !kept.has(cur)) continue;
        seen.add(cur);
        const row = nodes.get(cur);
        if (!row || hidden(row.data) || closed(row.data)) continue;
        const kids = [...children.get(cur) ?? []].filter(k => kept.has(k));
        if (!kids.length && !settled(row.data)) count++;
        else stack.push(...kids);
      }
      return count;
    };
    const last = id => nodes.get(id).data.status === 'waiting' || nodes.get(id).data.user?.frozen || statusOf(nodes.get(id).data) === 'parked' ? 1 : 0;
    const weight = id => WEIGHT[tiers.get(id)] ?? 0;
    const place = id => rank.get(id) ?? Number.MAX_SAFE_INTEGER;
    roots.sort((a, b) => last(a) - last(b) || weight(b) - weight(a) || place(a) - place(b) ||
      orderOf(nodes.get(a).data) - orderOf(nodes.get(b).data) || (a < b ? -1 : 1));
    const cards = roots.map(id => {
      const data = nodes.get(id).data, childCount = leafCount(id);
      return { id, type: typeOf(data), title: titleOf(id, data).slice(0, 300), parent: null,
        tier: tiers.get(id) ?? '',
        ...(childCount > 0 && { childCount }),
        ...(data.status === 'waiting' && { waiting: true }),
        ...((data.user?.frozen || statusOf(data) === 'parked') && { frozen: true }) };
    });
    return { taskId: '@root', title: '全部项目', settled: 0, ancestors: [], cards, sources: [], before: [], after: [] };
  }

  const root = nodes.get(taskId);
  if (!root || !isTask(root.data)) return null;
  const { sessions, scope, kept } = openCards(store, children.get(taskId) ?? [], taskId);

  const settledCount = new Map(), shown = new Map();
  for (const id of scope) {
    if (!kept.has(id)) continue;
    const { data } = nodes.get(id);
    if (!settled(data)) { shown.set(id, data); continue; }
    let owner = data.parentId;
    while (owner && owner !== taskId && !isTask(nodes.get(owner)?.data ?? {})) owner = nodes.get(owner)?.data.parentId;
    settledCount.set(owner, (settledCount.get(owner) ?? 0) + 1);
  }
  const parentOf = id => {
    let parent = nodes.get(id).data.parentId;
    while (parent && parent !== taskId && !shown.has(parent)) parent = nodes.get(parent)?.data.parentId;
    return parent && parent !== taskId ? parent : null;
  };

  // Ancestor chain (top-most first) so the overlay can navigate back up to parent Projects/categories.
  const ancestorRows = [];
  const seenAnc = new Set([taskId]);
  for (let at = root.data.parentId; at && !seenAnc.has(at) && ancestorRows.length < 30; ) {
    seenAnc.add(at);
    const row = nodes.get(at) ?? store.row('nodes', at);
    if (!row || hidden(row.data)) break;
    if (isTask(row.data)) ancestorRows.unshift([at, row.data]);
    at = row.data.parentId;
  }

  const titleOf = titlesFor(store, [[taskId, root.data], ...ancestorRows, ...shown], sessions);
  const ancestors = ancestorRows.map(([id, data]) => ({
    id, type: typeOf(data), title: titleOf(id, data).slice(0, 120),
    ...(tiers.get(id) && { tier: tiers.get(id) }),
  }));

  // 步骤按来源会话挂到对应任务，会话已经关了也要认得出。
  const bySession = store.db.prepare('SELECT id FROM sessions WHERE node=? AND deleted=0');
  const sourcesOf = id => bySession.all(id).map(row => row.id);
  // 卡上的来源标签（Claude Code、Codex、GPT 网页…）：和主面板一样，只认还开着的会话。
  const from = new Map();
  for (const { id, data } of sessions) {
    if (!data.nodeId || data.state === 'dormant' || data.hasTask === false || (data.source === 'web' && !openWebTab(data))) continue;
    if (!from.has(data.nodeId)) from.set(data.nodeId, new Set());
    from.get(data.nodeId).add(data.source !== 'web' ? /^herdr:([^:]+)/.exec(id)?.[1] ?? 'agent'
      : id.startsWith('claude:') || /^https:\/\/claude\.ai\//.test(data.url ?? '') ? 'claude_web'
      : id.startsWith('gemini:') || /^https:\/\/gemini\.google\.com\//.test(data.url ?? '') ? 'gemini_web' : 'gpt_web');
  }
  const fromOf = id => [...from.get(id) ?? []].sort();

  const groups = new Map();
  for (const id of shown.keys()) {
    const parent = parentOf(id);
    groups.set(parent, [...groups.get(parent) ?? [], id]);
  }
  const cards = [];
  const walk = parent => {
    const ids = groups.get(parent) ?? [], ownerType = typeOf(nodes.get(parent ?? taskId).data);
    // 他拖过的先后，压过在那之前整理出来的先后。
    const manual = ids.some(id => { const { user, tidy } = shown.get(id); return user?.manualOrder === true || (user?.orderAt ?? 0) > (tidy?.at ?? 0); });
    const tidied = ids.some(id => laneOf(shown.get(id)) || shown.get(id).tidy?.order);
    const last = id => shown.get(id).status === 'waiting' || shown.get(id).user?.frozen || statusOf(shown.get(id)) === 'parked' ? 1 : 0;
    // 整理过的一层按整理出来的先后排，只有「紧急」还能插到最前。
    const weight = id => tidied ? Number(tiers.get(id) === 'extreme') : ownerType === 'Task' ? 0 : WEIGHT[tiers.get(id)] ?? 0;
    const place = id => manual ? 0 : tidied ? shown.get(id).tidy?.order ?? Number.MAX_SAFE_INTEGER : rank.get(id) ?? Number.MAX_SAFE_INTEGER;
    const lane = id => LANE_RANK[laneOf(shown.get(id))] ?? 0;
    ids.sort((a, b) => last(a) - last(b) || lane(a) - lane(b) || weight(b) - weight(a) || place(a) - place(b) ||
      orderOf(shown.get(a)) - orderOf(shown.get(b)) || (a < b ? -1 : 1));
    const placed = new Set(), sorted = [];
    const put = id => {
      if (placed.has(id)) return;
      placed.add(id);
      for (const before of manual ? [] : first.get(id) ?? []) if (ids.includes(before)) put(before);
      sorted.push(id);
    };
    ids.forEach(put);
    for (const id of sorted) {
      const data = shown.get(id), task = isTask(data);
      cards.push({ id, type: typeOf(data), title: titleOf(id, data).slice(0, 300), parent,
        ...(laneOf(data) && { lane: laneOf(data) }), ...(data.tidy?.why && { why: data.tidy.why }),
        ...(data.tidy?.due && { due: data.tidy.due }), ...(data.tidy?.ask && !data.user?.lane && { ask: data.tidy.ask }),
        ...(task && { tier: tiers.get(id) ?? '' }), ...(task && settledCount.has(id) && { settled: settledCount.get(id) }),
        ...(data.status === 'waiting' && { waiting: true }),
        ...((data.user?.frozen || statusOf(data) === 'parked') && { frozen: true }),
        ...(task && { sources: sourcesOf(id) }), ...(task && from.has(id) && { from: fromOf(id) }) });
      walk(id);
    }
  };
  walk(null);
  return { taskId, title: titleOf(taskId, root.data), state: cardStates(store, [taskId])[taskId],
    settled: settledCount.get(taskId) ?? 0, ancestors, cards,
    sources: sourcesOf(taskId), from: fromOf(taskId),
    before: dependencies.filter(row => row.from === taskId && row.title).map(({ to, title, open, waiting }) => ({ id: to, title, open, waiting })),
    after: dependencies.filter(row => row.to === taskId && row.open).map(({ from }) =>
      ({ id: from, title: store.row('nodes', from)?.data?.title ?? '' })) };
}
