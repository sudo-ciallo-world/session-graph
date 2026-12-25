import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../store.mjs';
import { herdrReader } from '../herdr-feed.mjs';
import { overlayView } from '../step-sync.mjs';

test('a lost final event refreshes only the outstanding turn', async t => {
  const root = mkdtempSync(join(tmpdir(), 'herdr-timeout-'));
  const store = new Store(join(root, 'test.sqlite'));
  let passes = 0;
  const waits = [];
  const feed = herdrReader({ store, request: async (route, input, signal) => {
    if (route === '/herdr/changes') {
      waits.push(input.waitSeconds);
      if (!passes) return { changed: true, seq: 1 };
      if (passes === 1) {
        await new Promise(resolve => setTimeout(resolve, input.waitSeconds * 1000));
        return { changed: false, seq: 1 };
      }
      return new Promise(resolve => signal.addEventListener('abort', () => resolve({ changed: false })));
    }
    if (route === '/herdr/sessions') return { complete: true, sessions: [
      { id: 'real', agent: 'agy', state: ++passes === 1 ? 'working' : 'idle', background: true }] };
    return { complete: true, messages: [] };
  } });
  t.after(async () => { await feed.close(); store.close(); rmSync(root, { recursive: true }); });
  feed.start();
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal(store.panelSidebar().pending.length, 0);
  const deadline = Date.now() + 12000;
  while (waits.length < 3 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 100));
  assert.deepEqual(waits, [20, 8, 20]);
  assert.equal(store.row('sessions', 'real').data.finishedWorkRound, 1);
});

for (const agent of ['claude', 'codex', 'agy']) {
  test(`${agent} background completion, focus and delayed capture are independent`, async t => {
    const root = mkdtempSync(join(tmpdir(), 'herdr-review-'));
    let now = Date.now(), resolve;
    const store = new Store(join(root, 'test.sqlite'), { clock: () => now });
    const feed = herdrReader({ store, request: () => new Promise(done => { resolve = done; }) });
    t.after(async () => { await feed.close(); store.close(); rmSync(root, { recursive: true }); });
    const target = { paneId: 'w1:p1', terminalId: 'term', sessionId: 'session' };
    const push = (state, focused = false, background = false) => feed.inventory({
      complete: true, observedAt: now, sessions: [{ id: 'real', agent, ...target, state, focused, background }],
    });
    await push('idle');
    // Codex completed between inventories; agy goes directly back to idle.
    if (agent !== 'codex') await push('working');
    now += 9000;
    const end = agent === 'agy' ? 'idle' : 'done';
    await push(end, false, true);
    await push(end, false, true);
    assert.equal(overlayView(store).sessions[0].background, true);
    assert.deepEqual(store.panelSidebar().pending.map(row => row.focus.target), [target]);
    await push('idle', true, true);
    resolve({ complete: true, messages: [{ id: 'answer', role: 'assistant', text: 'answer' }] });
    await new Promise(done => setImmediate(done));
    await push('idle', false);
    assert.equal(store.panelSidebar().pending.length, 0);
    assert.equal(store.row('sessions', 'real').data.finishedWorkRound, 1);
  });
}
