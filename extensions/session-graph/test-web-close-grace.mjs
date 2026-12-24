import test from 'node:test';
import assert from 'node:assert/strict';
import { webCloseGrace, WEB_CLOSE_KEY, WEB_CLOSE_ALARM, WEB_CLOSE_DELAY } from './web-close-grace.js';

const link = (id, fields = {}) => ({ url: 'https://chatgpt.com/c/' + id, ...fields });
const claude = (id, fields = {}) => ({ url: 'https://claude.ai/chat/' + id, ...fields });
function rig() {
  let at = 1_000_000, list = [], wins = [1, 2], sent = [], failure = false, noQuery = false, next = 0;
  let store = {}, alarms = new Map(), posts = 0;
  const chrome = { tabs: { query: async () => {
    if (noQuery) throw TypeError('tabs unavailable');
    return structuredClone(list);
  } }, windows: { getAll: async () => wins.map(id => ({ id })) },
  storage: { session: { get: async () => structuredClone(store), set: async v => Object.assign(store, structuredClone(v)) }},
  alarms: { create: async (name,x) => alarms.set(name,x), clear: async name => alarms.delete(name) } };
  const make = () => webCloseGrace({chrome, now:() => at,
    uuid:() => '00000000-0000-4000-8000-' + String(++next).padStart(12,'0'),
    send:async item => { posts++; if (failure) throw TypeError('SG offline'); sent.push(item); return {ok:true}; } });
  let worker = make();
  return { get worker(){return worker;}, get at(){return at;}, get queue(){return store[WEB_CLOSE_KEY] || [];},
    get posts(){return posts;}, get sent(){return sent;}, get alarm(){return alarms.get(WEB_CLOSE_ALARM);},
    advance:ms => {at+=ms;}, view:tabs => {list=tabs;}, windows:ids => {wins=ids;}, failing:value => {failure=value;},
    badRead:value => {noQuery=value;}, sleep:() => {worker=make();},
    restart:() => {store={}; worker=make();},
    remove:(id, opts={}) => worker.removed(id,{windowId:1,isWindowClosing:false,closedAt:at,...opts}),
    check:() => worker.check() };
}

test('5 minutes not 4:59.999; same worker session survives sleep; event submitted once', async () => {
  const b=rig();
  const closedAt=b.at;
  await b.remove('gpt-case');
  assert.equal(b.alarm.when,closedAt+WEB_CLOSE_DELAY);
  b.advance(WEB_CLOSE_DELAY-1);
  await b.check(); assert.equal(b.sent.length,0);
  b.sleep(); b.advance(1);
  await b.check(); await b.check();
  assert.equal(b.sent.length,1); assert.equal(b.queue.length,0);
  assert.deepEqual(b.sent[0].payload,{source:'web',conversationId:'gpt-case',state:'closed',
    webCloseEvidence:{version:1,kind:'tab-removed',closedAt,checkedAt:closedAt+WEB_CLOSE_DELAY}});
});

test('accidental close/reopen, then close again uses a fresh full 5 minutes', async () => {
  const b=rig(); await b.remove('case');
  b.advance(1000); await b.worker.reopened(link('case'));
  assert.equal(b.queue.length,0);
  b.advance(1000); await b.remove('case');
  b.advance(WEB_CLOSE_DELAY-2000); await b.check(); assert.equal(b.sent.length,0);
  b.advance(2000); await b.check(); assert.equal(b.sent.length,1);
});

test('same ID open in a different window, discarded or only pendingUrl, never completes', async () => {
  for (const duplicate of [
    link('case',{windowId:2}), link('case',{discarded:true,url:'',pendingUrl:'https://chatgpt.com/c/case'}),
    link('case',{windowId:2,frozen:true,url:'https://chat.openai.com/c/case?alternate=1'})
  ]) {
    const b=rig(); b.view([duplicate]); await b.remove('case');
    b.advance(WEB_CLOSE_DELAY); await b.check();
    assert.equal(b.posts,0); assert.equal(b.queue.length,0);
  }
  const b=rig(); await b.remove('claude:case'); b.view([claude('case',{windowId:2})]);
  b.advance(WEB_CLOSE_DELAY); await b.check();
  assert.equal(b.posts,0); assert.equal(b.queue.length,0);
});

test('close one browser window while another still exists only; browser exit/restart is not a close', async () => {
  const one=rig(); await one.remove('keep',{isWindowClosing:true});
  assert.equal(one.queue.length,1); one.advance(WEB_CLOSE_DELAY); await one.check(); assert.equal(one.sent.length,1);
  const last=rig(); last.windows([1]); await last.remove('last',{isWindowClosing:true});
  last.windows([]); await last.check(); assert.equal(last.queue.length,0);
  const restart=rig(); await restart.remove('case'); restart.restart();
  restart.advance(WEB_CLOSE_DELAY); await restart.check(); assert.equal(restart.sent.length,0);
  const background=rig(); await background.remove('case'); background.windows([]); await background.worker.windowRemoved();
  background.windows([3]); background.advance(WEB_CLOSE_DELAY); await background.check(); assert.equal(background.sent.length,0);
});

test('an offline SG retry must inspect actual tabs again; no stale request is replayed', async () => {
  const b=rig(); await b.remove('case'); b.advance(WEB_CLOSE_DELAY); b.failing(true); await b.check();
  assert.equal(b.posts,1); assert.equal(b.queue.length,1);
  b.failing(false); b.view([link('case')]); b.advance(30_000);
  await b.check(); assert.equal(b.posts,1); assert.equal(b.queue.length,0);
  const c=rig(); await c.remove('case'); c.advance(WEB_CLOSE_DELAY); c.failing(true); await c.check();
  c.failing(false); c.advance(30_000); await c.check(); assert.equal(c.posts,2); assert.equal(c.sent.length,1);
});

test('missing browser evidence, failed tab query, and content-only activity cannot create a close', async () => {
  const b=rig(); b.badRead(true); await assert.rejects(b.remove('case'));
  b.badRead(false); b.advance(WEB_CLOSE_DELAY); await b.check(); assert.equal(b.posts,0);
  await b.worker.reopened(link('case')); b.advance(WEB_CLOSE_DELAY); await b.check(); assert.equal(b.posts,0);
});
