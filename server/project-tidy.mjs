// 大类整理（2026-12-29 用户定）：一个大类（求职、毕设…）下面所有没做完的卡一次交给模型，
// 合成几条「事项」，分成 直接推进 / 日常做 / 可选 / 等待中，做完的带证据验收，重复的并掉。
// 快速整理只看一个任务下面的卡和会话，别处做完的事它不知道；这里额外给它进度流水和别的会话里提到同一批名字的回复。
// 模型只出方案。能不能动由 check() 按代码规则定，apply() 整批写入同一个 group，可以一次撤销。
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { completeCard, hiddenCard } from './acceptance.mjs';
import { openCards, titlesFor } from './task-tree.mjs';

export const LANES = ['push', 'daily', 'optional'];
const DAY = 86_400_000;
const typeOf = data => data.user?.type ?? data.type;
const clean = value => String(value ?? '').replace(/\s+/g, ' ').trim();
const squash = value => String(value ?? '').replace(/[\s"'“”‘’「」『』`*_|·,，.。;；:：()（）\-—]+/g, '').toLowerCase();
const day = at => at ? new Date(at).toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' }) : '';

/** 树里现在看得到的卡（和悬浮窗任务树同一套规则）。 */
export function tidyCards(store, rootId) {
  store.tree();
  const { nodes, children } = store.visibleTree, root = nodes.get(rootId);
  if (!root || typeOf(root.data) !== 'Project') return null;
  const { sessions, scope, kept } = openCards(store, children.get(rootId) ?? [], rootId);
  const settled = data => !['Task', 'Project'].includes(typeOf(data)) &&
    (data.user?.accepted === true || (data.user?.status || data.auto?.status) === 'resolved');
  const shown = scope.filter(id => kept.has(id) && !settled(nodes.get(id).data));
  const titleOf = titlesFor(store, [[rootId, root.data], ...shown.map(id => [id, nodes.get(id).data])], sessions);
  const live = new Map();
  for (const { id, data } of sessions) if (data.nodeId && data.state !== 'dormant') live.set(data.nodeId, [...live.get(data.nodeId) ?? [], id]);
  const visible = new Set(shown), parentOf = id => {
    let parent = nodes.get(id).data.parentId;
    while (parent && parent !== rootId && !visible.has(parent)) parent = nodes.get(parent)?.data.parentId;
    return parent && parent !== rootId ? parent : null;
  };
  // 先父后子，读起来就是一棵树。
  const groups = new Map();
  for (const id of shown) { const parent = parentOf(id); groups.set(parent, [...groups.get(parent) ?? [], id]); }
  const cards = [];
  const walk = (parent, seen = new Set()) => {
    for (const id of groups.get(parent) ?? []) {
      if (seen.has(id)) continue;
      seen.add(id);
      const { data } = nodes.get(id);
      cards.push({ id, key: `c${cards.length + 1}`, type: typeOf(data), title: clean(titleOf(id, data)).slice(0, 220), parent,
        updated: day(data.updatedAt), live: live.has(id), waiting: data.status === 'waiting',
        lane: data.user?.lane ?? '', manual: data.user?.manualOrder === true || !!data.user?.orderAt, order: Number(data.user?.order ?? data.displayOrder) || 0,
        // 他自己起的名字不改；整理时定的名字（tidy.title）下次整理还能换。
        // 上次整理出来的事项：没做完就原样留着，免得每次整理换一套说法。
        line: parent === null && data.tidy?.order && !data.tidy.ask ? data.status === 'waiting' ? 'waiting' : data.tidy.lane || '' : '',
        named: !!data.user?.title && data.user.lockedFields?.title === true && data.user.title !== data.tidy?.title });
      walk(id, seen);
    }
  };
  walk(null);
  return { root: rootId, title: clean(titleOf(rootId, root.data)), cards };
}

const STOP = /^(?:https?|www|com|html|json|readme|agent|github|claude|codex|google|session|graph|model|prompt|with|this|that|from|werkstudent|student|email|word|excel|python|chatgpt|gemini|opus|desktop|local)$/i;

/** 证据：进度流水、这个大类自己的会话、别的会话里提到同一批名字的回复。 */
export function tidyEvidence(store, rootId, cards, { ledger, now = Date.now(), days = 21 } = {}) {
  const evidence = [], add = (from, at, text) => evidence.push({ key: `e${evidence.length + 1}`, from, at, text });
  if (ledger && existsSync(ledger)) {
    const rows = readFileSync(ledger, 'utf8').split(/\r?\n/).filter(Boolean).flatMap(line => { try { return [JSON.parse(line)]; } catch { return []; } });
    for (const row of rows.filter(row => Date.parse(row.date) >= now - 35 * DAY).slice(-60))
      add(`进度流水·${row.project}`, row.date, clean(`${row.done}${row.next ? `｜当时的下一步：${row.next}` : ''}`).slice(0, 700));
  }
  const { nodes } = store.visibleTree;
  const within = id => { for (let at = id, n = 0; at && n < 80; n++) { if (at === rootId) return true; at = (nodes.get(at) ?? store.row('nodes', at))?.data?.parentId; } return false; };
  const recent = store.readRows(`SELECT id,version,data FROM sessions WHERE deleted=0`)
    .filter(({ data }) => Number(data.latestReplyAt) >= now - days * DAY).sort((a, b) => b.data.latestReplyAt - a.data.latestReplyAt);
  const tail = store.db.prepare(`SELECT id,data,position FROM messages WHERE deleted=0 AND source=? ORDER BY position DESC LIMIT ?`);
  const read = (id, limit) => tail.all(id, limit).map(row => JSON.parse(row.data))
    .map(m => ({ role: m.role, at: m.capturedAt, text: clean(m.text) })).filter(m => m.text);
  const own = [], other = [];
  for (const session of recent) (within(session.data.nodeId) ? own : other).push(session);
  let room = 26_000;
  for (const { id, data } of own.slice(0, 6)) {
    // 干活途中的一两句播报不算结果，只要成段的交代。
    for (const m of read(id, 40).filter(m => m.role === 'assistant' && m.text.length >= 120).slice(0, 5)) {
      if (room <= 0) break;
      const text = m.text.slice(0, 2200); room -= text.length;
      add(`会话「${clean(data.title).slice(0, 30)}」${data.source === 'web' ? '（网页）' : ''}`, day(m.at), text);
    }
  }
  // 名字对得上的别处回复：公司名、软件名这类拉丁词，太常见的不算。
  const words = new Map();
  for (const card of cards) for (const word of new Set(card.title.match(/[A-Za-z][A-Za-z0-9.&-]{3,}/g) ?? []))
    if (!STOP.test(word)) words.set(word.toLowerCase(), (words.get(word.toLowerCase()) ?? 0) + 1);
  const pool = other.slice(0, 300).flatMap(({ id, data }) => read(id, 30).filter(m => m.role === 'assistant' && m.text.length >= 120)
    .map(m => ({ ...m, title: clean(data.title).slice(0, 30), low: m.text.toLowerCase() })));
  const seenIn = new Map([...words.keys()].map(word => [word, pool.filter(m => m.low.includes(word)).length]));
  const rare = [...words.keys()].filter(word => seenIn.get(word) && seenIn.get(word) <= Math.max(8, pool.length * 0.02));
  const hits = pool.map(m => ({ ...m, hit: rare.filter(word => m.low.includes(word)) })).filter(m => m.hit.length >= 2)
    .sort((a, b) => b.hit.length - a.hit.length || (b.at ?? 0) - (a.at ?? 0)).slice(0, 8);
  for (const m of hits) add(`别的会话「${m.title}」`, day(m.at), m.text.slice(0, 1800));
  return evidence;
}

export const TIDY_PROMPT = `你在替一个注意力容易分散的人整理任务清单。他打开一个大类（比如「求职」），只想看到今天能动手的几件事，自己挑一件开始。
现在的清单是一堆零碎的卡：同一件事被拆成很多张、重复出现，很多已经做完却没人收。你要把它们合成少数几条「事项」，用中文。输出一个 JSON 对象。

输入
- project：大类名。today：今天。
- cards：所有没做完的卡。key 是编号；parent 是上级；type=Project 只是文件夹；live=true 表示这张卡有对话还开着；named=true 表示标题是他自己起的，不会被改名，意思真的一样才拿它当 keep；lane 有值是他亲手定的分类；line 有值表示它是上次整理定下的事项和当时的分类。
- evidence：最近发生了什么。key 是编号。进度流水最可靠，其次是会话里的结果说明。日期新的盖过旧的。

第一步，逐张对照 evidence，找出已经做完或已经失效的卡
- done：evidence 里能找到原话证明这件事已经完成、或者已经被新的事实取代（例如「先问清 X 在哪上班」，而流水写着已经向 X 提交了申请）。quote 必须是那条 evidence 里连续的原文，不超过 60 字，一个字都不改。找不到原话就不算 done。
- drop：不需要他本人做的事，或者留着只会占地方的旧念头。例如程序自己该检查的「下次定时运行后核对」、已经不成立的旧方案。写明理由。
- 拿不准的放 unsure，写清差哪条信息。宁可放 unsure，不要乱收。

第二步，把剩下的合成事项（lines）
- line 有值的卡是上次定下的事项：只要还没做完，就继续拿它当 keep，标题和步骤尽量照旧，把新卡并进它里面；真的变了才改名或换分类。
- 他看的是「一件事」，不是「一张卡」。同一件事的不同说法、不同步骤、不同公司的同一个动作，合成一条。例如九封邮件都在等他看一遍说「发」，就是一条「看完 9 封申请邮件，回一句发」，九家公司是它下面的步骤。
- lane 四选一：
  push＝直接推进：他现在就能动手，做了大类就往前走一步。
  daily＝日常做：每天或每周重复，没有做完的那天。
  optional＝可选：不做也不影响结果，有空再说。跟着网页聊天学的课程、练习题、备选演示都算，整门课合成一条。
  waiting＝等待中：事情已经交出去、球在别人手里，例如已投的公司没回复、等人签字。同类的等待合成一条，步骤里一家一行列全在等谁（写上公司名或人名和交出去的日期），evidence 里写着已提交、还没回音的都要列进来，旧卡里没有也要列。
  还没发生、没有对方在处理的事不算等待（例如「签合同前先查条款」「投满十家再看反馈」），归进最相关的事项当最后一步，或放 optional。
- push 最多 7 条，daily 最多 2 条，optional 最多 4 条，waiting 最多 3 条。
- keep：选一张最贴切的旧卡当这条事项的本体，优先选 live=true 的 Task；没有合适的写空字符串。merge：并进来的其他卡。
- steps：这条事项下面他要做的具体步骤，最多 9 个，按做的顺序。一步就是一个动作，5 到 30 分钟能做完。同样有 keep 和 merge：旧卡里有说这一步的，就拿它当 keep，说法重复的放 merge，不要新建一个意思一样的。只有一步就能做完的事项，steps 给空数组。
- 程序或 Agent 自己该做的开发、排查、核对，不进 lines，放 drop；他要做的只剩看结果时也一样。
- 标题写成他一眼看懂的动作：动词开头、不超过 20 个字、带上具体对象（公司名、人名、文件名）。不写「推进」「完善」「核验并处理」这类空话。
- live=true 的卡不能放进 done 或 drop，只能当 keep 或并进某条事项（对话还开着，要有地方去）。
- Project 类型的卡不用管，不要写进输出。
- 每张非 Project 的卡都必须且只能出现一次。写完后从 c1 数到最后一张，逐张确认去了哪里；漏掉的补进最合适的地方，实在不知道就放 unsure。

第三步，排顺序
- lines 按「先做哪个」从上到下排，同一 lane 内的先后要讲得出理由：有截止日期且很近的在前；做一次能解锁很多后续的在前（发出申请才会有面试）；还没到时候的准备工作往后放（没收到面试邀请前，面试准备排在投递后面）；五分钟能清掉、又挡着别人的往前放。
- why：不超过 30 个字，说明为什么排在这个位置。
- due：evidence 或卡里写明了截止日期才填 YYYY-MM-DD，否则 null。waiting 的 due 填「到哪天还没消息就去问」，没有依据就填 null。`;

const text = { type: 'string' }, keys = { type: 'array', items: text }, maybe = { type: ['string', 'null'] };
const shape = properties => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const listOf = properties => ({ type: 'array', items: shape(properties) });
export const TIDY_SCHEMA = shape({
  done: listOf({ cards: keys, evidence: text, quote: text }),
  drop: listOf({ cards: keys, reason: text }),
  unsure: listOf({ cards: keys, question: text }),
  lines: listOf({ title: text, lane: { type: 'string', enum: [...LANES, 'waiting'] }, keep: text, merge: keys, due: maybe, why: text,
    steps: listOf({ title: text, keep: text, merge: keys }) }),
});

export const TIDY_REST_SCHEMA = shape({ rows: listOf({ card: text, to: text, evidence: text, quote: text, reason: text }) });

export function tidyInput(view, evidence, now = Date.now()) {
  const keyOf = new Map(view.cards.map(card => [card.id, card.key]));
  return { project: view.title, today: day(now),
    cards: view.cards.map(card => ({ key: card.key, type: card.type, title: card.title, ...(card.parent && { parent: keyOf.get(card.parent) }),
      updated: card.updated, ...(card.live && { live: true }), ...(card.named && { named: true }), ...(card.waiting && { waiting: true }), ...(card.lane && { lane: card.lane }), ...(card.line && { line: card.line }) })),
    evidence: evidence.map(({ key, from, at, text }) => ({ key, from, at, text })) };
}

/** 漏掉的卡再问一次：只要这几张该去哪，不重写整个方案。 */
export const TIDY_REST_PROMPT = `你刚才整理任务清单时漏掉了几张卡（missing）。plan 是你已经定好的方案，evidence 是最近发生的事。
只给漏掉的每张卡定一个去处，输出 JSON 对象 {"rows":[{"card","to","evidence","quote","reason"}]}：
- to = "line:序号"：它和方案里第几条事项是同一件事（序号从 1 开始）。
- to = "done"：evidence 里有原话证明已经完成或被新事实取代。evidence 填编号，quote 填连续原文，不超过 60 字，一个字都不改。
- to = "drop"：不需要他本人做，或者已经不成立。reason 写理由。
- to = "unsure"：拿不准。reason 写差哪条信息。
用不到的字段填空字符串。`;
export const mergeRest = (raw, rows) => {
  const plan = structuredClone(raw);
  for (const row of rows ?? []) {
    const line = plan.lines?.[Number(/^line:(\d+)$/.exec(row.to)?.[1]) - 1];
    if (line) line.merge = [...line.merge ?? [], row.card];
    else if (row.to === 'done') (plan.done ??= []).push({ cards: [row.card], evidence: row.evidence, quote: row.quote });
    else if (row.to === 'drop') (plan.drop ??= []).push({ cards: [row.card], reason: row.reason });
    else (plan.unsure ??= []).push({ cards: [row.card], question: row.reason });
  }
  return plan;
};

/** 代码把关：证据对不上原文的不收，开着对话的不收，手动定过的不改，一张卡只去一个地方。 */
export function checkTidy(view, evidence, raw, now = Date.now()) {
  const byKey = new Map(view.cards.map(card => [card.key, card])), proof = new Map(evidence.map(row => [row.key, row]));
  const used = new Map(), notes = [];
  const take = (key, where) => {
    const card = byKey.get(key);
    if (!card || card.type === 'Project' || used.has(key)) return null;
    used.set(key, where);
    return card;
  };
  const date = value => /^\d{4}-\d{2}-\d{2}$/.test(value ?? '') && Number.isFinite(Date.parse(value)) ? value : null;
  const lines = [];
  for (const row of raw?.lines ?? []) {
    const title = clean(row.title).slice(0, 60);
    let keep = take(row.keep, 'line');
    const merge = [];
    // 对话开着的任务当本体：新消息还会往那张卡走。
    const mergeRows = (row.merge ?? []).map(key => take(key, 'merge')).filter(Boolean);
    if (keep && !keep.live) {
      const live = mergeRows.find(card => card.live && card.type === 'Task');
      if (live) { mergeRows.splice(mergeRows.indexOf(live), 1, keep); keep = live; }
    }
    merge.push(...mergeRows);
    const steps = (row.steps ?? []).slice(0, 12).flatMap(step => {
      const own = take(step.keep, 'step'), rest = (step.merge ?? []).map(key => take(key, 'merge')).filter(Boolean);
      const name = clean(step.title).slice(0, 80);
      return name ? [{ title: name, keep: own ?? rest.shift() ?? null, merge: rest }] : (merge.push(...[own, ...rest].filter(Boolean)), []);
    });
    if (!title) { for (const card of [keep, ...merge].filter(Boolean)) used.delete(card.key); continue; }
    const hand = keep?.lane || '';
    const lane = hand || (LANES.includes(row.lane) || row.lane === 'waiting' ? row.lane : 'push');
    let due = date(row.due);
    if (lane === 'waiting' && due && Date.parse(due) <= now) due = null;
    lines.push({ title, lane, keep, merge, due, why: clean(row.why).slice(0, 80), steps });
  }
  const done = [], drop = [], unsure = [];
  const closable = (key, list, extra) => {
    const card = take(key, 'done');
    if (!card) return;
    if (card.live) { used.set(key, 'unsure'); unsure.push({ card, question: '对话还开着，没有自动收' }); return; }
    list.push({ card, ...extra });
  };
  for (const row of raw?.done ?? []) {
    const source = proof.get(row.evidence), quote = clean(row.quote);
    const real = source && squash(quote).length >= 4 && squash(source.text).includes(squash(quote));
    for (const key of row.cards ?? []) {
      if (real) closable(key, done, { quote, from: source.from, at: source.at });
      else { const card = take(key, 'unsure'); if (card) unsure.push({ card, question: '证据和原文对不上，没有收' }); }
    }
  }
  for (const row of raw?.drop ?? []) for (const key of row.cards ?? []) closable(key, drop, { reason: clean(row.reason).slice(0, 120) });
  for (const row of raw?.unsure ?? []) for (const key of row.cards ?? []) {
    const card = take(key, 'unsure');
    if (card) unsure.push({ card, question: clean(row.question).slice(0, 160) });
  }
  const left = view.cards.filter(card => card.type !== 'Project' && !used.has(card.key));
  // 他拖过顺序的，彼此的先后不变。
  for (const lane of LANES) {
    const slots = lines.map((line, i) => [line, i]).filter(([line]) => line.lane === lane && line.keep?.manual);
    const sorted = slots.map(([line]) => line).sort((a, b) => a.keep.order - b.keep.order);
    slots.forEach(([, i], n) => { lines[i] = sorted[n]; });
  }
  if (!lines.length) notes.push('模型没有给出任何事项');
  if (left.length > Math.max(6, view.cards.length * 0.15)) notes.push(`有 ${left.length} 张卡没有归类`);
  return { lines, done, drop, unsure, left, ok: !notes.length, notes };
}

/** 写入。先在内存里算好每张卡最后的样子，再一次提交；同一个 group 可以整批撤销。 */
export function applyTidy(store, rootId, plan, { group = `tidy:${randomUUID()}`, model = '' } = {}) {
  const at = store.clock(), counts = { lines: 0, merged: 0, done: plan.done.length, dropped: plan.drop.length, unsure: 0, created: 0 };
  const pending = new Map(), keyOf = (entity, id) => `${entity}\n${id}`;
  const get = (entity, id) => {
    const key = keyOf(entity, id);
    if (pending.has(key)) return pending.get(key).data;
    return store.row(entity, id)?.data ?? null;
  };
  const set = (entity, id, data) => {
    const key = keyOf(entity, id), old = pending.get(key);
    pending.set(key, { entity, id, data, expectedVersion: old ? old.expectedVersion : store.row(entity, id)?.version ?? 0 });
  };
  const node = id => get('nodes', id);
  const moveTo = (data, parentId) => ({ ...data, parentId, user: { ...data.user, parentId, lockedFields: { ...data.user?.lockedFields, parentId: true } } });
  const childrenOf = id => {
    const ids = new Set(store.readRows('SELECT id,version,data FROM nodes WHERE deleted=0 AND parent=?', id).map(row => row.id));
    for (const { entity, id: other, data } of pending.values()) if (entity === 'nodes' && data?.parentId === id) ids.add(other);
    return [...ids].filter(child => node(child)?.parentId === id);
  };
  let order = 0;
  const place = (item, parentId, { type, waiting = false, user: extra = {}, tidy }) => {
    const { title, keep } = item;
    if (!keep) {
      const id = `manual:${group}:${++counts.created}`;
      set('nodes', id, { id, type, title, summary: '', status: waiting ? 'waiting' : 'unfinished', nodeStatus: 'normal', parentId,
        visible: true, updatedAt: at, displayOrder: at + order, source: { createdBy: 'user' }, auto: { title },
        user: { parentId, title, lockedFields: { parentId: true, title: true }, ...(waiting && { waiting: true, waitingAt: at }), ...extra },
        tidy: { ...tidy, title } });
      return id;
    }
    const data = node(keep.id), { tidy: old, ...rest } = moveTo(data, parentId), user = { ...rest.user, ...extra };
    // 上次整理设的等待，这次说不用等了就解除；他自己设的等待不动。
    if (!waiting && old?.waited) for (const key of ['waiting', 'waitingAt', 'waitingReminder']) delete user[key];
    // 名字锁住，快速整理不再改；锁的是整理起的名字，不是他起的。
    if (!keep.named) { user.title = title; user.lockedFields = { ...user.lockedFields, title: true }; }
    if (type !== typeOf(data)) { user.type = type; user.lockedFields = { ...user.lockedFields, type: true }; }
    if (waiting) { user.waiting = true; user.waitingAt ??= at; }
    if (Object.hasOwn(user, 'order')) user.order = at + order;  // 他排过的先后已经算进 order 里了
    set('nodes', keep.id, { ...rest, user, type: user.type ?? data.type, title: keep.named ? data.title : title,
      auto: { ...data.auto, ...(!keep.named && { title }), ...(data.auto?.status === 'parked' && { status: 'normal' }) },
      status: user.waiting && !user.frozen ? 'waiting' : 'unfinished', visible: true, updatedAt: at,
      displayOrder: at + order, tidy: { ...tidy, ...(!keep.named && { title }) } });
    return keep.id;
  };
  const refsOf = id => node(id)?.user?.messageRefs ?? get('meta', `refs:${id}`)?.refs ?? node(id)?.auto?.messageRefs ?? [];
  // 并过去：下面的卡、会话和来源都跟着走，原卡留一个「并到哪了」的记号。
  const absorb = (sourceId, targetId) => {
    const source = node(sourceId), target = node(targetId);
    if (!source || !target || sourceId === targetId || hiddenCard(source) || source.status === 'completed') return;
    for (const child of childrenOf(sourceId)) if (child !== targetId) set('nodes', child, moveTo(node(child), targetId));
    for (const { id } of store.readRows('SELECT id,version,data FROM sessions WHERE deleted=0 AND node=?', sourceId)) {
      set('sessions', id, { ...get('sessions', id), nodeId: targetId });
      const reply = get('meta', `reply:${id}`);
      if (reply?.value) set('meta', `reply:${id}`, { ...reply, value: { ...reply.value, nodeId: targetId, title: node(targetId).title } });
    }
    if (targetId !== rootId) {
      const refs = [...new Map([...refsOf(targetId), ...refsOf(sourceId)].map(ref => [JSON.stringify(ref), ref])).values()].slice(-60);
      const owner = node(targetId);
      set('nodes', targetId, { ...owner, user: { ...owner.user, messageRefs: refs } });
    }
    set('nodes', sourceId, { ...source, visible: false, updatedAt: at, user: { ...source.user, mergedInto: targetId, mergedAt: at, locked: true }, tidy: { group, at } });
    counts.merged++;
  };
  // 1. 事项和步骤摆好位置。
  const merges = [];
  for (const line of plan.lines) {
    order++; counts.lines++;
    const waiting = line.lane === 'waiting';
    const id = place(line, rootId, { type: 'Task', waiting,
      user: waiting && line.due ? { waitingReminder: new Date(`${line.due}T09:00:00`).toISOString() } : {},
      tidy: { lane: waiting ? '' : line.lane, ...(waiting && !node(line.keep?.id ?? '')?.user?.waiting && { waited: true }), order, why: line.why, due: line.due, group, at, model } });
    merges.push(...line.merge.map(card => [card.id, id]));
    for (const step of line.steps) {
      order++;
      const own = place(step, id, { type: step.keep?.live ? 'Task' : 'NextAction', tidy: { order, group, at, model } });
      merges.push(...step.merge.map(card => [card.id, own]));
    }
  }
  // 2. 拿不准的带着问题放到大类下面，同一个问题只留一张。
  const asked = new Map();
  for (const { card, question } of plan.unsure) {
    const ask = question || '还要做吗？';
    if (asked.has(ask) && !card.live) { merges.push([card.id, asked.get(ask)]); continue; }
    if (!asked.has(ask)) asked.set(ask, card.id);
    order++; counts.unsure++;
    set('nodes', card.id, { ...moveTo(node(card.id), rootId), visible: true, updatedAt: at, displayOrder: at + order, tidy: { ask, order, group, at, model } });
  }
  // 3. 重复的并进去。
  for (const [source, target] of merges) absorb(source, target);
  // 4. 没归类的卡，上级要是会被收掉就先挪出来。
  const closing = new Set([...plan.done, ...plan.drop].map(item => item.card.id));
  const doomed = id => { for (let up = node(id)?.parentId, n = 0; up && up !== rootId && n < 80; n++) { if (closing.has(up)) return true; up = node(up)?.parentId; } return false; };
  for (const card of plan.left) if (doomed(card.id)) set('nodes', card.id, { ...moveTo(node(card.id), rootId), updatedAt: at });
  // 5. 收掉做完的。completionSource 不是 task-complete：不发奖励分钟，也不弹打分。
  for (const [items, completionSource] of [[plan.done, 'project-tidy'], [plan.drop, 'project-tidy-drop']]) for (const item of items) {
    const data = node(item.card.id);
    if (!data || data.status === 'completed' || hiddenCard(data)) continue;
    set('nodes', item.card.id, { ...completeCard(data, at), completionSource,
      tidy: { group, at, model, ...(item.quote ? { quote: item.quote, from: item.from, on: item.at } : { reason: item.reason }) } });
  }
  // 6. 搬空了的文件夹并回大类。
  const alive = id => { const data = node(id); return data && data.visible !== false && data.status !== 'completed' && !hiddenCard(data); };
  for (let pass = 0; pass < 6; pass++) {
    const empty = childrenOf(rootId).filter(id => alive(id) && typeOf(node(id)) === 'Project' && !node(id).user?.keep &&
      !childrenOf(id).some(child => alive(child) && ['Task', 'Project'].includes(typeOf(node(child)))));
    if (!empty.length) break;
    for (const id of empty) absorb(id, rootId);
  }
  const brief = (item, extra) => ({ id: item.card.id, title: item.card.title, ...extra });
  set('meta', `tidy:last:${rootId}`, { group, at, model, counts,
    unsure: plan.unsure.map(item => brief(item, { question: item.question })),
    done: plan.done.map(item => brief(item, { quote: item.quote, from: item.from, on: item.at })),
    drop: plan.drop.map(item => brief(item, { reason: item.reason })) });
  store.apply([...pending.values()], { groupId: group, atomic: true });
  return { group, counts };
}
