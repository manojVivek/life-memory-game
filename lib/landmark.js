// Names the landmark a photo was taken at, from English Wikipedia's location search: articles
// whose coordinates are within RADIUS metres of the photo's GPS position (read from the Google
// Photos map link). Only the coordinates are sent; no photo, name, or account detail. Several
// articles are often that close (a square, a fountain, the monument across it), so the most
// substantial article wins: the Pantheon over the Fontana del Pantheon beside it. Regions,
// cities, and districts are skipped, since "Where" already names them.
export const RADIUS = 100;
const SKIP_TYPES = new Set(['country', 'state', 'adm1st', 'adm2nd', 'adm3rd', 'city', 'satellite', 'globe']);
const API = 'https://en.wikipedia.org/w/api.php';

export function parseCoordinates(value) {
  const match = /^\s*(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)\s*$/.exec(String(value || ''));
  if (!match) return null;
  const lat = Number(match[1]), lon = Number(match[2]);
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && (lat || lon) ? { lat, lon } : null;
}

// Wikipedia intros open with pronunciations and etymology in brackets ("The Pantheon (UK: , US: ;
// Latin: Pantheum, from …) is …"); drop bracketed asides, innermost first, for a readable summary.
function tidy(text) {
  let out = String(text).replace(/\s+/g, ' ');
  for (let previous = ''; previous !== out;) { previous = out; out = out.replace(/\s*[(（][^()（）]*[)）]/g, ''); }
  return out.replace(/\s+([,.;:])/g, '$1').trim();
}

// Pick the landmark from a Wikipedia API response (formatversion=2). Exported for tests.
export function pickLandmark(response) {
  const pages = (response?.query?.pages || []).filter(p => {
    const c = p.coordinates?.[0];
    return p.title && !p.missing && c && c.dist <= RADIUS && !SKIP_TYPES.has(c.type);
  });
  pages.sort((a, b) => (b.length || 0) - (a.length || 0) || a.coordinates[0].dist - b.coordinates[0].dist);
  const best = pages[0];
  if (!best) return null;
  return {
    landmark: best.title.slice(0, 200),
    landmarkAbout: tidy(best.extract || best.description || '').slice(0, 600),
    landmarkUrl: `https://en.wikipedia.org/wiki/${encodeURIComponent(best.title.replace(/ /g, '_'))}`,
  };
}

// Returns {landmark, landmarkAbout, landmarkUrl}, all empty when nothing notable is that close or
// Wikipedia cannot be reached: a capture never fails because of this lookup.
export async function findLandmark(coordinates, { fetch = globalThis.fetch } = {}) {
  const empty = { landmark: '', landmarkAbout: '', landmarkUrl: '' };
  const point = parseCoordinates(coordinates);
  if (!point) return empty;
  const coord = `${point.lat}|${point.lon}`;
  const params = new URLSearchParams({
    action: 'query', format: 'json', formatversion: '2', redirects: '1',
    generator: 'geosearch', ggscoord: coord, ggsradius: String(RADIUS), ggslimit: '20',
    prop: 'coordinates|info|extracts|description', coprop: 'type', codistancefrompoint: coord,
    exintro: '1', explaintext: '1', exsentences: '2', exlimit: '20',
  });
  try {
    const response = await fetch(`${API}?${params}`, {
      headers: { 'User-Agent': 'LifeMemory/2.0 (private photo recall game)', 'Api-User-Agent': 'LifeMemory/2.0' },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return empty;
    return pickLandmark(await response.json()) || empty;
  } catch { return empty; }
}
