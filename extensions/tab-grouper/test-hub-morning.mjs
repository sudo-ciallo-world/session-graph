import fs from 'node:fs'; import vm from 'node:vm'; import assert from 'node:assert';
const src = fs.readFileSync(new URL('./hub-morning.js', import.meta.url), 'utf8');
function boot({ now, tabs = [], store = {}, focused = false }) {
  const calls = []; const alarms = {}; let onAlarm;
  class FakeDate extends Date { constructor(...a) { a.length ? super(...a) : super(now.v); } static now() { return now.v; } }
  const chrome = {
    alarms: { get: async n => alarms[n], create: async (n, o) => { alarms[n] = { name: n, scheduledTime: o.when }; }, onAlarm: { addListener: f => { onAlarm = f; } } },
    runtime: { onStartup: { addListener() {} } },
    storage: { local: { get: async k => ({ [k]: store[k] }), set: async o => Object.assign(store, o) } },
    tabs: { query: async () => tabs, update: async (id, o) => { calls.push(['update', id, o]); return { id, windowId: 1 }; }, create: async o => { calls.push(['create', o]); return { id: 99, windowId: 1 }; } },
    windows: { getLastFocused: async () => ({ id: 1, type: 'normal' }), get: async () => ({ id: 1, focused }), update: async (id, o) => { calls.push(['win', o]); } }
  };
  const ctx = vm.createContext({ chrome, Date: FakeDate, URL, console }); vm.runInContext(src, ctx);
  return { calls, alarms, store, fire: () => onAlarm({ name: 'hub-morning' }) };
}
const tick = () => new Promise(r => setTimeout(r, 20));
const at = (d, h, m = 0) => new Date(2026, 11, d, h, m).getTime();
{ const now = { v: at(23, 21) }; const b = boot({ now }); await tick();
  assert.equal(b.calls.length, 0); assert.equal(b.store['hubMorning:last'].day, '2026-12-23');
  assert.equal(b.alarms['hub-morning'].scheduledTime, at(24, 11));
  now.v = at(24, 11); await b.fire(); await tick();
  assert.equal(b.calls[0][0], 'create'); assert.equal(b.calls[0][1].url, 'http://127.0.0.1:9871/#reports');
  assert.deepEqual({ ...b.calls[1][1] }, { drawAttention: true }); assert.equal(b.alarms['hub-morning'].scheduledTime, at(25, 11));
  await b.fire(); await tick(); assert.equal(b.calls.length, 2); }
{ const b = boot({ now: { v: at(24, 14) }, focused: true, store: { 'hubMorning:last': { day: '2026-12-23' } },
    tabs: [{ id: 1, url: 'http://127.0.0.1:9871/hub/f/x.html', lastAccessed: 9 }, { id: 2, url: 'http://127.0.0.1:9871/#p/job', lastAccessed: 3 }, { id: 3, url: 'http://127.0.0.1:9871/#home', lastAccessed: 5 }] });
  await tick(); assert.equal(b.calls.length, 1); assert.equal(b.calls[0][1], 3); assert.equal(b.calls[0][2].url, 'http://127.0.0.1:9871/#reports'); }
{ const b = boot({ now: { v: at(24, 9) }, store: { 'hubMorning:last': { day: '2026-12-23' } } }); await tick(); assert.equal(b.calls.length, 0); }
console.log('ok');
