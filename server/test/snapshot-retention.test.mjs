import assert from 'node:assert/strict';
import test from 'node:test';
import { expiredSnapshots } from '../snapshots.mjs';

const DAY = 86_400_000;
const copy = (day, kind = 'day') => ({ kind, at: 1_798_000_000_000 + day * DAY, seq: day, path: `${kind}-${day}` });
const left = days => {
  const list = days.map(d => copy(d)).sort((a, b) => b.seq - a.seq), gone = expiredSnapshots(list);
  return list.filter(s => !gone.includes(s)).map(s => s.seq);
};

test('keeps three newest and one from the past week', () => {
  assert.deepEqual(left([...Array(14).keys()]), [13, 12, 11, 6]);
  assert.deepEqual(left([1, 2]), [2, 1]);
  assert.deepEqual(expiredSnapshots([]), []);
});

test('an older copy always survives day after day, never more than four', () => {
  let kept = [];
  for (let d = 0; d < 60; d++) {
    kept = left([...kept, d]);
    assert.ok(kept.length <= 4);
    assert.ok(d < 3 || kept.length === 4 && d - kept[3] >= 3 && d - kept[3] <= 7);
  }
});

test('files of another kind are never touched', () => {
  assert.deepEqual(expiredSnapshots([9, 8, 7, 6, 5].map(d => copy(d, 'hour'))), []);
});
