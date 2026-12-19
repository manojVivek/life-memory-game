import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pickForBuffer } from '../lib/buffer.js';
import { createApp } from '../server.js';

function photo(n) {
  const bytes = Buffer.from([255, 216, 255, n, 255, 217]);
  return {
    source: `https://photos.google.com/photo/${n}`,
    image: `data:image/jpeg;base64,${bytes.toString('base64')}`,
    metadata: { date: `1 Jan ${2000 + n}`, location: 'Test town' }
  };
}

async function fixture(t, capture = photo) {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'memory-buffer-'));
  const calls = [], clock = { ms: Date.UTC(2026, 11, 19) };
  const browser = {
    status: async () => ({ running: true, signedIn: true }),
    start: async () => ({ running: true }), stop: async () => ({ running: false }),
    places: async () => [],
    async capture(kind, options) {
      calls.push({ kind, exclude: [...options.exclude] });
      return capture(calls.length);
    }
  };
  let app;
  async function close() {
    await new Promise(resolve => app.server.close(resolve));
    app.db.close();
  }
  async function open() {
    if (app) await close();
    app = createApp({
      dataDir, browser, owner: '', now: () => clock.ms,
      landmarks: async () => ({}), geocodePlaces: async () => new Map()
    });
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    return app;
  }
  t.after(async () => { await close(); rmSync(dataDir, { recursive: true, force: true }); });
  async function api(route = '/api/state', body) {
    const res = await new Promise((resolve, reject) => {
      const req = request({
        host: '127.0.0.1', port: app.server.address().port, path: route,
        method: body ? 'POST' : 'GET',
        headers: { Host: '127.0.0.1:3210', 'Content-Type': 'application/json', 'X-Memory-Client': '1' }
      }, resolve);
      req.on('error', reject);
      req.end(JSON.stringify(body));
    });
    let text = '';
    for await (const chunk of res.setEncoding('utf8')) text += chunk;
    assert.equal(res.statusCode, 200, text);
    return JSON.parse(text);
  }
  return { app: await open(), restart: open, api, calls, clock };
}

test('concurrent fills fetch ten distinct photos once, and a full buffer survives restart', async t => {
  const { app, restart, api, calls } = await fixture(t);
  await Promise.all([app.startBuffer(), app.startBuffer(), app.buffer.refill()]);
  const state = await api();
  assert.equal(state.buffer.ready, 10);
  assert.equal(state.photos.length, 10);
  assert.ok(state.photos.every(p => p.buffered && !p.lastShown));
  assert.equal(calls.length, 10);
  const imported = new Set();
  for (const [index, call] of calls.entries()) {
    assert.equal(call.kind, 'random');
    assert.deepEqual(new Set(call.exclude), imported);
    imported.add(String(index + 1));
  }
  const restarted = await restart();
  await restarted.startBuffer();
  assert.deepEqual((await api()).photos, state.photos);
  assert.equal(calls.length, 10);
});

test('play replaces each photo once, including skips, and the next five are fresh', async t => {
  const { app, api, calls } = await fixture(t);
  await app.startBuffer();
  const first = (await api()).sessionIds;
  assert.equal(first.length, 5);
  const path = `/api/photos/${first[0]}`;
  assert.equal((await api(path)).lastShown, 0);
  assert.equal(calls.length, 10);
  await Promise.all([api(path + '/play', {}), api(path + '/play', {})]);
  const played = await api();
  assert.equal(calls.length, 11);
  assert.equal(played.reviews, 0);
  assert.deepEqual(played.practiceIds, [first[0]]);
  assert.ok(!played.sessionIds.includes(first[0]));
  assert.equal(played.buffer.ready, 10);
  assert.ok(played.photos.find(p => p.id === first[0]).lastShown);

  await api(path + '/review', { rating: 'again' });
  assert.equal(calls.length, 11);
  // The other four were skipped, so the client never submits a rating for them.
  await Promise.all(first.slice(1).map(id => api(`/api/photos/${id}/play`, {})));
  await app.buffer.refill();
  const second = await api();
  assert.equal(second.reviews, 1);
  assert.equal(calls.length, 15);
  assert.equal(second.buffer.ready, 10);
  assert.equal(second.sessionIds.length, 5);
  assert.equal(new Set([...first, ...second.sessionIds]).size, 10);
});

test('pausing persists across restarts and still allows play until refilling resumes', async t => {
  const { app, restart, api, calls } = await fixture(t);
  await app.startBuffer();
  await api('/api/browser/stop', {});
  const id = (await api()).sessionIds[0];
  await api(`/api/photos/${id}/play`, {});
  const restarted = await restart();
  await restarted.startBuffer();
  assert.equal(restarted.buffer.status().paused, true);
  assert.equal(restarted.buffer.status().ready, 9);
  assert.equal(calls.length, 10);
  await api('/api/browser/start', {});
  await restarted.buffer.refill();
  assert.equal(restarted.buffer.status().ready, 10);
  assert.equal(calls.length, 11);
});

test('a capture failure keeps the partial session playable and backs off before retry', async t => {
  const { app, api, calls, clock } = await fixture(t, n => {
    if (n === 4) throw new Error('offline');
    return photo(n);
  });
  await app.startBuffer();
  const state = await api();
  assert.equal(state.buffer.error, 'offline');
  assert.equal(state.sessionIds.length, 3);
  await app.buffer.refill();
  assert.equal(calls.length, 4);
  clock.ms += 60000;
  await app.buffer.refill();
  assert.equal(calls.length, 11);
  assert.equal(app.buffer.status().ready, 10);
  assert.equal(app.buffer.status().error, '');
});

test('a repeated Google media ID or identical image under another ID does not fill a slot', async t => {
  const { app, calls } = await fixture(t, n => {
    const pick = photo(n);
    if (n === 2) pick.source = 'https://photos.google.com/album/test/photo/1';
    if (n === 3) pick.image = photo(1).image;
    return pick;
  });
  await app.startBuffer();
  assert.equal(calls.length, 12);
  assert.equal(app.buffer.status().ready, 10);
  assert.equal(app.db.prepare('SELECT COUNT(DISTINCT image) AS n FROM photos').get().n, 10);
  const saved = app.db.prepare('SELECT metadata FROM photos WHERE source=?').get(photo(1).source);
  assert.equal(JSON.parse(saved.metadata).date, photo(1).metadata.date);
});

test('prefer new dates with a clue, with a fallback when a second pick is unavailable', async () => {
  const recent = ['10 Jan 2017'];
  const winner = { date: '2 Mar 2021', people: 'Friends' };
  for (const weak of [
    { date: recent[0], location: 'Rome' },
    { date: '1 Sep 2023', filename: 'Screenshot_20230901.png', location: 'Home' },
    { date: '1 May 2019' }
  ]) {
    const candidates = [weak, winner];
    const result = await pickForBuffer(async () => ({ metadata: candidates.shift() }), recent);
    assert.equal(result.metadata, winner);
  }
  const only = { metadata: { date: '15 Mar 2000' } };
  let calls = 0;
  const result = await pickForBuffer(async () => {
    if (calls++) throw new Error('No more photos');
    return only;
  }, recent);
  assert.equal(result, only);
  assert.equal(calls, 2);
});
