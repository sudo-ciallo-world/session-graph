// Run with: node --test test-bg-open.mjs. Never connects to the user's browser.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('./bg-open.js', import.meta.url), 'utf8');
const playlist = 'https://www.bilibili.com/list/ml1000003172';
const command = playlist + '?bvid=BV1mV411X7DZ&autoplay=1&ff_autoplay=1&ff_reuse=1';
const tab = (id, url, props = {}) => ({ id, windowId: id + 3, url, ...props });

function fixture(tabs, hour = 15, { now = () => Date.now() } = {}) {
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
      reload: async id => {
        calls.push(['reload', id]);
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
  const FakeDate = class extends Date {
    getHours() { return hour; }
    static now() { return now(); }
  };
  vm.runInNewContext(source, { URL, chrome, Date: FakeDate, setTimeout: fn => { fn(); return 0; } });
  const send = async (url = command) => receive({ id: ++sequence, url });
  return { calls, replies, send, chrome, state, status: () => state['bgOpen:lastPlaylist']?.status };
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

test('recheck on close and fail closed on query error or missing content script when still unavailable after reload', async () => {
  const tabs = [tab(8, playlist, { audible: true }), tab(9, playlist)];
  const x = fixture(tabs);
  x.chrome.tabs.get = async id => { if (id === 8) { tabs.shift(); throw Error('gone'); } return tabs[0]; };
  await x.send();
  assert.deepEqual(x.calls, [['play', 9, 'bgOpen:playPlaylist', 0]]);
  x.chrome.tabs.sendMessage = async () => { throw Error('no listener'); };
  await x.send();
  assert.equal(x.status(), 'listener-unavailable');
  assert.deepEqual(x.calls, [['play', 9, 'bgOpen:playPlaylist', 0], ['reload', 9]]);
  // Cooldown prevents reloading again immediately
  await x.send();
  assert.equal(x.status(), 'listener-unavailable');
  assert.deepEqual(x.calls, [['play', 9, 'bgOpen:playPlaylist', 0], ['reload', 9]]);
  x.chrome.tabs.query = async () => { throw Error('temporarily unavailable'); };
  await x.send();
  assert.equal(x.status(), 'query-failed');
  assert.deepEqual(x.replies.map(r => r.ok), [true, false, false, false]);
});

test('disconnected silent tab reloads once in background and resumes playback without activating', async () => {
  let clock = 1_000_000;
  const tabs = [tab(12, playlist + '?bvid=BV1xx', { audible: false })];
  const x = fixture(tabs, 15, { now: () => clock });
  const responses = [
    () => { throw Error('no listener'); }, // initial sendMessage -> triggers reload
    () => { throw Error('loading'); },     // poll 1: content script not injected yet
    () => 'player-unavailable',            // poll 2: SPA booting
    () => 'play-failed',                   // poll 3: MSE attaching
    () => 'already-playing'                // poll 4: Bilibili autoplayed after reload -> normalized to playing
  ];
  let idx = 0;
  x.chrome.tabs.sendMessage = async (id, msg) => {
    x.calls.push(['play', id, msg.type]);
    clock += 500;
    return responses[idx++]();
  };
  await x.send();
  assert.equal(x.status(), 'playing');
  assert.equal(x.replies[0].ok, true);
  assert.deepEqual(x.calls.filter(c => c[0] === 'reload'), [['reload', 12]]);
  assert.equal(x.calls.filter(c => c[0] === 'activate' || c[0] === 'window' || c[0] === 'create').length, 0);
});

test('disconnected audible tab and probe never reload', async () => {
  const tabs = [tab(15, playlist, { audible: true })];
  const x = fixture(tabs);
  x.chrome.tabs.sendMessage = async () => { throw Error('no listener'); };
  await x.send();
  assert.equal(x.status(), 'listener-unavailable');
  assert.deepEqual(x.calls, []);

  // Even when silent, probe must never reload
  tabs[0].audible = false;
  await x.send(playlist + '?ff_probe=1');
  assert.equal(x.state['bgOpen:lastProbe']?.status, 'listener-unavailable');
  assert.deepEqual(x.calls, []);
});

test('abort reload wait if user navigates away or another tab becomes audible', async () => {
  const tabs1 = [tab(20, playlist)];
  const x1 = fixture(tabs1);
  let step1 = 0;
  x1.chrome.tabs.sendMessage = async () => {
    step1++;
    if (step1 === 1) throw Error('no listener');
    throw Error('should not play after navigating away');
  };
  x1.chrome.tabs.reload = async id => {
    x1.calls.push(['reload', id]);
    tabs1[0].url = 'https://www.bilibili.com/video/BV1other';
  };
  await x1.send();
  assert.equal(x1.status(), 'left-playlist');
  assert.equal(step1, 1);

  const tabs2 = [tab(21, playlist), tab(22, 'https://www.youtube.com/watch?v=1', { audible: false })];
  const x2 = fixture(tabs2);
  let step2 = 0;
  x2.chrome.tabs.sendMessage = async () => {
    step2++;
    if (step2 === 1) throw Error('no listener');
    throw Error('should not play while other audio is playing');
  };
  x2.chrome.tabs.reload = async id => {
    x2.calls.push(['reload', id]);
    tabs2[1].audible = true;
  };
  await x2.send();
  assert.equal(x2.status(), 'other-audio');
  assert.equal(step2, 1);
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
  assert.equal(await page({media:{...media,paused:true,readyState:1}}).send(), 'player-unavailable');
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
