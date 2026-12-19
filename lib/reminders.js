// When to send reminders: once a day at a chosen time (this computer's clock), or every five
// minutes while testing. Testing ends by itself and becomes the daily reminder.
import { SESSION_SIZE } from './session.js';
import { checkSubscription, createVapidKeys, sendPush } from './push.js';

export const TEST_EVERY = 5 * 60000;
export const TEST_FOR = 2 * 3600000;
const GRACE = 2 * 3600000; // a computer that was asleep at the chosen time still sends, up to this late
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const dayOf = ms => { const d = new Date(ms); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; };
const timeOn = (ms, time) => { const d = new Date(ms); const [h, m] = time.split(':').map(Number); d.setHours(h, m, 0, 0); return d.getTime(); };

export function createReminders({ db, getMeta, setMeta, send = sendPush, now = Date.now }) {
  db.exec('CREATE TABLE IF NOT EXISTS push_devices (endpoint TEXT PRIMARY KEY, p256dh TEXT NOT NULL, auth TEXT NOT NULL, created INTEGER NOT NULL)');
  if (!getMeta('vapid')) setMeta('vapid', JSON.stringify(createVapidKeys()));
  const keys = JSON.parse(getMeta('vapid'));
  const devices = () => db.prepare('SELECT * FROM push_devices').all();
  const mode = () => getMeta('reminderMode') || 'off';
  const time = () => getMeta('reminderTime') || '20:00';

  function status() {
    const count = devices().length, at = now();
    let next = null;
    if (count && mode() === 'test') next = Math.max(at, Number(getMeta('reminderTestLast')) + TEST_EVERY);
    if (count && mode() === 'daily') {
      next = timeOn(at, time());
      if (getMeta('reminderDay') === dayOf(at) || at - next > GRACE) { const d = new Date(next); d.setDate(d.getDate() + 1); next = d.getTime(); }
    }
    return { mode: mode(), time: time(), devices: count, publicKey: keys.publicKey, next, testUntil: mode() === 'test' ? Number(getMeta('reminderTestUntil')) : null, lastSent: Number(getMeta('reminderSent')) || null, error: getMeta('reminderError') || '' };
  }

  function configure({ mode: wanted = mode(), time: at = time() }) {
    if (!['off', 'daily', 'test'].includes(wanted)) fail(400, 'Unknown reminder choice');
    if (typeof at !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(at)) fail(400, 'Choose a time');
    const t = now();
    setMeta('reminderMode', wanted); setMeta('reminderTime', at);
    if (wanted === 'test') { setMeta('reminderTestLast', t); setMeta('reminderTestUntil', t + TEST_FOR); }
    // A time that has already passed today starts tomorrow instead of firing at once.
    setMeta('reminderDay', timeOn(t, at) <= t ? dayOf(t) : '');
    return status();
  }

  function subscribe(input) {
    const s = checkSubscription(input);
    db.prepare('INSERT INTO push_devices VALUES (?,?,?,?) ON CONFLICT(endpoint) DO UPDATE SET p256dh=excluded.p256dh,auth=excluded.auth').run(s.endpoint, s.p256dh, s.auth, now());
    // The first device starts in testing mode, so it is quickly clear whether reminders arrive.
    return getMeta('reminderMode') ? status() : configure({ mode: 'test' });
  }
  function unsubscribe(endpoint) { db.prepare('DELETE FROM push_devices WHERE endpoint=?').run(String(endpoint || '')); return status(); }

  function message(test) {
    const ready = Math.min(SESSION_SIZE, db.prepare('SELECT COUNT(*) AS n FROM photos WHERE buffered=1').get().n);
    const body = ready ? `${ready} ${ready === 1 ? 'new memory is' : 'new memories are'} waiting. How much can you recall?` : 'Revisit a few saved memories while new photos load?';
    const clock = new Date(now()).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
    return { title: test ? `Test reminder · ${clock}` : 'Time for a memory', body, tag: test ? `test-${now()}` : 'daily', url: '/#review' };
  }

  // Sends to one device, or to all of them. Returns how many the push service accepted.
  async function deliver({ test = false, endpoint } = {}) {
    const targets = devices().filter(d => !endpoint || d.endpoint === endpoint), text = message(test);
    const results = await Promise.all(targets.map(async d => {
      const result = await send(d, text, keys, { ttl: test ? 300 : 4 * 3600 });
      if (result.gone) unsubscribe(d.endpoint);
      return result;
    }));
    const sent = results.filter(r => r.ok).length;
    if (sent) setMeta('reminderSent', now());
    if (targets.length) setMeta('reminderError', results.find(r => !r.ok)?.error || '');
    return sent;
  }

  async function sendTest(endpoint) {
    if (!devices().some(d => d.endpoint === endpoint)) fail(409, 'Turn on notifications on this device first.');
    if (!await deliver({ test: true, endpoint })) fail(502, getMeta('reminderError') || 'The test notification could not be sent.');
    return status();
  }

  let busy = false;
  async function tick() {
    if (busy || mode() === 'off' || !devices().length) return;
    busy = true;
    try {
      const t = now();
      if (mode() === 'test') {
        if (t >= Number(getMeta('reminderTestUntil'))) { configure({ mode: 'daily' }); return; }
        if (t - Number(getMeta('reminderTestLast')) < TEST_EVERY) return;
        setMeta('reminderTestLast', t);
        await deliver({ test: true });
      } else {
        const late = t - timeOn(t, time());
        if (late < 0 || late > GRACE || getMeta('reminderDay') === dayOf(t)) return;
        // Not marked as done when nothing got through (offline): the next tick tries again.
        if (await deliver()) setMeta('reminderDay', dayOf(t));
      }
    } finally { busy = false; }
  }
  return { status, configure, subscribe, unsubscribe, sendTest, tick };
}
