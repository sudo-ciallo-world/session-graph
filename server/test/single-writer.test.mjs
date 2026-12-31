import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { Store } from '../store.mjs';
import { Journal } from '../journal.mjs';
import { restore } from '../restore.mjs';
import { takeSnapshot } from '../snapshots.mjs';

const entry = process.env.SG_SERVER_ENTRY || fileURLToPath(new URL('../server.mjs', import.meta.url));
const node = i => ({ entity: 'nodes', id: 'n' + i, expectedVersion: 0, data: { id: 'n' + i, title: 't' + i, status: 'waiting' } });
const rows = dir => readdirSync(dir).filter(x => x.endsWith('.jsonl')).sort()
  .flatMap(x => readFileSync(join(dir, x), 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)));

async function freePort() {
  const s = createServer().listen(0, '127.0.0.1'); await once(s, 'listening');
  const { port } = s.address(); s.close(); await once(s, 'close'); return port;
}
function start(config) {
  const cp = spawn(process.execPath, ['--no-warnings', entry], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, SG_CORE_BOOTSTRAP: JSON.stringify(config) } });
  cp.text = ''; cp.stdout.on('data', x => { cp.text += x; }); cp.stderr.on('data', x => { cp.text += x; });
  cp.done = once(cp, 'exit').then(([code]) => ({ code }));
  cp.ready = new Promise(resolve => cp.stdout.on('data', () => cp.text.includes('"listening"') && resolve('ready')));
  return cp;
}

test('services started together append each change once; a killed owner releases the database', { timeout: 120_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sg-writer-')), database = join(dir, 'sg.sqlite3'), journalDirectory = join(dir, 'journal');
  const seed = new Store(database);
  for (let i = 0; i < 1500; i++) seed.apply([node(i)]);
  seed.close();
  const config = { token: 'T'.repeat(43), port: await freePort(), database, journalDirectory, writerWaitMs: 1500,
    snapshotDirectory: join(dir, 'snapshots'), coldDirectory: join(dir, 'cold'), migrationDirectory: join(dir, 'migration') };
  const group = [start(config), start(config), start(config)];
  try {
    const first = await Promise.race(group.map(cp => cp.ready.then(() => cp)));
    const losers = group.filter(cp => cp !== first);
    for (const cp of losers) assert.notEqual((await cp.done).code, 0);
    assert.deepEqual(rows(journalDirectory).map(x => x.seq), Array.from({ length: 1500 }, (_, i) => i + 1));
    for (const cp of losers) assert.match(cp.text, /SG_WRITER_BUSY/);
    first.kill('SIGKILL'); await first.done;
    const next = start(config); group.push(next);
    assert.equal(await Promise.race([next.ready, next.done]), 'ready');
  } finally { for (const cp of group) cp.kill('SIGKILL'); await Promise.all(group.map(cp => cp.done)); }
});

test('restore skips exact repeats and still rejects a changed repeat', async () => {
  let time = 1_800_000_000_000;
  const dir = mkdtempSync(join(tmpdir(), 'sg-repeat-')), path = join(dir, 'sg.sqlite3'), directory = join(dir, 'snapshots');
  const journalDirectory = join(dir, 'journal'), journal = new Journal(journalDirectory);
  const store = new Store(path, { journal, clock: () => time });
  try {
    store.apply([node(0)]);
    await takeSnapshot(path, directory);
    time += 1000; store.apply([node(1), node(2)]);
    time += 1000; store.apply([node(3)]);
    const file = join(journalDirectory, readdirSync(journalDirectory)[0]);
    const lines = readFileSync(file, 'utf8').trim().split('\n');
    // Same interleaving as 2026-12-30: a repeat inside an open transaction, then a repeat of committed rows.
    const repeated = [lines[0], lines[1], lines[1], lines[2], lines[1], lines[2], lines[3], lines[3]];
    writeFileSync(file, repeated.join('\n') + '\n');
    const info = await restore({ directory, journalDirectory, target: join(dir, 'ok.sqlite3'), at: time });
    assert.equal(info.seq, 4);
    const copy = new Store(join(dir, 'ok.sqlite3'));
    try { for (let i = 0; i < 4; i++) assert.deepEqual(copy.row('nodes', 'n' + i), store.row('nodes', 'n' + i)); } finally { copy.close(); }
    const changed = JSON.parse(lines[2]); changed.after_json = changed.after_json.replace('t2', 'tX');
    appendFileSync(file, JSON.stringify(changed) + '\n');
    await assert.rejects(restore({ directory, journalDirectory, target: join(dir, 'bad.sqlite3'), at: time }), /does not match|different/);
    const open = [lines[0], lines[1], lines[1].replace('t1', 'tX'), lines[2], lines[3]];
    writeFileSync(file, open.join('\n') + '\n');
    await assert.rejects(restore({ directory, journalDirectory, target: join(dir, 'bad2.sqlite3'), at: time }), /different/);
  } finally { store.close(); }
});
