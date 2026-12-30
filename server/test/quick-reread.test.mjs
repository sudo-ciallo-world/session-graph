// 2026-12-29：大类整理后，早就读过的会话被从头重读，一小时多出三百多张旧卡。
import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../store.mjs';
import { makeAIJobs } from '../ai-jobs.mjs';
import { quickContext } from '../quick-context.mjs';

const MINUTE = 60_000;
function fixture(t, queue) {
  let at = 1_800_000_000_000;
  const store = new Store(':memory:', { clock: () => at }), read = [];
  const put = (entity, id, data) => store.apply([{ entity, id, data, expectedVersion: store.row(entity, id)?.version ?? 0 }]);
  const card = (id, parentId = null, type = 'Task') => put('nodes', id, { id, type, title: id, status: 'unfinished', visible: true, parentId, auto: { title: id }, user: {} });
  const session = (id, nodeId, more = {}) => put('sessions', id, { ...store.row('sessions', id)?.data, source: 'herdr', nodeId, state: 'idle', inbox: false, ...more });
  const say = (source, position, text) => put('messages', `${source}#${position}`, { originalId: `${position}`, sourceId: source, position, role: 'assistant', text, capturedAt: at });
  const jobs = makeAIJobs({ store, now: () => at, ...(queue && { queue: async () => queue }),
    provider: { model: () => 'test-only', async run(purpose, context) {
      if (purpose === 'quick') read.push([context.root, ...context.messages.map(m => m.data.text)]);
      return { projected: true, ops: [], priority: { orderedTaskIds: [] } };
    } } });
  t.after(async () => { await jobs.close(); store.close(); });
  return { store, jobs, read, card, session, say, wait: ms => { at += ms; }, now: () => at };
}

test('a session that moves to another card is not read again from its first message', async t => {
  const f = fixture(t);
  f.card('old'); f.card('new');
  f.session('s', 'old'); f.say('s', 0, '旧话'); f.say('s', 1, '旧结论');
  await f.jobs.ensureFresh('old', 'focus');
  f.session('s', 'new');
  assert.equal(quickContext(f.store, 'new', null, new Map()).messages.length, 0);
  f.wait(MINUTE); f.say('s', 2, '新进展');
  await f.jobs.ensureFresh('new', 'focus');
  assert.deepEqual(f.read, [['old', '旧话', '旧结论'], ['new', '新进展']]);
});

test('a card does not read the conversation that belongs to the card above it', async t => {
  const f = fixture(t);
  f.card('top'); f.card('step', 'top');
  f.session('s', 'top'); f.say('s', 0, '上级的话');
  await f.jobs.ensureFresh('step', 'focus');
  assert.deepEqual(f.read, []);
  await f.jobs.ensureFresh('top', 'focus');
  assert.deepEqual(f.read, [['top', '上级的话']]);
});

test('with a whole category as the main task every message is read exactly once', async t => {
  const f = fixture(t, { mainId: 'jobs' });
  f.card('jobs', null, 'Project'); f.card('cv', 'jobs'); f.card('mail', 'jobs');
  f.session('a', 'cv', { latestReplyAt: f.now() }); f.say('a', 0, '简历');
  f.session('b', 'mail', { latestReplyAt: f.now() }); f.say('b', 0, '邮件');
  f.session('c', 'jobs', { latestReplyAt: f.now() }); f.say('c', 0, '挂在大类上');
  for (let i = 0; i < 6; i++) { f.wait(11 * MINUTE); await f.jobs.tick({ wait: true }); }
  assert.deepEqual(f.read.flatMap(row => row.slice(1)).sort(), ['挂在大类上', '简历', '邮件'].sort());
  assert.ok(f.read.some(row => row[0] === 'mail'));  // 各读各的卡，不是整个大类一锅端
});
