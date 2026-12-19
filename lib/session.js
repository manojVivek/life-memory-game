export const SESSION_SIZE = 5;
export const BUFFER_SIZE = 10;
const DAY = 86400000;

function candidate({ id, lastShown, notes, metadata }, now) {
  const date = String(notes?.date ?? metadata?.date ?? '').trim();
  const year = date.match(/\b(?:19|20)\d{2}\b/)?.[0] || '';
  // Read ISO months directly so a timezone shift can't put the first of a month in the previous one.
  const iso = date.match(/^\d{4}-(0[1-9]|1[0-2])\b/);
  const month = !year || date === year ? '' : iso ? Number(iso[1]) : new Date(date).getMonth() + 1 || '';
  // Unseen photos first. For repeats, use exact
  // age within 24 hours, then whole days. After a week they tie again.
  let age = 8;
  if (lastShown) {
    const days = (now - lastShown) / DAY;
    age = days < 1 ? days : Math.min(7, Math.floor(days));
  }
  return { id, year, month: `${year}-${month}`, age };
}

export function pickSession(photos, { now = Date.now(), rand = Math.random } = {}) {
  // Even a partial buffer gets its own session. Saved memories are the fallback.
  const buffered = photos.filter(p => p.buffered && !p.lastShown).sort((a, b) => a.imported - b.imported);
  const due = photos.filter(p => p.due <= now);
  let pool = (buffered.length ? buffered : due.length ? due : photos).map(p => candidate(p, now));
  const picked = [];
  const random = list => list[Math.floor(rand() * list.length)];
  function take(photo) {
    picked.push(photo);
    pool = pool.filter(p => p.id !== photo.id);
  }

  // Pick a year, then a month, then a photo. A busy trip gets the same chance as a
  // quiet month. Prefer periods used least so far, even across priority groups.
  function period(items, key) {
    const values = [...new Set(items.map(p => p[key]))];
    const count = value => picked.filter(p => p[key] === value).length;
    const min = Math.min(...values.map(count));
    const chosen = random(values.filter(value => count(value) === min));
    return items.filter(p => p[key] === chosen);
  }

  // Start with the longest-waiting photo so refills never strand it. Then
  // vary the periods, taking the oldest queued photo in each chosen month.
  if (buffered.length) take(pool[0]);
  while (pool.length && picked.length < SESSION_SIZE) {
    const oldest = pool.reduce((max, p) => Math.max(max, p.age), -Infinity);
    const years = period(pool.filter(p => p.age === oldest), 'year');
    const month = period(years, 'month');
    take(buffered.length ? month[0] : random(month));
  }
  return picked.map(p => p.id);
}
