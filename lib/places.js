// The game's own atlas: every place the user has photos from, with a position, so a "Where was
// this?" question can offer wrong answers that are near the right one (Rome → Florence, Milan,
// Vatican-free) instead of giveaways from another continent (Rome → Madurai).
// Places come from two sources and grow as the game discovers photos:
//  - Google Photos' Places page (every place in the library, names only), positioned by looking
//    the names up on English Wikipedia (only the names are sent);
//  - the photos captured into the game, whose own GPS position is exact and always wins.

// Options show the place's own name, not its region: "Rome", not "Rome, Metropolitan City of
// Rome Capital, Italy", so the right answer does not stand out by its length.
export const shortPlace = name => String(name || '').split(',')[0].trim();
export const placeKey = name => shortPlace(name).toLowerCase();

export function distanceKm(a, b) {
  const rad = x => x * Math.PI / 180;
  const dLat = rad(b.lat - a.lat), dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

// Wrong-answer candidates for a place, best first. Places closer than `minKm` are left out: they
// are the same city or a neighbourhood of it (Vatican City for Rome), so they would be confusing
// rather than wrong. Then nearest first; places without a known position come last.
export function rankPlaces(answer, candidates, { minKm = 25 } = {}) {
  const own = placeKey(answer.name);
  const seen = new Set([own]);
  const located = [], unknown = [];
  for (const c of candidates) {
    const key = placeKey(c.name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    if (answer.lat != null && c.lat != null) {
      const km = distanceKm(answer, c);
      if (km >= minKm) located.push({ name: shortPlace(c.name), km });
    } else unknown.push({ name: shortPlace(c.name) });
  }
  located.sort((a, b) => a.km - b.km);
  // With three or more places nearby, stop where places get much farther than those (Rome:
  // Florence, Pisa, Milan, then Paris and Berlin, but not Madurai). With fewer known, or without
  // the answer's own position, keep everything so a question can still be asked.
  if (located.length >= 3) return located.filter(c => c.km <= Math.max(3 * located[2].km, 300)).map(c => c.name);
  return [...located, ...unknown].map(c => c.name);
}

// Positions for place names from English Wikipedia, 50 names per request. Names that are
// ambiguous (disambiguation pages, people's names) or have no coordinates come back absent.
export async function geocode(names, { fetch = globalThis.fetch } = {}) {
  const found = new Map();
  for (let i = 0; i < names.length; i += 50) {
    const batch = names.slice(i, i + 50);
    const params = new URLSearchParams({
      action: 'query', format: 'json', formatversion: '2', redirects: '1',
      titles: batch.join('|'), prop: 'coordinates|pageprops', ppprop: 'disambiguation', colimit: 'max',
    });
    let data;
    try {
      const response = await fetch(`https://en.wikipedia.org/w/api.php?${params}`, {
        headers: { 'User-Agent': 'LifeMemory/2.0 (private photo recall game)', 'Api-User-Agent': 'LifeMemory/2.0' },
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) continue;
      data = await response.json();
    } catch { continue; }
    // Follow Wikipedia's renames back to the names asked for ("Bengaluru" → "Bangalore").
    const target = new Map(batch.map(n => [n, n]));
    for (const step of [...(data.query?.normalized || []), ...(data.query?.redirects || [])])
      for (const [name, title] of target) if (title === step.from) target.set(name, step.to);
    const pages = new Map((data.query?.pages || []).map(p => [p.title, p]));
    for (const [name, title] of target) {
      const page = pages.get(title), c = page?.coordinates?.[0];
      if (page && !page.missing && !Object.hasOwn(page.pageprops || {}, 'disambiguation') && c && Number.isFinite(c.lat) && Number.isFinite(c.lon)) found.set(name, { lat: c.lat, lon: c.lon });
    }
  }
  return found;
}
