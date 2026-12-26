// Run with: node --test test-bg-open.mjs. Never connects to the user's browser.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('./bg-open.js', import.meta.url), 'utf8');
const playlist = 'https://www.bilibili.com/list/ml1000003172';
const command = playlist + '?bvid=BV1mV411X7DZ&autoplay=1&ff_autoplay=1&ff_reuse=1';
const tab = (id, url, props = {}) => ({ id, windowId: id + 3, url, ...props });

function fixture(tabs, hour = 15) {
  const state = {};
  let receive, sequence = 0;
  const calls = [], replies = [];
  const event = { addListener() {} };
  const port = {
    onMessage: { addListener(fn) { receive = fn; } }, onDisconnect: event,
    postMessage: reply => replies.push({ ...reply })
  };
  const chrome = {
    runtime: { connectNative: () => port, onStartup: event },
    storage: { local: { set: async v => Object.assign(state, v) } },
    alarms: { get: async () => true, onAlarm: event },
    windows: {
      getLastFocused: async () => ({ id: 5, type: 'normal' }),
      update: async (id, change) => calls.push(['window', id, { ...change }])
    },
    tabs: {
      query: async () => [...tabs],
      get: async id => tabs.find(t => t.id === id),
      sendMessage: async (id, message, opts) => {
        calls.push(['play', id, message.type, opts.frameId]);
        return 'playing';
      },
      update: async (id, change) => {
        calls.push(['activate', id, { ...change }]);
        return tabs.find(t => t.id === id);
      },
      create: async params => {
        calls.push(['create', { ...params }]);
        const t = tab(500, '', { pendingUrl: params.url });
        tabs.push(t);
        return t;
      }
    }
  };
  vm.runInNewContext(source, { URL, chrome, Date: class extends Date { getHours() { return hour; } } });
  const send = async (url = command) => receive({ id: ++sequence, url });
  return { calls, replies, send, chrome, status: () => state['bgOpen:lastPlaylist']?.status };
}

test('different track, trailing slash and other window: one play message, no focus or navigation', async () => {
  const x = fixture([tab(11, playlist + '?bvid=last', { lastAccessed: 999 }),
    tab(22, playlist + '/?bvid=now#t=21', { audible: true }), tab(33, 'https://www.bilibili.com/video/else')]);
  await x.send();
  assert.deepEqual(x.calls, [['play', 22, 'bgOpen:playPlaylist', 0]]);
  assert.equal(x.replies[0].ok, true);
});

test('if paused, prefer the most recently used match, including bare host and no launch flags', async () => {
  const x = fixture([tab(1, playlist), tab(2, 'https://bilibili.com/list/ml1000003172?oid=333', { lastAccessed: 44 })]);
  await x.send();
  assert.deepEqual(x.calls, [['play', 2, 'bgOpen:playPlaylist', 0]]);
});

test('absent/closed/invalid/private/discarded/navigating tabs: no fallback', async () => {
  const x = fixture([tab(1, playlist + '9'), tab(2, 'https://www.bilibili.com/video/BV1mV411X7DZ'),
    tab(3, playlist.replace('.com', '.com.example')), tab(4, playlist, { incognito: true }),
    tab(5, playlist, { pendingUrl: 'https://www.bilibili.com/' }), tab(6, playlist + '/extra'),
    tab(7, playlist, { discarded: true }), tab(8, playlist, { frozen: true }), tab(9, '', { pendingUrl: playlist })]);
  await x.send();
  assert.deepEqual(x.calls, []);
  assert.equal(x.status(), 'no-playlist');
  assert.equal(x.replies[0].ok, false);
});

test('concurrent requests are coalesced; no playlist means no new tab', async () => {
  for (const tabs of [[], [tab(8, playlist)]]) {
    const x = fixture(tabs);
    await Promise.all([x.send(), x.send(), x.send()]);
    assert.equal(x.calls.length, tabs.length);
    assert.equal(x.replies.length, 3);
    assert.ok(x.replies.every(r => r.ok === !!tabs.length));
  }
});

