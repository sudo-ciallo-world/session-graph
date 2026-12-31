// 「完成历史」读的是 /cards/finished：翻页不重不漏，搜索能找到子卡、对话名称和归档的老卡。
import test from 'node:test'; import assert from 'node:assert/strict'; import { mkdtempSync, rmSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path';
import { Store } from '../store.mjs'; import { finishedTasks } from '../ui-reads.mjs';

const setup = () => {
  const directory = mkdtempSync(join(tmpdir(), 'sg-finished-')), store = new Store(join(directory, 'sg.sqlite3'));
  const row = store.db.prepare('INSERT INTO nodes(id,version,data,deleted,status,visible,parent,title,summary,updated) VALUES (?,1,?,0,?,?,?,?,?,?)');
  const put = (id, type, status, acceptedAt, extra = {}) => row.run(id, JSON.stringify({ id, type, status, title: extra.title ?? id, summary: extra.summary ?? '',
    parentId: extra.parentId ?? null, ...(acceptedAt && { acceptedAt }), ...extra }), status, +(status !== 'completed'), extra.parentId ?? null, extra.title ?? id, extra.summary ?? '', acceptedAt || 1);
  return { store, put, close() { store.close(); rmSync(directory, { recursive: true, force: true }); } };
};

test('history pages newest first without gaps or repeats, tasks only', () => {
  const { store, put, close } = setup();
  try {
    // 130 个任务里每 3 个同一时刻验收，翻页正好切在同一时刻中间也不能漏。
    for (let i = 0; i < 130; i++) put('t' + String(i).padStart(3, '0'), 'Task', 'completed', 1000 + Math.floor(i / 3));
    put('open', 'Task', 'unfinished', 0); put('answer', 'Conclusion', 'completed', 9999);
    const seen = []; let before = null, pages = 0;
    do { const page = finishedTasks(store, { before }); seen.push(...page.cards); before = page.next; pages++; } while (before);
    assert.equal(pages, 3); assert.equal(seen.length, 130); assert.equal(new Set(seen.map(card => card.id)).size, 130);
    assert.ok(seen.every((card, i) => !i || card.acceptedAt <= seen[i - 1].acceptedAt));
  } finally { close(); }
});

test('search finds sub-cards, chat names and archived cards, and names the source', () => {
  const { store, put, close } = setup();
  try {
    put('root', 'Task', 'unfinished', 0, { title: '天气小工具' });
    put('sub', 'Conclusion', 'completed', 500, { title: '缓存放十分钟', parentId: 'root' });
    put('session:claude:abc', 'Task', 'completed', 600, { title: '改首页', source: { conversationId: 'claude:abc', createdBy: 'web' } });
    store.db.prepare("INSERT INTO sessions(id,version,data,deleted,state) VALUES ('claude:abc',1,?,0,'closed')")
      .run(JSON.stringify({ title: '海报配色讨论', url: 'https://claude.ai/chat/abc', source: 'web' }));
    store.db.prepare("INSERT INTO meta(id,version,data,deleted) VALUES ('cold-card:old',1,?,0)")
      .run(JSON.stringify({ id: 'old', title: '100% 覆盖旧方案', summary: '', status: 'completed', version: 4, updatedAt: 5 }));
    assert.deepEqual(finishedTasks(store, { query: '十分钟' }).cards.map(card => [card.id, card.parentTitle]), [['sub', '天气小工具']]);
    const [chat] = finishedTasks(store, { query: '海报' }).cards;
    assert.deepEqual([chat.id, chat.conversationTitle, chat.url], ['session:claude:abc', '海报配色讨论', 'https://claude.ai/chat/abc']);
    assert.deepEqual(finishedTasks(store, { query: '100%' }).cards.map(card => [card.id, card.archived, card.version]), [['old', true, 4]]);
    assert.equal(finishedTasks(store, { query: '10%方' }).cards.length, 0);
  } finally { close(); }
});
