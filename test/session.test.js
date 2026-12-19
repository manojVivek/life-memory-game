import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickSession, SESSION_SIZE, BUFFER_SIZE } from '../lib/session.js';

const day = 86400000, now = Date.UTC(2026, 11, 19);
const photo = (id, date, daysAgo) => ({
  id, metadata: { date }, due: 0, lastShown: daysAgo == null ? 0 : now - daysAgo * day
});
const pick = (photos, value = 0) => pickSession(photos, { now, rand: () => value });

test('a busy year gets one chance, and different years fill the session before repeats', () => {
  const busy = Array.from({ length: 20 }, (_, i) => photo(i, '2017'));
  const pair = [...busy, photo('quiet', '2018')];
  assert.equal(pick(pair, 0.5)[0], 'quiet');
  assert.equal(pick(pair, 0)[0], 0);
  const ids = pick([...pair, photo('a', '2020'), photo('b', '2021'), photo('c', '2022')]);
  assert.equal(ids.length, SESSION_SIZE);
  assert.deepEqual(ids, [0, 'quiet', 'a', 'b', 'c']);
});

test('months rotate within a year, using corrected dates and both Google and ISO formats', () => {
  const photos = [
    photo('a', '2020-01-01'), photo('b', '10 Jan 2020'), photo('c', 'Feb 2, 2020'),
    { ...photo('d', 'Feb 2, 2017'), notes: { date: '2020-03-01' } }
  ];
  assert.deepEqual(pick(photos), ['a', 'c', 'd', 'b']);
});

test('unseen photos win, then older showings, even for skips without a review', () => {
  const photos = [
    photo('skip', '2015', 0.01), photo('earlier', '2012', 0.5), photo('yesterday', '', 1.5),
    photo('two days', '2012', 2), photo('old', '2017', 12), photo('new', '2017')
  ];
  assert.deepEqual(pick(photos), ['new', 'old', 'two days', 'yesterday', 'earlier']);
  assert.deepEqual(pick(photos.slice(0, 2)), ['earlier', 'skip']);
});

test('ten fresh photos supply two disjoint sessions, oldest first with varied dates', () => {
  const queue = Array.from({ length: BUFFER_SIZE }, (_, i) => ({
    ...photo(i, String(2015 + Math.floor(i / 2))), imported: now - BUFFER_SIZE + i, buffered: 1
  })).reverse();
  const first = pick(queue, 0.99);
  assert.deepEqual(first, [0, 8, 6, 4, 2]);
  for (const p of queue) if (first.includes(p.id)) p.lastShown = now;
  assert.deepEqual(pick(queue), [1, 3, 5, 7, 9]);
});

test('a partial buffer excludes saved and previously shown photos until it runs out', () => {
  const fresh = { ...photo('fresh', '2017'), buffered: true, imported: now };
  const saved = photo('saved', '2015');
  const played = { ...photo('played', '2024', 2), buffered: true };
  assert.deepEqual(pick([played, saved, fresh]), ['fresh']);
  assert.deepEqual(pick([played, saved]), ['saved', 'played']);
});

test('only due photos play unless caught up, with no duplicate IDs or date requirement', () => {
  const due = { ...photo('due', 'unclear'), due: now };
  const later = { ...photo('later'), due: now + 1 };
  assert.deepEqual(pick([due, later]), ['due']);
  assert.deepEqual(pick([later, later, { ...due, due: now + 1 }]), ['later', 'due']);
  assert.deepEqual(pick([]), []);
});
