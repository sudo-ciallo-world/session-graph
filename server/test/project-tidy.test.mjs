import assert from 'node:assert/strict'; import test from 'node:test';
import { Store } from '../store.mjs'; import { applyTidy, checkTidy, tidyCards, tidyInput } from '../project-tidy.mjs';
import { taskTree } from '../task-tree.mjs'; import { applyInteraction as interact } from '../interaction.mjs'; import { makeTidyJobs } from '../tidy-jobs.mjs';

function seed() {
  let now = Date.parse('2026-12-29T10:00:00Z');
  const store = new Store(':memory:', { clock: () => now });
  const node = (id, type, parentId, extra = {}) => ({ entity: 'nodes', id, expectedVersion: 0, data: { id, type, title: id, summary: '', parentId,
    status: 'unfinished', nodeStatus: 'normal', visible: true, displayOrder: 0, updatedAt: 1, source: { createdBy: 'user' }, user: {}, auto: {}, ...extra } });
  store.apply([node('job', 'Project', null), node('folder', 'Project', 'job'), node('mail', 'Task', 'folder', { displayOrder: 1 }), node('mail-a', 'NextAction', 'mail', { displayOrder: 2 }),
    node('mail-dup', 'NextAction', 'folder', { displayOrder: 3 }), node('big', 'Task', 'folder', { displayOrder: 4 }), node('sent', 'NextAction', 'big', { displayOrder: 5 }), node('vague', 'NextAction', 'sent', { displayOrder: 6 }),
    node('course', 'Task', 'job', { displayOrder: 7, title: '我起的名字', user: { title: '我起的名字', lockedFields: { title: true } } }), node('wait-b', 'NextAction', 'job', { displayOrder: 8 })]);
  store.apply([{ entity: 'sessions', id: 's1', expectedVersion: 0, data: { source: 'herdr', state: 'idle', title: 's1', nodeId: 'mail-dup', latestReplyAt: now } }]);
  return { store, tick: ms => { now += ms; } };
}
const evidence = [{ key: 'e1', from: '进度流水', at: '2026-12-25', text: '12-25 提交 5 家：b.i.g.（HR 数字化）、CONTACT' }];
const rawFor = view => {
  const k = id => view.cards.find(card => card.id === id).key;
  return { done: [{ cards: [k('sent')], evidence: 'e1', quote: '提交 5 家：b.i.g.' }], drop: [], unsure: [{ cards: [k('vague')], question: '还要做吗？' }],
    lines: [{ title: '接着学课程', lane: 'optional', keep: k('course'), merge: [], due: null, why: '不急', steps: [] },
      { title: '看邮件，回一句发', lane: 'push', keep: k('mail'), merge: [k('big')], due: '2027-01-15', why: '有截止日', steps: [{ title: '看 A 公司的信', keep: k('mail-a'), merge: [k('mail-dup')] }, { title: '回复「发」', keep: '', merge: [] }] },
      { title: '等 5 家回音', lane: 'waiting', keep: '', merge: [k('wait-b')], due: '2027-01-15', why: '已投', steps: [{ title: 'b.i.g.（12-25 投递）', keep: '', merge: [] }] }] };
};
const snapshot = store => Object.fromEntries(['nodes', 'sessions'].flatMap(t => store.readRows(`SELECT id,version,data FROM ${t} WHERE deleted=0`).map(row => [t + row.id, row.data])));

test('a plan becomes lanes, closes proven work, keeps questions, and can be undone exactly', () => {
  const { store } = seed(), view = tidyCards(store, 'job'), before = snapshot(store);
  const plan = checkTidy(view, evidence, rawFor(view), store.clock());
  assert.equal(plan.ok, true, plan.notes.join()); assert.equal(plan.left.length, 0);
  const { group, counts } = applyTidy(store, 'job', plan);
  assert.deepEqual([counts.lines, counts.done, counts.unsure], [3, 1, 1]);
  const tree = taskTree(store, 'job'), top = tree.cards.filter(card => !card.parent);
  assert.deepEqual(top.map(card => [card.title, card.lane, !!card.waiting]), [['看邮件，回一句发', 'push', false], ['我起的名字', 'optional', false], ['vague', 'ask', false], ['等 5 家回音', undefined, true]]);
  assert.equal(top[0].due, '2027-01-15'); assert.equal(top[2].ask, '还要做吗？');
  assert.deepEqual(tree.cards.filter(card => card.parent === 'mail').map(card => card.title), ['看 A 公司的信', '回复「发」']);
  assert.equal(store.row('sessions', 's1').data.nodeId, 'mail-a');              // 会话跟着并过去
  assert.equal(store.row('nodes', 'sent').data.completionSource, 'project-tidy');
  assert.equal(store.row('nodes', 'folder').data.user.mergedInto, 'job');        // 空文件夹收掉
  assert.equal(store.readRows('SELECT id,version,data FROM rewards').length, 0); // 不发奖励
  assert.ok(store.undoGroup(group).results.every(row => row.ok));
  assert.deepEqual(snapshot(store), before);
  store.close();
});

