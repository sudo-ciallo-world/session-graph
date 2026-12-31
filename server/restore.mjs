import { constants, copyFileSync, createReadStream, mkdirSync, readdirSync, unlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { Store } from './store.mjs';
import { journalName, isJournal } from './journal.mjs';
import { listSnapshots } from './snapshots.mjs';

export async function restore({ directory, journalDirectory, target, at, allowEmpty = false }) {
  if (!Number.isSafeInteger(at) || at < 0) throw new Error('An explicit valid target time is required');
  const snapshot = listSnapshots(directory).find(item => item.at <= at);
  const files = readdirSync(journalDirectory).filter(isJournal).sort();
  if (!snapshot && !files.length && allowEmpty !== true) throw new Error('No recovery source');
  mkdirSync(dirname(target), { recursive: true });
  if (snapshot) copyFileSync(snapshot.path, target, constants.COPYFILE_EXCL);
  else {
    const { closeSync, openSync } = await import('node:fs');
    closeSync(openSync(target, 'wx'));
  }
  let store, complete = false;
  try {
    store = new Store(target);
    let transaction = [], current = store.now(), seq = current.seq;
    const start = current.at;
    const firstSeq = snapshot?.seq ?? 0;
    if (seq !== firstSeq || start !== (snapshot?.at ?? 0)) throw new Error('Snapshot filename does not match its contents');
    replay: for (const name of files.filter(name => name >= journalName(start) && name <= journalName(at))) {
      const input = createReadStream(join(journalDirectory, name));
      try {
        for await (const line of createInterface({ input, crlfDelay: Infinity })) {
          let row;
          try { row = JSON.parse(line); } catch { throw new Error('Incomplete journal; restore output must not be used'); }
          if (row.seq === firstSeq) store.verifyJournalRow(row);
          if (row.seq <= firstSeq) continue;
          if (row.at > at) break replay;
          if (row.seq <= seq) {
            // Two services started at once can append the same rows twice. Only an exact repeat may be skipped.
            const pending = transaction.find(item => item.seq === row.seq);
            if (pending ? JSON.stringify(pending) !== JSON.stringify(row) : row.seq <= store.now().floor) {
              throw new Error('Journal repeats a sequence with different or unverifiable contents; restore output must not be used');
            }
            if (!pending) store.verifyJournalRow(row);
            continue;
          }
          if (row.seq !== ++seq || journalName(row.at) !== name || row.at <= current.at ||
              (transaction.length && (row.tx !== transaction[0].tx || row.at !== transaction[0].at))) {
            throw new Error('Journal gap or incomplete transaction; restore output must not be used');
          }
          transaction.push(row);
          if (!row.end) continue;
          store.replay(transaction);
          transaction = [];
          current = store.now();
        }
      } finally { input.destroy(); }
    }
    if (transaction.length) throw new Error('Journal ends inside a transaction; restore output must not be used');
    if (!current.seq && allowEmpty !== true) throw new Error('Empty restore requires explicit allowEmpty');
    if (store.db.prepare('PRAGMA quick_check').get().quick_check !== 'ok') throw new Error('SQLite integrity check failed');
    complete = true;
    return { seq: current.seq, at: current.at, snapshot: firstSeq };
  } finally {
    store?.close();
    if (!complete) unlinkSync(target);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [directory, journalDirectory, target, timestamp, flag] = process.argv.slice(2);
  if (!directory || !journalDirectory || !target || !timestamp || (flag && flag !== '--allow-empty')) throw new Error('Usage: node restore.mjs SNAPSHOTS JOURNAL NEW_DB TIME_WITH_OFFSET [--allow-empty]');
  console.log(JSON.stringify(await restore({ directory, journalDirectory, target, at: Date.parse(timestamp), allowEmpty: flag === '--allow-empty' })));
}
