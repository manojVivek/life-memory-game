import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { normalizeMetadata, questions, buildRound, facts, nextReview } from './lib/questions.js';
import { createBrowser } from './lib/browser.js';
import { findLandmark, parseCoordinates } from './lib/landmark.js';
import { createReminders } from './lib/reminders.js';
import { createBuffer, pickForBuffer } from './lib/buffer.js';
import { BUFFER_SIZE, pickSession } from './lib/session.js';
import { geocode, placeKey, shortPlace, rankPlaces } from './lib/places.js';

const root = path.dirname(fileURLToPath(import.meta.url));
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const clean = (value, max = 1000) => typeof value === 'string' ? value.trim().slice(0, max) : '';
export function createApp({ dataDir = process.env.DATA_DIR || path.join(root, 'data'), publicUrl = process.env.PUBLIC_URL || 'http://127.0.0.1:3210', owner = process.env.TAILNET_OWNER || '', browser = createBrowser(), landmarks = findLandmark, geocodePlaces = geocode, send, now = Date.now } = {}) {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path.join(dataDir, 'memory.sqlite'));
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS photos (id TEXT PRIMARY KEY, source TEXT UNIQUE NOT NULL, image BLOB NOT NULL, mime TEXT NOT NULL, metadata TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '{}', imported INTEGER NOT NULL, due INTEGER NOT NULL DEFAULT 0, interval INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS reviews (id TEXT PRIMARY KEY, photo TEXT NOT NULL REFERENCES photos(id) ON DELETE CASCADE, rating TEXT NOT NULL, created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, kind TEXT NOT NULL, state TEXT NOT NULL, device TEXT, created INTEGER NOT NULL, claimed INTEGER, result TEXT, error TEXT);
    -- Every place the user has photos from; see lib/places.js. origin: 'photo' (a captured photo's
    -- own GPS position), 'wikipedia' (the name looked up), 'unknown' (looked up, not found), or
    -- NULL (not looked up yet).
    CREATE TABLE IF NOT EXISTS places (key TEXT PRIMARY KEY, name TEXT NOT NULL, lat REAL, lon REAL, origin TEXT, updated INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    -- Extension pairing was replaced by the server-controlled browser.
    DROP TABLE IF EXISTS devices; DROP TABLE IF EXISTS pairing;
  `);
  // Seeing a photo (including a skip) is separate from rating it. Seed older
  // libraries from their review history without changing any review schedules.
  if (!db.prepare('PRAGMA table_info(photos)').all().some(c => c.name === 'lastShown')) {
    db.exec(`BEGIN;
      ALTER TABLE photos ADD COLUMN lastShown INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE photos ADD COLUMN buffered INTEGER NOT NULL DEFAULT 0;
      UPDATE photos SET lastShown = COALESCE((SELECT MAX(created) FROM reviews WHERE photo=photos.id), 0);
      COMMIT;`);
  }
  const getMeta = key => db.prepare('SELECT value FROM meta WHERE key=?').get(key)?.value ?? null;
  const setMeta = (key, value) => db.prepare('INSERT INTO meta (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, String(value));
  const reminders = createReminders({ db, getMeta, setMeta, send, now });
  // A captured photo's own position is exact: it always wins over a looked-up one.
  function rememberPlace(metadata) {
    const point = parseCoordinates(metadata?.coordinates), name = shortPlace(metadata?.location);
    if (!point || !name) return;
    db.prepare(`INSERT INTO places (key,name,lat,lon,origin,updated) VALUES (?,?,?,?,'photo',?)
      ON CONFLICT(key) DO UPDATE SET lat=excluded.lat,lon=excluded.lon,origin='photo',updated=excluded.updated`).run(placeKey(name), name, point.lat, point.lon, Date.now());
  }
  for (const p of db.prepare('SELECT metadata FROM photos').all()) rememberPlace(JSON.parse(p.metadata));
  // One browser, one task at a time: photo requests and the places sync take turns.
  let browserQueue = Promise.resolve();
  const exclusive = task => { const run = browserQueue.then(task, task); browserQueue = run.catch(() => {}); return run; };
  // Learn every place in the library from Google Photos' Places page, then position new names
  // from Wikipedia. Runs on its own about once a week, after a photo arrives, or from Settings.
  let syncing = null;
  const PLACES_EVERY = 7 * 86400000;
  function syncPlaces() {
    syncing ||= (async () => {
      try {
        const names = await exclusive(() => browser.places());
        const now = Date.now();
        const add = db.prepare('INSERT INTO places (key,name,origin,updated) VALUES (?,?,NULL,?) ON CONFLICT(key) DO NOTHING');
        for (const name of names) if (placeKey(name)) add.run(placeKey(name), shortPlace(name), now);
        const pending = db.prepare('SELECT key,name FROM places WHERE origin IS NULL').all();
        const found = await geocodePlaces(pending.map(p => p.name));
        const set = db.prepare("UPDATE places SET lat=?,lon=?,origin=?,updated=? WHERE key=? AND origin IS NULL");
        for (const p of pending) { const at = found.get(p.name); set.run(at?.lat ?? null, at?.lon ?? null, at ? 'wikipedia' : 'unknown', now, p.key); }
        setMeta('placesSynced', now); setMeta('placesError', '');
      } catch (error) { setMeta('placesError', clean(error.message, 300) || 'Places could not be read'); setMeta('placesTried', Date.now()); }
      finally { syncing = null; }
    })();
    return syncing;
  }
  const placesDue = () => Date.now() - Math.max(Number(getMeta('placesSynced')) || 0, Number(getMeta('placesTried')) || 0) > PLACES_EVERY;
  function placesStatus() {
    const counts = db.prepare("SELECT COUNT(*) AS total, SUM(lat IS NOT NULL) AS located FROM places").get();
    return { total: counts.total, located: counts.located || 0, synced: Number(getMeta('placesSynced')) || null, syncing: !!syncing, error: getMeta('placesError') || '' };
  }
  // Wrong answers for "Where was this?": the user's own places nearest the right one.
  function placeOptions(metadata, notes, others) {
    const answer = clean(notes.location ?? metadata.location);
    const own = parseCoordinates(metadata.coordinates);
    const known = db.prepare('SELECT name,lat,lon FROM places WHERE key=?').get(placeKey(answer));
    const at = (!Object.hasOwn(notes, 'location') && own) || (known?.lat != null ? { lat: known.lat, lon: known.lon } : null);
    // Known positions first: the first entry of a name is the one kept.
    const candidates = [...db.prepare('SELECT name,lat,lon FROM places').all(), ...others];
    return { names: rankPlaces({ name: answer, ...(at || {}) }, candidates), ranked: !!at };
  }
  const origin = new URL(publicUrl).origin;
  const localPort = Number(process.env.PORT || 3210);
  const allowedHosts = new Set([new URL(publicUrl).host, `127.0.0.1:${localPort}`, `localhost:${localPort}`]);
  const json = (res, status, value) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(value)); };
  async function body(req) {
    if (!req.headers['content-type']?.startsWith('application/json')) fail(415, 'JSON required');
    let length = 0; const chunks = [];
    for await (const chunk of req) { length += chunk.length; if (length > 12 * 1024 * 1024) fail(413, 'Photo too large (maximum 8 MB)'); chunks.push(chunk); }
    try { const value = JSON.parse(Buffer.concat(chunks)); if (!value || typeof value !== 'object' || Array.isArray(value)) fail(400, 'Expected an object'); return value; } catch { fail(400, 'Invalid JSON'); }
  }
  function importPhoto(data, kind) {
    const source = clean(data.source, 2000);
    let url; try { url = new URL(source); } catch { fail(400, 'Invalid photo source'); }
    if (url.origin !== 'https://photos.google.com' || !/\/photo\/[^/]+/.test(url.pathname)) fail(400, 'Open an individual Google Photos photo first');
    const match = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(data.image || '');
    if (!match) fail(400, 'A JPEG, PNG, or WebP image is required');
    const image = Buffer.from(match[2], 'base64');
    if (!image.length || image.length > 8 * 1024 * 1024) fail(413, 'Photo too large');
    const valid = match[1] === 'jpeg' ? image[0] === 255 && image[1] === 216 && image[2] === 255 : match[1] === 'png' ? image.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])) : image.toString('ascii',0,4) === 'RIFF' && image.toString('ascii',8,12) === 'WEBP';
    if (!valid) fail(400, 'Image content does not match its type');
    // Use the media id across different account/album routes to deduplicate.
    const canonical = `https://photos.google.com/photo/${url.pathname.split('/photo/')[1].split('/')[0]}`;
    const existing = db.prepare('SELECT id,buffered FROM photos WHERE source=?').get(canonical);
    if ((kind === 'random' || kind === 'buffer') && (existing || db.prepare('SELECT 1 FROM photos WHERE length(image)=? AND image=? LIMIT 1').get(image.length,image))) {
      throw Object.assign(new Error('This photo is already in your memories. Try another pick.'), { duplicate: true });
    }
    const id = existing?.id || randomUUID();
    const metadata = JSON.stringify(normalizeMetadata(data.metadata));
    if (existing) {
      // Explicitly importing a queued photo should put it in Memories immediately.
      const buffered = kind === 'current' ? 0 : existing.buffered;
      db.prepare('UPDATE photos SET image=?,mime=?,metadata=?,buffered=? WHERE id=?').run(image, `image/${match[1]}`, metadata, buffered, id);
      if (existing.buffered && !buffered) buffer.refill();
    } else db.prepare('INSERT INTO photos (id,source,image,mime,metadata,imported,buffered) VALUES (?,?,?,?,?,?,?)').run(id,canonical,image,`image/${match[1]}`,metadata,now(),Number(kind === 'buffer'));
    return { id, duplicate: !!existing };
  }
  // Target years outside the queue and the four most recent memories.
  // Limit duplicate retries even if Google keeps returning the same photo.
  async function captureNew(kind) {
    const recent = db.prepare(`SELECT json_extract(metadata,'$.date') AS date FROM photos
      ORDER BY buffered DESC, MAX(imported,lastShown) DESC LIMIT ?`).all(BUFFER_SIZE + 4).map(p => p.date);
    const recentYears = recent.map(d => Number(d?.match(/\b(?:19|20)\d{2}\b/)?.[0])).filter(Boolean);
    const exclude = db.prepare('SELECT source FROM photos').all().map(p => p.source.split('/photo/')[1]);
    async function capture() {
      const photo = await exclusive(() => {
        if (kind === 'buffer' && getMeta('browserPaused') === '1') throw new Error('Refills paused');
        return browser.capture('random', { exclude: [...exclude], recentYears });
      });
      const mediaId = photo.source?.split('/photo/')[1];
      if (mediaId) exclude.push(mediaId);
      return photo;
    }
    for (let attempt = 0; attempt < 3; attempt++) {
      const photo = kind === 'buffer' && !attempt ? await pickForBuffer(capture, recent) : await capture();
      try { return await saveCapture(photo, kind); }
      catch (error) { if (!error.duplicate || attempt === 2) throw error; }
    }
  }
  async function saveCapture(photo, kind) {
    // Name a landmark within 100 m of where it was taken (Wikipedia).
    if (photo?.metadata && typeof photo.metadata === 'object') Object.assign(photo.metadata, await landmarks(photo.metadata.coordinates));
    const result = importPhoto(photo, kind);
    rememberPlace(normalizeMetadata(photo.metadata));
    if (placesDue() && getMeta('browserPaused') !== '1') syncPlaces();
    return result;
  }

  const buffer = createBuffer({
    now,
    count: () => db.prepare('SELECT COUNT(*) AS n FROM photos WHERE buffered=1').get().n,
    paused: () => getMeta('browserPaused') === '1',
    add: () => captureNew('buffer')
  });

  // Manual requests share the browser queue but keep their own progress and errors.
  async function runJob(id, kind, photoId) {
    db.prepare("UPDATE jobs SET state='running',claimed=? WHERE id=?").run(now(), id);
    try {
      let result;
      if (kind === 'random') {
        result = await captureNew(kind);
      } else {
        const options = {};
        if (kind === 'refresh') {
          const stored = db.prepare('SELECT source FROM photos WHERE id=?').get(photoId);
          if (!stored) throw new Error('That memory no longer exists');
          options.url = stored.source;
        }
        result = await saveCapture(await exclusive(() => browser.capture('current', options)), kind);
      }
      db.prepare("UPDATE jobs SET state='done',result=?,error='' WHERE id=?").run(JSON.stringify(result), id);
    } catch (error) {
      db.prepare("UPDATE jobs SET state='failed',error=? WHERE id=?").run(clean(error.message, 500) || 'Photo request failed', id);
    }
  }
  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    try {
      const pathname = new URL(req.url, publicUrl).pathname;
      if (!allowedHosts.has(req.headers.host)) fail(403, 'Unexpected host');
      const requestOrigin = req.headers.origin;
      if (requestOrigin && requestOrigin !== origin && requestOrigin !== `http://${req.headers.host}`) fail(403, 'Origin not allowed');
      if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
      // Tailscale Serve strips spoofed identity headers before proxying.
      const login = req.headers['tailscale-user-login'];
      const localAdmin = !login && !req.headers['x-forwarded-for'] && (req.headers.host.startsWith('127.0.0.1:') || req.headers.host.startsWith('localhost:'));
      if (owner && login !== owner && !localAdmin) fail(403, 'This game is private to its Tailnet owner');
      if (req.method !== 'GET' && req.headers['x-memory-client'] !== '1') fail(403, 'Missing client header');
      if (req.method === 'GET' && pathname === '/api/state') {
        const photos = db.prepare(`SELECT id,imported,due,interval,notes,json_remove(metadata,'$.rawDetails') AS metadata,lastShown,buffered
          FROM photos ORDER BY imported DESC`).all().map(p => ({...p, notes:JSON.parse(p.notes), metadata:JSON.parse(p.metadata), image:`/api/photos/${p.id}/image`}));
        db.prepare("UPDATE jobs SET state='failed',error='The browser did not finish the request. Try again.' WHERE state IN ('pending','running') AND created < ?").run(now()-180000);
        const upcoming = buffer.status();
        const practiceIds = pickSession(photos.filter(p => !p.buffered), { now: now() });
        return json(res, 200, {
          photos, buffer: upcoming, practiceIds,
          sessionIds: upcoming.ready ? pickSession(photos, { now: now() }) : practiceIds,
          jobs: db.prepare('SELECT id,kind,state,error,created FROM jobs ORDER BY created DESC LIMIT 8').all(),
          reviews: db.prepare('SELECT COUNT(*) AS total FROM reviews').get().total,
          publicUrl, browser: await browser.status(), places: placesStatus(), reminders: reminders.status()
        });
      }
      const browserMatch = pathname.match(/^\/api\/browser(?:\/(start|stop|restart|show|hide))?$/);
      if (browserMatch && req.method === 'GET' && !browserMatch[1]) return json(res,200,await browser.status());
      if (browserMatch && req.method === 'POST' && browserMatch[1]) {
        await body(req);
        const op = browserMatch[1];
        if (op === 'stop' || op === 'show') setMeta('browserPaused', '1');
        const status = await browser[op]();
        if (op === 'start' || op === 'restart' || op === 'hide') {
          setMeta('browserPaused', '0');
          if (autoRefill) buffer.refill({retry:true});
        }
        return json(res,200,status);
      }
      if (req.method === 'POST' && pathname === '/api/reminders') return json(res,200,reminders.configure(await body(req)));
      if (req.method === 'POST' && pathname === '/api/push/subscribe') return json(res,200,reminders.subscribe(await body(req)));
      if (req.method === 'POST' && pathname === '/api/push/unsubscribe') return json(res,200,reminders.unsubscribe((await body(req)).endpoint));
      if (req.method === 'POST' && pathname === '/api/push/test') return json(res,200,await reminders.sendTest((await body(req)).endpoint));
      if (req.method === 'POST' && pathname === '/api/places/sync') { await body(req); syncPlaces(); return json(res,202,placesStatus()); }
      if (req.method === 'POST' && pathname === '/api/jobs') {
        const data=await body(req);
        if (!['current','random','refresh'].includes(data.kind)) fail(400,'Unknown photo request');
        if (data.kind==='refresh' && !db.prepare('SELECT id FROM photos WHERE id=?').get(clean(data.id,100))) fail(404,'Photo not found');
        if (db.prepare("SELECT 1 FROM jobs WHERE state IN ('pending','running') AND created>?").get(now()-180000)) fail(409,'A photo is already on its way');
        const id=randomUUID(); db.prepare("INSERT INTO jobs (id,kind,state,created) VALUES (?,?,'pending',?)").run(id,data.kind,now());
        runJob(id,data.kind,clean(data.id,100));
        return json(res,202,{id});
      }
      const photoMatch=pathname.match(/^\/api\/photos\/([\w-]+)(?:\/(image|notes|review|play))?$/);
      if (photoMatch) {
        const p=db.prepare('SELECT * FROM photos WHERE id=?').get(photoMatch[1]);
        if (!p) fail(404,'Photo not found');
        if (req.method==='GET' && photoMatch[2]==='image') { res.writeHead(200,{'Content-Type':p.mime}); res.end(p.image); return; }
        const playing = req.method==='POST' && photoMatch[2]==='play';
        if (playing || (req.method==='GET' && !photoMatch[2])) {
          if (playing) {
            await body(req);
            p.lastShown = now();
            db.prepare('UPDATE photos SET lastShown=?,buffered=0 WHERE id=?').run(p.lastShown,p.id);
            if (p.buffered) buffer.refill();
            p.buffered = 0;
          }
          const metadata=JSON.parse(p.metadata), notes=JSON.parse(p.notes), list=questions(metadata,notes);
          const round=db.prepare('SELECT COUNT(*) AS n FROM reviews WHERE photo=?').get(p.id).n;
          // Wrong options come from the user's other photos (their saved notes win over Google's details).
          const pool={}, otherPlaces=[];
          for (const o of db.prepare('SELECT metadata,notes FROM photos WHERE id<>?').all(p.id)) {
            const m=JSON.parse(o.metadata), n=JSON.parse(o.notes);
            for (const key of ['location','event','people','dish']) { const v=n[key] ?? m[key]; if (v) (pool[key] ||= []).push(v); }
            const v=n.location ?? m.location; if (v) otherPlaces.push({name:v,...(!Object.hasOwn(n,'location') && parseCoordinates(m.coordinates) || {})});
          }
          // Places: nearest of the user's own places first (Rome → Florence, Pisa, Milan).
          const places=placeOptions(metadata,notes,otherPlaces);
          pool.location=places.names;
          const ask=buildRound(list,round,pool,{ranked:places.ranked?['location']:[]});
          return json(res,200,{...p,image:undefined,metadata,notes,questions:list,ask:ask.key,round:ask,facts:facts(metadata,notes)});
        }
        if (req.method==='POST' && photoMatch[2]==='notes') {
          const data=await body(req); const notes={};
          for (const key of ['date','location','event','people','dish','description']) if (typeof data[key]==='string') notes[key]=clean(data[key]);
          db.prepare('UPDATE photos SET notes=? WHERE id=?').run(JSON.stringify({...JSON.parse(p.notes),...notes}),p.id);
          return json(res,200,{ok:true});
        }
        if (req.method==='POST' && photoMatch[2]==='review') {
          const {rating}=await body(req); if (!['again','hard','easy'].includes(rating)) fail(400,'Unknown rating');
          const at = now(), next=nextReview(rating,p.interval,at);
          db.prepare('UPDATE photos SET due=?,interval=?,lastShown=?,buffered=0 WHERE id=?').run(next.due,next.interval,at,p.id);
          db.prepare('INSERT INTO reviews VALUES (?,?,?,?)').run(randomUUID(),p.id,rating,at);
          if (p.buffered) buffer.refill();
          return json(res,200,next);
        }
        if (req.method==='DELETE') {
          db.prepare('DELETE FROM photos WHERE id=?').run(p.id);
          if (p.buffered) buffer.refill();
          return json(res,200,{ok:true});
        }
      }
      if (req.method==='GET' && pathname==='/health') return json(res,200,{ok:true});
      const files={'/':'public/index.html','/app.js':'public/app.js','/sw.js':'public/sw.js','/style.css':'public/style.css','/icon.svg':'assets/icon.svg','/manifest.webmanifest':'public/manifest.webmanifest','/apple-touch-icon.png':'assets/apple-touch-icon.png','/icon-192.png':'assets/icon-192.png','/icon-512.png':'assets/icon-512.png'};
      if (req.method==='GET' && files[pathname] && existsSync(path.join(root,files[pathname]))) {
        const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.webmanifest':'application/manifest+json','.json':'application/json'};
        res.setHeader('Content-Type',mime[path.extname(files[pathname])]);
        res.end(readFileSync(path.join(root,files[pathname]))); return;
      }
      fail(404,'Not found');
    } catch (error) { if (!res.headersSent) json(res,error.status||500,{error:error.status?error.message:'Something went wrong on the server'}); else res.end(); if (!error.status) console.error(error); }
  });
  server.requestTimeout=30000;
  let autoRefill = false;
  function startBuffer() {
    autoRefill = true;
    return buffer.refill();
  }
  return {server,db,reminders,buffer,startBuffer};
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const {server,reminders,buffer,startBuffer}=createApp(); const port=Number(process.env.PORT||3210);
  setInterval(()=>{
    buffer.refill();
    reminders.tick().catch(error=>console.error(error));
  },20000);
  server.listen(port,'127.0.0.1',()=>{
    console.log(`Life Memory listening on http://127.0.0.1:${port}`);
    startBuffer();
  });
}
