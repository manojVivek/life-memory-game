import { shortPlace } from './places.js';
const clean = (value, limit = 1000) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
const KEYS = ['date', 'time', 'location', 'event', 'people', 'dish', 'description', 'camera', 'alt', 'filename', 'coordinates', 'landmark', 'landmarkAbout', 'landmarkUrl', 'rawDetails'];
export function normalizeMetadata(input = {}) {
  if (!input || typeof input !== 'object') input = {};
  const out = Object.fromEntries(KEYS.map(key => [key, clean(input[key], key === 'rawDetails' ? 12000 : 1000)]));
  // The reveal links here, so only ever a Wikipedia article.
  if (!out.landmarkUrl.startsWith('https://en.wikipedia.org/wiki/')) out.landmarkUrl = '';
  return out;
}

// Details you can be asked about (and correct). Notes you save override what Google Photos showed.
export const FIELDS = [
  ['date', 'When was this?', 'Try the year, then the month.'],
  ['location', 'Where were you?', 'Think of the city, place, or venue.'],
  ['event', 'What was the occasion or trip?', 'A trip, festival, celebration, or a day out.'],
  ['people', 'Who was with you?', 'Recall a name, or someone just outside the frame.'],
  ['dish', 'What were you eating?', 'Use this if there is food in the photo.'],
  ['description', 'What do you remember about this moment?', 'A small detail, a feeling, or what happened next.'],
];
// Most memorable first. One known detail is asked per round; repeat rounds rotate through them.
const ASK_ORDER = ['event', 'location', 'people', 'dish', 'date'];

export function questions(metadata, notes = {}) {
  return FIELDS.map(([key, prompt, hint]) => ({ key, prompt, hint, answer: clean(notes[key] ?? metadata[key]), source: Object.hasOwn(notes, key) ? 'Your saved memory' : metadata[key] ? 'From Google Photos · check for accuracy' : 'Add your own memory' }));
}

const CHOICE_PROMPTS = { date: 'Which year was this?', location: 'Where was this?', event: 'What was the occasion?', people: 'Who was with you?', dish: 'What were you eating?' };
const yearOf = value => (String(value).match(/\b(?:19|20)\d{2}\b/) || [])[0] || '';
function shuffle(list, rand) { const a = [...list]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }

// One round for this photo: the most memorable known detail, asked as a multiple choice so
// nobody has to type. Wrong options are real values from the user's other photos (or nearby
// years), so they are plausible. Rounds rotate through the askable details. When no detail can
// be asked that way, it falls back to an open "take a moment and recall" prompt.
// `pool` holds other photos' values per key; `now` bounds the year options.
// Keys in `ranked` have their pool ordered best first (places: nearest first); wrong options are
// then drawn from the first few of it rather than from all of it.
export function buildRound(list, round = 0, pool = {}, { rand = Math.random, now = new Date(), ranked = [] } = {}) {
  const askable = [];
  for (const key of ASK_ORDER) {
    // Places are asked by their own name ("Rome", not "Rome, Metropolitan City of Rome Capital,
    // Italy"), like the library's place names the wrong options come from.
    const full = list.find(q => q.key === key)?.answer;
    const answer = key === 'location' ? shortPlace(full) : full;
    if (!answer) continue;
    if (key === 'date') {
      const year = Number(yearOf(answer)); if (!year) continue;
      const near = [];
      for (let d = 1; d <= 6; d++) for (const y of [year - d, year + d]) if (y <= now.getFullYear() && y >= 1990) near.push(y);
      const options = [year, ...shuffle(near.slice(0, 6), rand).slice(0, 3)].sort((a, b) => a - b).map(String);
      askable.push({ key, prompt: CHOICE_PROMPTS.date, options, correct: String(year) });
    } else {
      // Drop options that look like another version of the answer ("Srilanka - Others" vs
      // "Sri Lanka - Dec, 17", "Coimbatore" vs "Coimbatore, Tamil Nadu"), and near-duplicates among themselves.
      const stem = v => v.toLowerCase().replace(/[^a-z]/g, '').slice(0, 6);
      const others = [];
      for (const v of (pool[key] || []).map(v => key === 'location' ? shortPlace(clean(v)) : clean(v))) if (v && stem(v) && stem(v) !== stem(answer) && !others.some(o => stem(o) === stem(v))) others.push(v);
      if (others.length < 2) continue;
      const wrong = ranked.includes(key) ? shuffle(others.slice(0, 6), rand).slice(0, 3) : shuffle(others, rand).slice(0, 3);
      askable.push({ key, prompt: CHOICE_PROMPTS[key], options: shuffle([answer, ...wrong], rand), correct: answer });
    }
  }
  if (!askable.length) return { key: 'description', prompt: 'Take a moment with this photo.', hint: 'What comes back to you? A place, a person, a feeling. Then reveal.', options: null, correct: '' };
  return askable[round % askable.length];
}

// Everything known about the photo, shown together once the answer is revealed.
export function facts(metadata, notes = {}) {
  const value = key => clean(notes[key] ?? metadata[key]);
  const when = [value('date'), Object.hasOwn(notes, 'date') ? '' : clean(metadata.time)].filter(Boolean).join(' · ');
  // The landmark (from Wikipedia, within 100 m of the photo's GPS position) carries a short
  // summary and a link to its article.
  const landmark = clean(metadata.landmark) ? { detail: clean(metadata.landmarkAbout), link: clean(metadata.landmarkUrl) } : {};
  return [
    ['When', when], ['Where', value('location')], ['Landmark', clean(metadata.landmark), landmark], ['Occasion', value('event')], ['Who', value('people')],
    ['Food', value('dish')], ['Story', value('description')], ['Camera', clean(metadata.camera)], ['File', clean(metadata.filename)],
  ].filter(([, v]) => v).map(([label, v, extra]) => ({ label, value: v, ...extra }));
}

export function nextReview(rating, previous = 0, now = Date.now()) {
  const days = rating === 'again' ? 0 : rating === 'hard' ? 1 : Math.min(90, Math.max(3, previous * 2));
  return { interval: days, due: now + (days ? days * 86400000 : 10 * 60000) };
}
