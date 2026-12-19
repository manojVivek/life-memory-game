import { BUFFER_SIZE } from './session.js';

// When the first result looks like a screenshot, repeats a recent date or
// lacks clues, try another. Keep the better of the two even in a small library.
function preference({ date, filename, people, location, event, description } = {}, recent) {
  if (/screen[\s_-]*(shot|record)/i.test(filename)) return 0;
  if (date && recent.includes(date)) return 1;
  return people || location || event || description ? 3 : 2;
}

export async function pickForBuffer(capture, recent) {
  const first = await capture();
  const score = preference(first.metadata, recent);
  if (score === 3) return first;
  let second;
  try { second = await capture(); } catch { return first; }
  return preference(second.metadata, recent) > score ? second : first;
}

// A single producer. The database is the queue, so a restart or a second phone
// cannot lose its contents. Recount after every capture: more photos might have
// been viewed in the meantime.
export function createBuffer({ count, paused, add, now = Date.now }) {
  let worker = null, error = '', retryAt = 0, failures = 0;
  function status() {
    return { ready: count(), size: BUFFER_SIZE, filling: !!worker, paused: paused(), error };
  }
  async function fill() {
    while (!paused() && count() < BUFFER_SIZE) {
      await add();
      retryAt = 0;
      failures = 0;
      error = '';
    }
  }
  function refill({ retry = false } = {}) {
    if (worker) return worker;
    if (paused() || count() >= BUFFER_SIZE || (!retry && now() < retryAt)) return;
    worker = fill().catch(e => {
      if (paused()) return;
      error = String(e.message || 'Could not fetch new photos.').slice(0, 300);
      // A signed-out browser or an exhausted library should not be hammered.
      retryAt = now() + Math.min(30, 2 ** failures++) * 60000;
    }).finally(() => { worker = null; });
    return worker;
  }
  return { status, refill };
}