test('unproven, live and hand-sorted cards are protected', async () => {
  const { store } = seed();
  await interact(store, { type: 'SG_PATCH_NODE', id: 'l', payload: { nodeId: 'course', patch: { lane: 'daily' } } });
  assert.throws(() => interact(store, { type: 'SG_PATCH_NODE', id: 'l2', payload: { nodeId: 'course', patch: { lane: 'x' } } }), /invalid_lane/);
  const view = tidyCards(store, 'job'), raw = rawFor(view), k = id => view.cards.find(card => card.id === id).key;
  raw.done = [{ cards: [k('sent')], evidence: 'e1', quote: '编出来的原话' }, { cards: [k('mail-dup')], evidence: 'e1', quote: '提交 5 家' }]; raw.lines[1].steps[0].merge = [];
  const plan = checkTidy(view, evidence, raw, store.clock());
  assert.equal(plan.done.length, 0); assert.deepEqual(plan.unsure.map(item => item.card.id).sort(), ['mail-dup', 'sent', 'vague']);
  assert.equal(plan.lines.find(line => line.keep?.id === 'course').lane, 'daily');
  store.close();
});

test('later edits survive an undo, and a second round keeps the earlier lines', async () => {
  const { store } = seed(), view = tidyCards(store, 'job');
  const { group } = applyTidy(store, 'job', checkTidy(view, evidence, rawFor(view), store.clock()));
  const again = tidyInput(tidyCards(store, 'job'), []);
  assert.equal(again.cards.find(card => card.title === '看邮件，回一句发').line, 'push');
  assert.equal(again.cards.find(card => card.title === '等 5 家回音').line, 'waiting');
  await interact(store, { type: 'SG_PATCH_NODE', id: 'r', payload: { nodeId: 'mail', patch: { title: '我改的' } } });
  assert.equal(tidyInput(tidyCards(store, 'job'), []).cards.find(card => card.title === '我改的').named, true);
  assert.deepEqual(store.undoGroup(group).results.filter(row => !row.ok).map(row => row.id), ['mail']);
  assert.equal(store.row('nodes', 'mail').data.user.title, '我改的');
  store.close();
});

test('the job asks again about missed cards, ignores work finished meanwhile, and runs by itself only when due', async () => {
  const { store, tick } = seed(), calls = [];
  const run = async ({ input }) => {
    calls.push(Object.keys(input).join());
    if (input.missing) return { plan: { rows: input.missing.map(card => ({ card: card.key, to: 'line:1', evidence: '', quote: '', reason: '' })) } };
    const view = tidyCards(store, 'job'), raw = rawFor(view); raw.lines[2].merge = []; raw.done = [];
    await interact(store, { type: 'SG_SET_ACCEPTANCE', id: 'fin', payload: { nodeIds: ['mail-a'], accepted: true } });
    return { plan: raw, usage: {} };
  };
  const errors = [], jobs = makeTidyJobs({ store, run, onError: error => errors.push(error) });
  assert.equal(jobs.due('job'), false);
  jobs.start('job'); assert.equal(jobs.status('job').state, 'running'); await jobs.start('job').done;
  assert.deepEqual(errors, []); assert.equal(calls.length, 2); assert.equal(jobs.status('job').state, 'done');
  assert.equal(jobs.due('job'), false);
  tick(25 * 3600_000); assert.equal(jobs.due('job'), false);   // 没有新回复就不跑
  const s = store.row('sessions', 's1'); store.apply([{ entity: 'sessions', id: 's1', expectedVersion: s.version, data: { ...s.data, latestReplyAt: store.clock() } }]);
  assert.equal(jobs.due('job'), false); tick(16 * 60_000); assert.equal(jobs.due('job'), true);
  assert.ok(jobs.undo('job')); assert.equal(jobs.status('job').last, null);
  await jobs.close(); store.close();
});

test('a hand-made order wins over the tidy order and survives the next tidy; dropping beside another lane changes the lane', async () => {
  const { store, tick } = seed();
  const tidy = () => { const view = tidyCards(store, 'job'); return [view, checkTidy(view, [], { done: [], drop: [], unsure: [], lines: ['mail', 'big', 'course'].map((id, i) => ({
    title: id, lane: i < 2 ? 'push' : 'optional', keep: view.cards.find(card => card.id === id).key, merge: [], due: null, why: '', steps: [] })) }, store.clock())]; };
  const order = () => taskTree(store, 'job').cards.filter(card => !card.parent && card.lane).map(card => `${card.id}:${card.lane}`);
  applyTidy(store, 'job', tidy()[1]); assert.deepEqual(order(), ['mail:push', 'big:push', 'course:optional']);
  const drop = (nodeId, targetId, position) => interact(store, { type: 'SG_REPARENT_NODE', id: `d${tick(1000)}${nodeId}${targetId}`, payload: { nodeId, targetId, position } });
  await drop('big', 'mail', 'before'); assert.deepEqual(order(), ['big:push', 'mail:push', 'course:optional']);
  tick(1000);
  applyTidy(store, 'job', tidy()[1]); assert.deepEqual(order(), ['big:push', 'mail:push', 'course:optional']);   // 模型又排成 mail 在前，按他的
  await drop('course', 'big', 'before'); assert.deepEqual(order(), ['course:push', 'big:push', 'mail:push']);
  store.close();
});