test('recheck on close and fail closed on query error or missing content script', async () => {
  const tabs = [tab(8, playlist, { audible: true }), tab(9, playlist)];
  const x = fixture(tabs);
  x.chrome.tabs.get = async id => { if (id === 8) { tabs.shift(); throw Error('gone'); } return tabs[0]; };
  await x.send();
  assert.deepEqual(x.calls, [['play', 9, 'bgOpen:playPlaylist', 0]]);
  x.chrome.tabs.sendMessage = async () => { throw Error('no listener'); };
  await x.send();
  assert.equal(x.status(), 'listener-unavailable');
  x.chrome.tabs.query = async () => { throw Error('temporarily unavailable'); };
  await x.send();
  assert.equal(x.status(), 'query-failed');
  assert.deepEqual(x.replies.map(r => r.ok), [true, false, false]);
  assert.equal(x.calls.length, 1);
});

test('other sound, quiet hours, playback refusal: never open, navigate or activate', async () => {
  const y = fixture([tab(1,playlist), tab(2,'https://example.com',{audible:true})]);
  await y.send();
  assert.equal(y.status(), 'other-audio');
  assert.deepEqual(y.calls, []);
  for (const h of [2, 9]) {
    const x = fixture([tab(1, playlist)], h);
    await x.send();
    assert.equal(x.status(), 'quiet-hours');
    assert.deepEqual(x.calls, []);
  }
  for (const h of [1, 10]) {
    const x = fixture([tab(1, playlist)], h);
    x.chrome.tabs.sendMessage = async () => 'autoplay-blocked';
    await x.send();
    assert.equal(x.replies[0].ok, false);
    assert.equal(x.status(), 'autoplay-blocked');
    assert.deepEqual(x.calls, []);
  }
});

test('ordinary background opening stays unchanged even for an unmarked link to this playlist', async () => {
  const x = fixture([tab(88, playlist)]);
  for (const url of [playlist, command.replace('&ff_reuse=1', ''), command.replace('3172', '3173'), 'https://example.org/report']) {
    await x.send(url);
    assert.deepEqual(x.calls.at(-1), ['create', { url, active: false, windowId: 5 }]);
  }
  assert.equal(x.calls.length, 4);
});


const listener = readFileSync(new URL('./playlist-control.js', import.meta.url), 'utf8');
function page({ url = playlist, media, hour = 15 } = {}) {
  const window = {}; window.top = window;
  let receive;
  const chrome = {runtime:{id: 'grouper', onMessage: { addListener(fn) { receive = fn; } }}};
  const location = new URL(url);
  vm.runInNewContext(listener, { chrome, window, location, document:{querySelector:()=>media, dispatchEvent:()=>true}, Event,
    Date: class extends Date { getHours() { return hour; } }, setTimeout, clearTimeout });
  const send = (sender = {id:'grouper'}) => new Promise(resolve => {
    if (!receive?.({type:'bgOpen:playPlaylist'}, sender, resolve)) resolve('ignored');
  });
  return { send, location };
}

test('resume once from the same track and position, no seeking, mute change or toggle', async () => {
  const media = {paused:true, readyState:4, muted:true, currentTime:71, plays:0,
    play() { this.plays++; this.paused = false; return Promise.resolve(); }};
  const p = page({media});
  assert.equal(await p.send(), 'playing');
  assert.equal(await p.send(), 'already-playing');
  assert.equal(media.plays, 1);
  assert.equal(media.currentTime, 71);
  assert.equal(media.muted, true);
  assert.equal(p.location.href, playlist);
});

test('guard the actual page, sender and timing even when the selected tab changes', async () => {
  const media = {paused:true, plays:0, play() { this.plays++; }};
  const p = page({media});
  assert.equal(await p.send({id:'other'}), 'ignored');
  assert.equal(await p.send({id:'grouper',tab:{}}), 'ignored');
  p.location.pathname += '4';
  assert.equal(await p.send(), 'left-playlist');
  assert.equal(await page({media,hour:3}).send(), 'quiet-hours');
  assert.equal(await page({media,url:playlist + '3'}).send(), 'ignored');
  assert.equal(await page({media:{...media,ended:true}}).send(), 'finished');
  assert.equal(await page().send(), 'player-unavailable');
  assert.equal(await page({media:{...media,paused:false,readyState:0}}).send(), 'unconfirmed');
  assert.equal(media.plays, 0);
});

