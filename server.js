import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { mkdirSync, readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { normalizeMetadata, questions, nextReview } from './lib/questions.js';

const root = path.dirname(fileURLToPath(import.meta.url));
const hash = value => createHash('sha256').update(value).digest('hex');
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const clean = (value, max = 1000) => typeof value === 'string' ? value.trim().slice(0, max) : '';
export function createApp({ dataDir = path.join(root, 'data'), publicUrl = process.env.PUBLIC_URL || 'http://127.0.0.1:3210', owner = process.env.TAILNET_OWNER || '' } = {}) {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path.join(dataDir, 'memory.sqlite'));
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS photos (id TEXT PRIMARY KEY, source TEXT UNIQUE NOT NULL, image BLOB NOT NULL, mime TEXT NOT NULL, metadata TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '{}', imported INTEGER NOT NULL, due INTEGER NOT NULL DEFAULT 0, interval INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS reviews (id TEXT PRIMARY KEY, photo TEXT NOT NULL REFERENCES photos(id) ON DELETE CASCADE, rating TEXT NOT NULL, created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS devices (id TEXT PRIMARY KEY, token TEXT UNIQUE NOT NULL, name TEXT NOT NULL, seen INTEGER NOT NULL, error TEXT NOT NULL DEFAULT '');
    CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, kind TEXT NOT NULL, state TEXT NOT NULL, device TEXT, created INTEGER NOT NULL, claimed INTEGER, result TEXT, error TEXT);
    CREATE TABLE IF NOT EXISTS pairing (code TEXT PRIMARY KEY, expires INTEGER NOT NULL);
  `);
  const attempts = new Map();
  const origin = new URL(publicUrl).origin;
  const allowedHosts = new Set([new URL(publicUrl).host, '127.0.0.1:3210', 'localhost:3210']);
  const json = (res, status, value) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(value)); };
  async function body(req) {
    if (!req.headers['content-type']?.startsWith('application/json')) fail(415, 'JSON required');
    let length = 0; const chunks = [];
    for await (const chunk of req) { length += chunk.length; if (length > 12 * 1024 * 1024) fail(413, 'Photo too large (maximum 8 MB)'); chunks.push(chunk); }
    try { const value = JSON.parse(Buffer.concat(chunks)); if (!value || typeof value !== 'object' || Array.isArray(value)) fail(400, 'Expected an object'); return value; } catch { fail(400, 'Invalid JSON'); }
  }
  function importPhoto(data) {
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
    const existing = db.prepare('SELECT id FROM photos WHERE source=?').get(canonical);
    const id = existing?.id || randomUUID();
    const metadata = JSON.stringify(normalizeMetadata(data.metadata));
    if (existing) db.prepare('UPDATE photos SET image=?,mime=?,metadata=? WHERE id=?').run(image, `image/${match[1]}`, metadata, id);
    else db.prepare('INSERT INTO photos (id,source,image,mime,metadata,imported) VALUES (?,?,?,?,?,?)').run(id,canonical,image,`image/${match[1]}`,metadata,Date.now());
    return { id, duplicate: !!existing };
  }
  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    try {
      const pathname = new URL(req.url, publicUrl).pathname;
      if (!allowedHosts.has(req.headers.host)) fail(403, 'Unexpected host');
      const relay = pathname.startsWith('/api/relay/');
      const requestOrigin = req.headers.origin;
      if (requestOrigin && requestOrigin !== origin && requestOrigin !== `http://${req.headers.host}`) {
        if (!relay || !/^chrome-extension:\/\/[a-p]{32}$/.test(requestOrigin)) fail(403, 'Origin not allowed');
        res.setHeader('Access-Control-Allow-Origin', requestOrigin);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Memory-Client');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      }
      if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
      let device;
      if (relay && pathname !== '/api/relay/pair') {
        const token = req.headers.authorization?.replace(/^Bearer /, '') || '';
        device = db.prepare('SELECT * FROM devices WHERE token=?').get(hash(token));
        if (!device) fail(401, 'Pair the extension again in Connect');
      } else {
        // Tailscale Serve strips spoofed identity headers before proxying.
        const login = req.headers['tailscale-user-login'];
        const localAdmin = !login && !req.headers['x-forwarded-for'] && (req.headers.host.startsWith('127.0.0.1:') || req.headers.host.startsWith('localhost:'));
        if (owner && login !== owner && !localAdmin) fail(403, 'This game is private to its Tailnet owner');
      }
      if (req.method !== 'GET' && req.headers['x-memory-client'] !== '1') fail(403, 'Missing client header');
      if (req.method === 'GET' && pathname === '/api/state') {
        const photos = db.prepare('SELECT id,imported,due,interval,notes,metadata FROM photos ORDER BY imported DESC').all().map(p => ({...p, notes:JSON.parse(p.notes), metadata:JSON.parse(p.metadata), image:`/api/photos/${p.id}/image`}));
        db.prepare("UPDATE jobs SET state='failed',error='Browser did not finish the request. Open Google Photos and retry.' WHERE state IN ('pending','running') AND created < ?").run(Date.now()-180000);
        return json(res,200,{photos,devices:db.prepare('SELECT id,name,seen,error FROM devices').all(),jobs:db.prepare('SELECT * FROM jobs ORDER BY created DESC LIMIT 8').all(),reviews:db.prepare('SELECT COUNT(*) AS total FROM reviews').get().total,publicUrl});
      }
      if (req.method === 'POST' && pathname === '/api/pairing') {
        const code = randomBytes(6).toString('hex').toUpperCase();
        db.prepare('DELETE FROM pairing').run();
        db.prepare('INSERT INTO pairing VALUES (?,?)').run(hash(code),Date.now()+600000);
        return json(res,200,{code,expires:Date.now()+600000});
      }
      if (req.method === 'POST' && pathname === '/api/relay/pair') {
        const key = req.socket.remoteAddress;
        const window = attempts.get(key) || { n:0, until:Date.now()+60000 };
        if (window.until < Date.now()) { window.n=0; window.until=Date.now()+60000; }
        attempts.set(key,window); if (++window.n > 10) fail(429, 'Too many attempts. Wait one minute.');
        const data = await body(req);
        const code = hash(clean(data.code).toUpperCase().replace(/[\s-]/g,''));
        const pair = db.prepare('SELECT * FROM pairing WHERE code=?').get(code);
        if (!pair || pair.expires < Date.now()) fail(401, 'Pairing code expired or incorrect');
        const token = randomBytes(32).toString('hex'), id=randomUUID();
        db.prepare('INSERT INTO devices (id,token,name,seen) VALUES (?,?,?,?)').run(id,hash(token),clean(data.name,80)||'My browser',Date.now());
        db.prepare('DELETE FROM pairing WHERE code=?').run(code);
        return json(res,200,{token,id});
      }
      if (req.method === 'POST' && pathname === '/api/jobs') {
        const data=await body(req);
        if (!['current','random'].includes(data.kind)) fail(400,'Unknown photo request');
        if (db.prepare("SELECT id FROM jobs WHERE state IN ('pending','running') AND created>?").get(Date.now()-180000)) fail(409,'A photo request is already waiting for your browser');
        if (!db.prepare('SELECT id FROM devices').get()) fail(409,'Connect your browser first');
        const id=randomUUID(); db.prepare("INSERT INTO jobs (id,kind,state,created) VALUES (?,?,'pending',?)").run(id,data.kind,Date.now());
        return json(res,202,{id});
      }
      if (req.method === 'POST' && pathname === '/api/relay/poll') {
        const data=await body(req);
        db.prepare('UPDATE devices SET seen=?,error=? WHERE id=?').run(Date.now(),clean(data.error,300),device.id);
        const job=db.prepare("SELECT * FROM jobs WHERE state='pending' AND created>? ORDER BY created LIMIT 1").get(Date.now()-180000);
        if (job) db.prepare("UPDATE jobs SET state='running',device=?,claimed=? WHERE id=?").run(device.id,Date.now(),job.id);
        return json(res,200,{job:job ? {id:job.id,kind:job.kind} : null});
      }
      if (req.method === 'POST' && pathname === '/api/relay/import') return json(res,200,importPhoto(await body(req)));
      const resultMatch=pathname.match(/^\/api\/relay\/jobs\/([\w-]+)$/);
      if (req.method === 'POST' && resultMatch) {
        const job=db.prepare("SELECT * FROM jobs WHERE id=? AND device=? AND state='running'").get(resultMatch[1],device.id);
        if (!job) fail(404,'Photo request expired or not assigned to this browser');
        const data=await body(req);
        const result=data.error ? null : importPhoto(data);
        db.prepare('UPDATE jobs SET state=?,result=?,error=? WHERE id=?').run(data.error?'failed':'done',result?JSON.stringify(result):null,clean(data.error,500),job.id);
        return json(res,200,{ok:true,...result});
      }
      const photoMatch=pathname.match(/^\/api\/photos\/([\w-]+)(?:\/(image|notes|review))?$/);
      if (photoMatch) {
        const p=db.prepare('SELECT * FROM photos WHERE id=?').get(photoMatch[1]);
        if (!p) fail(404,'Photo not found');
        if (req.method==='GET' && photoMatch[2]==='image') { res.writeHead(200,{'Content-Type':p.mime}); res.end(p.image); return; }
        if (req.method==='GET' && !photoMatch[2]) return json(res,200,{...p,image:undefined,metadata:JSON.parse(p.metadata),notes:JSON.parse(p.notes),questions:questions(JSON.parse(p.metadata),JSON.parse(p.notes))});
        if (req.method==='POST' && photoMatch[2]==='notes') {
          const data=await body(req); const notes={};
          for (const key of ['date','location','people','dish','description']) if (typeof data[key]==='string') notes[key]=clean(data[key]);
          db.prepare('UPDATE photos SET notes=? WHERE id=?').run(JSON.stringify({...JSON.parse(p.notes),...notes}),p.id);
          return json(res,200,{ok:true});
        }
        if (req.method==='POST' && photoMatch[2]==='review') {
          const {rating}=await body(req); if (!['again','hard','easy'].includes(rating)) fail(400,'Unknown rating');
          const next=nextReview(rating,p.interval);
          db.prepare('UPDATE photos SET due=?,interval=? WHERE id=?').run(next.due,next.interval,p.id);
          db.prepare('INSERT INTO reviews VALUES (?,?,?,?)').run(randomUUID(),p.id,rating,Date.now());
          return json(res,200,next);
        }
        if (req.method==='DELETE') {db.prepare('DELETE FROM photos WHERE id=?').run(p.id); return json(res,200,{ok:true});}
      }
      const deviceMatch=pathname.match(/^\/api\/devices\/([\w-]+)$/);
      if (req.method==='DELETE' && deviceMatch) { db.prepare('DELETE FROM devices WHERE id=?').run(deviceMatch[1]); return json(res,200,{ok:true}); }
      if (req.method==='GET' && pathname==='/health') return json(res,200,{ok:true});
      const files={'/':'public/index.html','/app.js':'public/app.js','/style.css':'public/style.css','/icon.svg':'assets/icon.svg','/extension.zip':'artifacts/life-memory-relay.zip'};
      if (req.method==='GET' && files[pathname] && existsSync(path.join(root,files[pathname]))) {
        const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.zip':'application/zip'};
        res.setHeader('Content-Type',mime[path.extname(files[pathname])]);
        if (pathname==='/extension.zip') res.setHeader('Content-Disposition','attachment; filename="life-memory-relay.zip"');
        res.end(readFileSync(path.join(root,files[pathname]))); return;
      }
      fail(404,'Not found');
    } catch (error) { if (!res.headersSent) json(res,error.status||500,{error:error.status?error.message:'Something went wrong on the server'}); else res.end(); if (!error.status) console.error(error); }
  });
  server.requestTimeout=30000;
  return {server,db};
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const {server}=createApp(); const port=Number(process.env.PORT||3210);
  server.listen(port,'127.0.0.1',()=>console.log(`Life Memory listening on http://127.0.0.1:${port}`));
}
