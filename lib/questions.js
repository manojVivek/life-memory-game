const clean = (value, limit = 1000) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
export function normalizeMetadata(input = {}) {
  if (!input || typeof input !== 'object') input = {};
  return Object.fromEntries(['date', 'location', 'people', 'dish', 'description', 'alt', 'filename', 'rawDetails'].map(key => [key, clean(input[key], key === 'rawDetails' ? 12000 : 1000)]));
}
export function questions(metadata, notes = {}) {
  const fields = [
    ['date', 'When was this?', 'Try the year, then the month.'],
    ['location', 'Where were you?', 'Think of the city, place, or occasion.'],
    ['people', 'Who was with you?', 'Recall a name or someone just outside the frame.'],
    ['dish', 'What were you eating?', 'Use this prompt if there is food in the photo.'],
    ['description', 'What do you remember about this moment?', 'A small detail, a feeling, or what happened next.']
  ];
  return fields.map(([key, prompt, hint]) => ({ key, prompt, hint, answer: clean(notes[key] ?? metadata[key]), source: Object.hasOwn(notes, key) ? 'Your saved memory' : metadata[key] ? 'Google Photos visible details · check for accuracy' : 'Add your own memory' }));
}
export function nextReview(rating, previous = 0, now = Date.now()) {
  const days = rating === 'again' ? 0 : rating === 'hard' ? 1 : Math.min(90, Math.max(3, previous * 2));
  return { interval: days, due: now + (days ? days * 86400000 : 10 * 60000) };
}