test('autoplay denial is a failed attempt, not a reason to take focus', async () => {
  const media = {paused:true, play() { return Promise.reject({name:'NotAllowedError'}); }};
  assert.equal(await page({media}).send(), 'autoplay-blocked');
  assert.equal(media.paused, true);
});

test('manifest grants no broad Bilibili host or scripting capability; top frame only', () => {
  const m = JSON.parse(readFileSync(new URL('./manifest.json', import.meta.url), 'utf8'));
  assert.ok(!m.permissions.includes('scripting'));
  assert.ok(m.host_permissions.every(x => !x.includes('bilibili')));
  assert.equal(m.content_scripts.length,1);
  const c=m.content_scripts[0];
  assert.ok(!c.all_frames && !c.match_about_blank && !c.match_origin_as_fallback);
  assert.deepEqual(c.matches, ['www.bilibili.com','bilibili.com'].flatMap(h =>
    ['', '/'].flatMap(s => ['', '?*'].map(q => 'https://' + h + '/list/ml1000003172' + s + q))));
});

test('player state reply: read-only, tells paused and silent apart, ignores web senders', async () => {
  const code = readFileSync(new URL('./playlist-control.js', import.meta.url), 'utf8');
  const video = { paused: false, ended: false, muted: false, volume: 0.2, play() { throw new Error('must not play'); } };
  let listen;
  const location = { origin: 'https://www.bilibili.com', pathname: '/list/ml1000003172' };
  const window = {}; window.top = window;
  vm.runInNewContext(code, { window, location, document: { querySelector: () => video },
    chrome: { runtime: { id: 'me', onMessage: { addListener: fn => { listen = fn; } } } } });
  const ask = (sender = { id: 'me' }) => { let r; listen({ type: 'bgOpen:state' }, sender, v => { r = v && { ...v }; }); return r; };
  assert.deepEqual(ask(), { playing: true, silent: false });
  video.volume = 0; assert.deepEqual(ask(), { playing: true, silent: true });
  video.paused = true; assert.equal(ask().playing, false);
  assert.equal(ask({ id: 'me', tab: {} }), undefined);
});

test('auto music: reports real status with its id, then checks once after 5 minutes', async () => {
  for (const [audible, expected] of [[true, 'still-playing'], [false, 'stopped']]) {
    const page = tab(8, playlist);
    const state = {}, posts = [], alarms = [], listeners = [];
    let receive;
    const chrome = {
      runtime: { connectNative: () => ({ onMessage: { addListener(fn) { receive = fn; } }, onDisconnect: { addListener() {} }, postMessage() {} }), onStartup: { addListener() {} } },
      storage: { local: { set: async v => Object.assign(state, v), get: async k => ({ [k]: state[k] }), remove: async k => { delete state[k]; } } },
      alarms: { get: async () => true, create: async (name, o) => alarms.push([name, o.delayInMinutes]), onAlarm: { addListener: fn => listeners.push(fn) } },
      tabs: { query: async () => [page], get: async () => page, sendMessage: async () => 'playing' }
    };
    const fetch = async (url, o) => { posts.push([url, JSON.parse(o.body)]); };
    vm.runInNewContext(source, { URL, chrome, fetch, Date: class extends Date { getHours() { return 15; } } });
    await receive({ id: 1, url: command + '&ff_src=1790000000' });
    await new Promise(r => setTimeout(r, 5));
    assert.deepEqual(posts.map(p => p[1]), [{ id: 1790000000, status: 'playing' }]);
    assert.deepEqual(alarms, [['bg-open-music-check', 5]]);
    page.audible = audible;
    for (let i = 0; i < 2; i++) { listeners.forEach(fn => fn({ name: 'bg-open-music-check' })); await new Promise(r => setTimeout(r, 5)); }
    assert.deepEqual(posts.slice(1).map(p => p[1]), [{ id: 1790000000, status: expected }]);
    // 招式自己放的歌没有编号，不回报
    await receive({ id: 2, url: command });
    await new Promise(r => setTimeout(r, 5));
    assert.equal(posts.length, 2);
  }
});
