// Controls the dedicated "Life Memory" Chrome profile over the Chrome DevTools Protocol (CDP).
// The server launches Chrome itself through Hyprland onto an invisible headless output (a virtual
// monitor), drives Google Photos with lib/capture.js, and can stop or restart it. Chrome stops
// drawing pages on hidden workspaces (no frames: clicks and full-size images never load), so the
// window must sit on a workspace that a monitor is actively showing, but not on the real screen.
// Chrome only allows remote debugging for a non-default --user-data-dir, and the port listens
// on 127.0.0.1 only. Anything running as this user can drive this profile through that port.
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { promisify } from 'node:util';
import os from 'node:os';
import path from 'node:path';
import { captureGooglePhoto, collectGooglePlaces } from './capture.js';

const run = promisify(execFile);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const PHOTOS = 'https://photos.google.com/';
const fail = (status, message) => Object.assign(new Error(message), { status });
const shellQuote = value => `'${String(value).replace(/'/g, `'\\''`)}'`;
const luaQuote = value => `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')}"`;
const SIGN_IN = 'Sign in to Google Photos in the Life Memory browser on the computer (Settings → Show browser), then try again.';

// Minimal CDP client over Node's built-in WebSocket.
async function connect(url) {
  const ws = new WebSocket(url);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(fail(503, 'Could not connect to the Life Memory browser.')); });
  let next = 0; const pending = new Map();
  ws.onmessage = event => {
    const message = JSON.parse(event.data);
    const waiter = pending.get(message.id); if (!waiter) return;
    pending.delete(message.id); clearTimeout(waiter.timer);
    message.error ? waiter.reject(new Error(message.error.message)) : waiter.resolve(message.result);
  };
  ws.onclose = () => { for (const waiter of pending.values()) { clearTimeout(waiter.timer); waiter.reject(fail(503, 'The Life Memory browser closed during the request.')); } pending.clear(); };
  return {
    send(method, params = {}, timeout = 30000) {
      const id = ++next;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { pending.delete(id); reject(fail(504, 'The Life Memory browser did not respond in time.')); }, timeout);
        pending.set(id, { resolve, reject, timer });
        ws.send(JSON.stringify({ id, method, params }));
      });
    },
    close() { ws.close(); },
  };
}

