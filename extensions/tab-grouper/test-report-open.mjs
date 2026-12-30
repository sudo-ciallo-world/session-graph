import fs from 'node:fs'; import vm from 'node:vm'; import assert from 'node:assert';
const src = fs.readFileSync(new URL('./report-open.js', import.meta.url), 'utf8');
const F = 'file:///X:/projects/research-build/x/%E7%AD%94%E9%A2%98.html', H = 'http://127.0.0.1:9872/hub/f/research-build/x/a.html';
function boot({ reply = { ok: true, json: async () => ({ url: H }) }, now = F } = {}) {
  const calls = [], asked = []; let upd;
  const chrome = { tabs: { onUpdated: { addListener: f => { upd = f; } }, onCreated: { addListener() {} }, get: async () => ({ url: now }), update: async (id, o) => calls.push([id, o.url]) }, storage: { local: { set: async () => {} } } };
  vm.runInContext(src, vm.createContext({ chrome, fetch: async u => { asked.push(u); if (reply instanceof Error) throw reply; return reply; }, AbortController, setTimeout, clearTimeout, Date }));
  return { calls, asked, go: async u => { upd(7, { url: u }); await new Promise(r => setTimeout(r, 20)); } };
}
{ const b = boot(); await b.go(F); assert.equal(b.asked[0], 'http://127.0.0.1:9872/hub/where?p=' + encodeURIComponent('X:/projects/research-build/x/答题.html')); assert.deepEqual(b.calls, [[7, H]]); }
{ const b = boot({ now: F + '#q3' }); await b.go(F + '#q3'); assert.equal(b.calls[0][1], H + '#q3'); }
{ const b = boot(); for (const u of ['https://a.com/x.html', 'file:///F:/a.pdf', H, 'file:///F:/dir/']) await b.go(u); assert.equal(b.asked.length, 0); }
{ const b = boot({ reply: { ok: false } }); await b.go(F); assert.equal(b.calls.length, 0); }
{ const b = boot({ reply: new Error('没开') }); await b.go(F); assert.equal(b.calls.length, 0); }
{ const b = boot({ now: 'https://别处' }); await b.go(F); assert.equal(b.calls.length, 0); }
{ const b = boot({ reply: { ok: true, json: async () => ({ url: 'https://evil.example/' }) } }); await b.go(F); assert.equal(b.calls.length, 0); }
console.log('ok');