export function createBrowser({
  port = Number(process.env.BROWSER_DEBUG_PORT || 9223),
  profile = process.env.BROWSER_PROFILE || path.join(os.homedir(), '.local/share/life-memory/chrome-profile'),
  chrome = process.env.CHROME_BIN || 'google-chrome-stable',
  output = process.env.BROWSER_OUTPUT || 'LIFEMEMORY',
} = {}) {
  const base = `http://127.0.0.1:${port}`;
  let lastError = null;
  async function devtools(pathname, method = 'GET') {
    const response = await fetch(base + pathname, { method, signal: AbortSignal.timeout(3000) });
    if (!response.ok) throw fail(503, `Browser DevTools returned ${response.status}`);
    return response.json();
  }
  const version = () => devtools('/json/version').catch(() => null);
  const pages = async () => (await devtools('/json/list')).filter(t => t.type === 'page');
  const signedOut = url => /^https:\/\/(accounts\.google\.com|www\.google\.com\/photos\/about)/.test(url || '');

  // The service has no desktop environment of its own; find the running Hyprland session.
  function hyprlandEnv() {
    const dir = `/run/user/${process.getuid()}/hypr`;
    const sessions = existsSync(dir) ? readdirSync(dir).filter(name => existsSync(path.join(dir, name, '.socket.sock'))) : [];
    if (!sessions.length) throw fail(503, 'No desktop session is running. Log in to the computer so the Life Memory browser can open.');
    sessions.sort((a, b) => statSync(path.join(dir, b)).mtimeMs - statSync(path.join(dir, a)).mtimeMs);
    return { ...process.env, HYPRLAND_INSTANCE_SIGNATURE: sessions[0] };
  }

  const hypr = async (...args) => (await run('hyprctl', args, { env: hyprlandEnv(), timeout: 10000 })).stdout.trim();
  const hyprJson = async what => JSON.parse(await hypr('-j', what));
  const dispatch = async lua => { const out = await hypr('eval', `hl.dispatch(${lua})`); if (!/^ok/i.test(out)) throw fail(503, `Hyprland refused: ${out.slice(0, 200)}`); };
  const windowOf = async () => (await hyprJson('clients')).find(c => c.class === 'LifeMemoryChrome');
  // Run a Hyprland change without moving the user's focus off their own screen.
  async function keepingFocus(change) {
    const before = (await hyprJson('monitors')).find(m => m.focused);
    try { return await change(); } finally {
      const after = (await hyprJson('monitors')).find(m => m.focused);
      if (before && after?.name !== before.name) await dispatch(`hl.dsp.focus({ monitor = ${luaQuote(before.name)} })`).catch(() => {});
    }
  }
  // The virtual monitor (position fixed in ~/.config/hypr/monitors.lua) and the workspace it shows.
  async function virtualMonitor() {
    let monitor = (await hyprJson('monitors')).find(m => m.name === output);
    if (!monitor) {
      await keepingFocus(() => hypr('output', 'create', 'headless', output));
      for (let n = 0; n < 20 && !monitor; n++) { await sleep(100); monitor = (await hyprJson('monitors')).find(m => m.name === output); }
      if (!monitor) throw fail(503, `Could not create the ${output} virtual monitor.`);
    }
    return monitor;
  }
  // Put the Chrome window on the workspace the virtual monitor is showing.
  async function place() {
    const monitor = await virtualMonitor();
    const window = await windowOf();
    if (window && window.workspace.id !== monitor.activeWorkspace.id) await keepingFocus(() => dispatch(
      `hl.dsp.window.move({ workspace = ${luaQuote(String(monitor.activeWorkspace.id))}, follow = false, window = ${luaQuote(`address:${window.address}`)} })`));
  }

  async function status() {
    const info = await version();
    if (!info) return { running: false, signedIn: null, url: null, error: lastError };
    let list = []; try { list = await pages(); } catch {}
    const photos = list.find(p => p.url.startsWith(PHOTOS));
    const out = list.find(p => signedOut(p.url));
    return { running: true, signedIn: photos ? true : out ? false : null, url: (photos || out || list[0])?.url || null, error: lastError };
  }

  async function start() {
    if (await version()) { await place(); return status(); }
    mkdirSync(profile, { recursive: true, mode: 0o700 });
    const command = [chrome, `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`, '--remote-debugging-address=127.0.0.1',
      '--no-first-run', '--no-default-browser-check', '--class=LifeMemoryChrome',
      // Belt and braces: never throttle the page even if the compositor reports it occluded.
      '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling',
      PHOTOS].map(shellQuote).join(' ');
    const monitor = await virtualMonitor();
    const lua = `hl.exec_cmd(${luaQuote(`uwsm-app -- ${command}`)}, { workspace = ${luaQuote(`${monitor.activeWorkspace.id} silent`)} })`;
    const out = await keepingFocus(() => hypr('eval', lua));
    if (!/^ok/i.test(out)) throw fail(503, `Could not open the Life Memory browser: ${out.slice(0, 200)}`);
    for (let n = 0; n < 60 && !(await version()); n++) await sleep(250);
    if (!(await version())) throw fail(503, 'The Life Memory browser did not start. Check that Chrome is installed and the profile is not open elsewhere.');
    for (let n = 0; n < 40 && !(await windowOf()); n++) await sleep(250);
    await place();
    lastError = null;
    return status();
  }

  async function stop() {
    const info = await version();
    if (info) {
      const session = await connect(info.webSocketDebuggerUrl);
      try { await session.send('Browser.close', {}, 5000); } catch {} finally { session.close(); }
      for (let n = 0; n < 40 && (await version()); n++) await sleep(250);
    }
    return status();
  }

  async function restart() { await stop(); return start(); }

  // Bring the window onto the user's current screen (to sign in or look), and send it back.
  async function show() {
    await start();
    const screen = (await hyprJson('monitors')).find(m => m.focused && m.name !== output) || (await hyprJson('monitors')).find(m => m.name !== output);
    const window = await windowOf();
    if (!screen || !window) throw fail(503, 'The Life Memory browser window was not found.');
    await dispatch(`hl.dsp.window.move({ workspace = ${luaQuote(String(screen.activeWorkspace.id))}, follow = true, window = ${luaQuote(`address:${window.address}`)} })`);
    return status();
  }
  async function hide() { await start(); return status(); }

  // A Google Photos tab: reuse one, or open one if Chrome has none (e.g. after a restart).
  async function photosPage() {
    await start();
    let list = await pages();
    let page = list.find(p => p.url.startsWith(PHOTOS));
    if (page) return { page, fresh: false };
    if (list.some(p => signedOut(p.url))) throw fail(409, SIGN_IN);
    page = await devtools(`/json/new?${PHOTOS}`, 'PUT');
    for (let n = 0; n < 80; n++) {
      await sleep(250);
      const current = (await pages()).find(p => p.id === page.id);
      if (current && signedOut(current.url)) throw fail(409, SIGN_IN);
      if (current?.url.startsWith(PHOTOS) && current.title && !/^https?:/.test(current.title)) return { page: current, fresh: true };
    }
    throw fail(504, 'Google Photos took too long to load. Try again.');
  }

  async function capture(mode, options = {}) {
    try {
      const wasRunning = !!(await version());
      const { page, fresh: newTab } = await photosPage();
      const fresh = newTab || !wasRunning;
      const session = await connect(page.webSocketDebuggerUrl);
      // Google Photos navigation can make Chrome ask to be activated; hand focus straight back.
      try { return await keepingFocus(async () => {
        // Random picks start from a freshly loaded library: returning from the viewer makes Google
        // scroll back to the last photo later on, which would keep picks clustered in one place.
        let reloaded = false;
        if (mode === 'random') { await session.send('Page.navigate', { url: PHOTOS }); reloaded = true; await sleep(500); }
        // Refreshing a stored memory: open that exact photo, then read it like "current".
        if (options.url) {
          if (!/^https:\/\/photos\.google\.com\/photo\/[\w-]+$/.test(options.url)) throw fail(400, 'Not a Google Photos photo address.');
          await session.send('Page.navigate', { url: options.url }); reloaded = true; await sleep(500);
        }
        // A just-started or just-reloaded page may still be loading or redirecting Google Photos.
        let ready = '';
        for (let n = 0; n < 60 && ready !== 'complete'; n++) {
          try { ready = (await session.send('Runtime.evaluate', { expression: `location.href.startsWith(${JSON.stringify(PHOTOS)}) ? document.readyState : 'away'`, returnByValue: true }, 5000)).result?.value; } catch { ready = ''; }
          if (ready === 'away') throw fail(409, SIGN_IN);
          if (ready !== 'complete') await sleep(250);
        }
        if (fresh || reloaded || ready !== 'complete') await sleep(2500); // let the library grid render
        const result = await session.send('Runtime.evaluate', {
          expression: `(${captureGooglePhoto.toString()})(${JSON.stringify(mode)}, ${JSON.stringify(options)})`,
          awaitPromise: true, returnByValue: true, userGesture: true,
        }, 90000);
        if (result.exceptionDetails) throw fail(502, result.exceptionDetails.exception?.description?.split('\n')[0] || 'Capture failed in Google Photos.');
        const value = result.result?.value;
        if (!value) throw fail(502, 'Google Photos returned nothing. Reload Google Photos and try again.');
        if (value.error) throw fail(422, value.error);
        lastError = null;
        return value;
      }); } finally { session.close(); }
    } catch (error) { lastError = error.message; throw error; }
  }

  // Read the library's Places page in a tab of its own, so the photo tab (and a photo the user
  // left open for "Import the open photo") is untouched; the tab is closed afterwards.
  async function places() {
    await photosPage();
    const tab = await devtools(`/json/new?${PHOTOS}places`, 'PUT');
    try {
      const session = await connect(tab.webSocketDebuggerUrl);
      try { return await keepingFocus(async () => {
        let ready = '';
        for (let n = 0; n < 80 && ready !== 'complete'; n++) {
          await sleep(250);
          try { ready = (await session.send('Runtime.evaluate', { expression: `location.href.startsWith(${JSON.stringify(PHOTOS + 'places')}) ? document.readyState : 'away'`, returnByValue: true }, 5000)).result?.value; } catch { ready = ''; }
          if (ready === 'away' && n > 20) throw fail(409, SIGN_IN);
        }
        await sleep(2000);
        const result = await session.send('Runtime.evaluate', { expression: `(${collectGooglePlaces.toString()})()`, awaitPromise: true, returnByValue: true }, 180000);
        const value = result.result?.value;
        if (!value || value.error) throw fail(502, value?.error || 'Could not read Google Photos places.');
        return value.places;
      }); } finally { session.close(); }
    } finally { await devtools(`/json/close/${tab.id}`).catch(() => {}); }
  }

  return { status, start, stop, restart, show, hide, capture, places };
}
