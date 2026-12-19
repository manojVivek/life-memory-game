// Life Memory — phone-first client. Vanilla JS, no build step.
const app = document.querySelector('#app');
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const icon = {
  close: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  back: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14.5 5.5L8 12l6.5 6.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  chevron: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9.5 5.5L16 12l-6.5 6.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  plus: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  alert: '<svg viewBox="0 0 24 24" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.8v5M12 16.2v.1"/></g></svg>',
  spark: '<svg viewBox="0 0 24 24" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 3v18M4.2 7.5l15.6 9M4.2 16.5l15.6-9"/></g></svg>'
};

const SHORT = { date: 'When', location: 'Where', event: 'Occasion', people: 'Who', dish: 'Food', description: 'Story' };

let state = null;
let session = null;      // { ids, index, results, returnTo, done, more }
let current = null;      // photo being recalled, with questions[]
let questionIndex = 0;
let revealed = false;
let guess = '';
let routeVersion = 0;
let dismissedJob = null;
try { dismissedJob = sessionStorage.getItem('lm.dismissedJob'); } catch {}

// ---------- API ----------
async function api(path, body, method = body === undefined ? 'GET' : 'POST') {
  let response;
  try {
    response = await fetch(path, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-Memory-Client': '1' },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {})
    });
  } catch {
    throw new Error('Can’t reach Life Memory right now. Check your connection and try again.');
  }
  let data = null;
  try { data = await response.json(); } catch {}
  if (!response.ok) {
    const error = new Error(data?.error || 'Something went wrong. Please try again.');
    error.status = response.status;
    throw error;
  }
  return data ?? {};
}

// ---------- Small helpers ----------
let toastTimer;
function toast(text) {
  const el = document.querySelector('#toast');
  el.textContent = text;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 5000);
}

function confirmSheet({ title, body, confirmLabel }) {
  const sheet = document.querySelector('#sheet');
  if (!sheet || typeof sheet.showModal !== 'function') return Promise.resolve(window.confirm(`${title}\n\n${body}`));
  sheet.querySelector('#sheet-title').textContent = title;
  sheet.querySelector('#sheet-body').textContent = body;
  sheet.querySelector('#sheet-confirm').textContent = confirmLabel;
  sheet.returnValue = 'cancel';
  return new Promise(resolve => {
    sheet.addEventListener('close', () => resolve(sheet.returnValue === 'confirm'), { once: true });
    sheet.showModal();
  });
}
document.querySelector('#sheet')?.addEventListener('click', event => {
  if (event.target === event.currentTarget) event.currentTarget.close('cancel'); // tap on the backdrop
});

const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
const shortDate = value => new Date(value).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
function ago(time) {
  const minutes = Math.round((Date.now() - time) / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 1440) return `${Math.round(minutes / 60)} hr ago`;
  return shortDate(time);
}
function greeting() {
  const hour = new Date().getHours();
  return hour < 5 ? 'Good evening' : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
}

// Upcoming picks stay out of Memories until they have been played.
const savedPhotos = () => state.photos.filter(p => !p.buffered);
const jobs = () => state?.jobs ?? [];
const isActive = job => job && (job.state === 'pending' || job.state === 'running');
const activeJob = () => jobs().find(isActive) || null;
const photoTitle = p => p.notes?.location || p.metadata?.location || 'A moment to remember';
const photoDate = p => p.notes?.date || p.metadata?.date || '';

// The server's own browser that fetches photos. `state.browser` may be missing on older servers.
function connection() {
  const b = state?.browser;
  if (!b || typeof b !== 'object') return { level: 'unknown', title: 'Checking the photo connection…', detail: 'Status isn’t available yet.' };
  if (!b.running) return { level: 'off', title: 'Photo browser is off', detail: b.error || 'Turn it on to bring in new photos. Playing with the memories you already have works either way.', banner: 'New photos are paused — the photo browser is off.' };
  if (b.signedIn === false) return { level: 'attention', title: 'Sign-in needed', detail: 'The photo browser is open but isn’t signed in to Google Photos.', banner: 'Google Photos needs a quick sign-in before new photos can arrive.' };
  if (b.error) return { level: 'attention', title: 'Something needs a look', detail: b.error, banner: 'The photo connection needs a quick look.' };
  if (b.signedIn === null || b.signedIn === undefined) return { level: 'unknown', title: 'Photo browser is on', detail: 'Checking the Google Photos sign-in…' };
  return { level: 'ok', title: 'Connected to Google Photos', detail: 'New photos can be added whenever you like.' };
}

function parseRoute() {
  const [raw = '', id = ''] = location.hash.slice(1).split('/');
  const alias = { '': 'play', library: 'memories', connect: 'settings', setup: 'settings', edit: 'memory' };
  const name = alias[raw] ?? raw;
  return ['play', 'review', 'session', 'memories', 'memory', 'settings'].includes(name) ? { name, id } : { name: 'play', id: '' };
}

function updateChrome(route = parseRoute()) {
  const tab = route.name === 'memory' ? 'memories' : ['session', 'review'].includes(route.name) ? 'play' : route.name;
  document.querySelectorAll('.tabbar a').forEach(a => {
    if (a.dataset.tab === tab) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  document.body.classList.toggle('in-session', route.name === 'session');
  const badge = document.querySelector('#settings-badge');
  if (badge) badge.hidden = !connection().banner;
}

// ---------- Shared fragments ----------
function attentionHtml() {
  const c = connection();
  if (!c.banner) return '';
  return `<a class="notice" href="#settings"><span class="notice-icon">${icon.alert}</span><span class="notice-text">${esc(c.banner)}<b>Open Settings</b></span><span class="notice-go">${icon.chevron}</span></a>`;
}

function jobHtml({ failures = true } = {}) {
  const job = jobs()[0];
  if (!job) return '';
  if (isActive(job)) {
    return `<div class="job" role="status"><span class="spinner" aria-hidden="true"></span><div><strong>${job.kind === 'current' ? 'Importing the open photo…' : job.kind === 'refresh' ? 'Refreshing details…' : 'Finding a photo for you…'}</strong><span>Usually ready in under half a minute.</span></div></div>`;
  }
  if (failures && job.state === 'failed' && job.id !== dismissedJob && Date.now() - job.created < 15 * 60000) {
    return `<div class="job job-failed" role="status"><span class="notice-icon">${icon.alert}</span><div><strong>That photo didn’t make it</strong><span>${esc(job.error || 'Something interrupted the import.')}</span><div class="job-actions"><button class="btn btn-small btn-secondary" data-action="request" data-kind="${esc(job.kind)}">Try again</button><a class="btn btn-small btn-quiet" href="#settings">Settings</a><button class="btn btn-small btn-quiet" data-action="dismiss-job" data-id="${esc(job.id)}">Dismiss</button></div></div></div>`;
  }
  return '';
}

function addPhotoButton(cls = 'btn-secondary') {
  return `<button class="btn ${cls}" data-action="request" data-kind="random" ${activeJob() ? 'disabled' : ''}>${icon.plus}<span>Pick a photo</span></button>`;
}

function bufferText() {
  const { ready, size, paused, filling, error } = state.buffer;
  const detail = paused ? 'Refills paused' : error ? 'Check Settings' : filling ? 'Finding more…' : '';
  return `${ready} of ${size} ready${detail ? ' · ' + detail : ''}`;
}

// ---------- Play ----------
function renderPlay() {
  const count = savedPhotos().length, ready = state.buffer.ready;
  if (!state.photos.length) {
    app.innerHTML = `<section class="screen">
      <div class="welcome">
        <div class="welcome-art" aria-hidden="true">${icon.spark}</div>
        <p class="eyebrow">Welcome</p>
        <h1>Your story starts with a photo.</h1>
        <p class="lead">${state.buffer.filling ? 'Finding your first photos in Google Photos…' : 'Connect Google Photos to get a fresh selection of memories each time you play.'}</p>
        <div class="stack-actions">${addPhotoButton('btn-primary btn-large')}</div>
      </div>
      ${jobHtml()}${attentionHtml()}
    </section>`;
    return;
  }
  const cover = state.photos.find(p => p.id === state.sessionIds[0]);
  const sessionCount = state.sessionIds.length;
  app.innerHTML = `<section class="screen">
    <p class="eyebrow">${greeting()}</p>
    <article class="today">
      <div class="today-photo"><img src="${esc(cover.image)}" alt="One of your memories"><span class="pill">${esc(bufferText())}</span></div>
      <div class="today-copy">
        <h1>${ready ? 'A few quiet minutes with your memories.' : 'No new photos ready yet.'}</h1>
        <p class="lead">${ready ? `${plural(sessionCount, 'new photo')}. Look closely, recall a detail, then see how you did.` : `You can still revisit ${plural(sessionCount, 'saved photo')}.`}</p>
        <button class="btn btn-primary btn-large btn-block" data-action="start" data-practice="${!ready}">${ready ? 'Start today’s session' : 'Practice saved memories'}</button>
      </div>
    </article>
    <section class="stats" aria-label="Your progress">
      <div class="stat"><strong>${count}</strong><span>${count === 1 ? 'memory' : 'memories'}</span></div>
      <div class="stat"><strong>${ready}</strong><span>new ${ready === 1 ? 'photo' : 'photos'}</span></div>
      <div class="stat"><strong>${Number(state.reviews) || 0}</strong><span>revisited</span></div>
    </section>
    <section class="card add-card">
      <div><h2>Add a new memory</h2><p class="muted">Bring in another photo from your Google Photos.</p></div>
      ${addPhotoButton()}
    </section>
    ${jobHtml()}${attentionHtml()}
  </section>`;
}

// ---------- Memories ----------
function renderMemories() {
  const list = savedPhotos();
  app.innerHTML = `<section class="screen">
    <div class="screen-head">
      <div><h1>Memories</h1><p class="muted">${list.length ? `${plural(list.length, 'photo')} · tap one to add the details only you know` : 'Your own little time capsule'}</p></div>
      ${list.length ? addPhotoButton('btn-secondary btn-small') : ''}
    </div>
    ${state.practiceIds?.length ? '<button class="btn btn-secondary btn-block" data-action="start" data-practice="true">Practice saved memories</button>' : ''}
    ${jobHtml()}${attentionHtml()}
    ${list.length ? `<ul class="grid">${list.map((p, i) => `<li><a class="memory" href="#memory/${esc(p.id)}">
        <span class="memory-photo"><img src="${esc(p.image)}" alt="Memory ${i + 1}: ${esc(photoTitle(p))}" loading="lazy">${p.due <= Date.now() ? '<span class="pill">Ready</span>' : ''}</span>
        <span class="memory-title">${esc(photoTitle(p))}</span>
        <span class="memory-date">${esc(photoDate(p) || 'Add a date')}</span>
      </a></li>`).join('')}</ul>` : `<div class="empty"><div class="welcome-art" aria-hidden="true">${icon.spark}</div><h2>No memories yet</h2><p class="muted">Photos appear here as you play. You can also add a photo yourself.</p>${addPhotoButton('btn-primary')}</div>`}
  </section>`;
}

// ---------- Memory detail ----------
async function renderMemory(id, version) {
  const photo = await api(`/api/photos/${encodeURIComponent(id)}`);
  if (version !== routeVersion) return;
  const title = photo.notes?.location || photo.metadata?.location || 'A moment to remember';
  const source = /^https:\/\//.test(photo.source || '') ? photo.source : '';
  app.innerHTML = `<section class="screen detail">
    <a class="back" href="#memories">${icon.back}<span>Memories</span></a>
    <div class="detail-layout">
      <figure class="detail-photo"><img src="/api/photos/${esc(photo.id)}/image" alt="The photo for this memory"></figure>
      <div class="detail-main">
        <h1>${esc(title)}</h1>
        <p class="muted">Added ${esc(shortDate(photo.imported))}${source ? ` · <a href="${esc(source)}" target="_blank" rel="noreferrer noopener">Open in Google Photos</a>` : ''}</p>
        <button class="btn btn-secondary btn-block" data-action="single" data-id="${esc(photo.id)}">Revisit this memory</button>
        <form id="details-form" class="card form">
          <h2>The details only you know</h2>
          <p class="muted">Whatever you save here becomes a question next time.</p>
          ${photo.questions.map(q => `<div class="field"><label for="field-${esc(q.key)}">${esc(q.prompt)}</label>${q.key === 'description'
            ? `<textarea id="field-${esc(q.key)}" name="${esc(q.key)}" maxlength="1000" rows="4">${esc(q.answer)}</textarea>`
            : `<input id="field-${esc(q.key)}" name="${esc(q.key)}" value="${esc(q.answer)}" maxlength="1000" autocomplete="off">`}</div>`).join('')}
          <button class="btn btn-primary btn-block">Save details</button>
        </form>
        <button class="btn btn-quiet btn-block" data-action="refresh" data-id="${esc(photo.id)}">Refresh details from Google Photos</button>
        <details class="card disclosure"><summary>Original details from Google Photos</summary><p class="muted">These can include stray text from the page. Copy anything useful into the fields above.</p><pre>${esc(photo.metadata?.rawDetails || 'No extra details came with this photo.')}</pre></details>
        <button class="btn btn-quiet btn-danger-text btn-block" data-action="delete" data-id="${esc(photo.id)}">Remove from Life Memory</button>
      </div>
    </div>
  </section>`;
  document.querySelector('#details-form').addEventListener('submit', async event => {
    event.preventDefault();
    const button = event.target.querySelector('button');
    button.disabled = true;
    try {
      await api(`/api/photos/${encodeURIComponent(id)}/notes`, Object.fromEntries(new FormData(event.target)));
      toast('Saved. These details will show up in future sessions.');
    } catch (error) { toast(error.message); } finally { button.disabled = false; }
  });
}

// ---------- Settings (everything technical lives here) ----------
function renderSettings() {
  const c = connection(), b = state?.browser || null, running = Boolean(b?.running);
  const recent = jobs().slice(0, 5);
  const standalone = window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true;
  const jobLabel = job => `${job.kind === 'current' ? 'Open photo' : job.kind === 'refresh' ? 'Refreshed details' : 'Picked photo'} · ${job.state === 'done' ? (job.kind === 'refresh' ? 'updated' : 'added') : job.state === 'failed' ? 'didn’t work' : 'in progress'}`;
  app.innerHTML = `<section class="screen settings">
    <div class="screen-head"><div><h1>Settings</h1><p class="muted">Everything behind the scenes, in one place.</p></div></div>

    <section class="card" aria-labelledby="set-connection">
      <h2 id="set-connection">Google Photos connection</h2>
      <div class="status status-${c.level}" role="status"><i class="status-dot" aria-hidden="true"></i><div><strong>${esc(c.title)}</strong><span>${esc(c.detail)}</span></div></div>
      ${b && running && b.signedIn === false ? `<div class="callout"><strong>Sign in once on your computer</strong><ol><li>Be at the computer that runs Life Memory.</li><li>Tap <b>Show on computer</b> below. The photo browser appears on that computer’s screen.</li><li>Sign in to Google Photos in that window, then tap <b>Hide</b>.</li></ol><p>You only need to do this once. This page updates by itself when it’s done.</p></div>` : ''}
      <p class="muted">Life Memory uses a separate Chrome window on your computer to keep ${state.buffer.size} new photos ready. Each time you play a photo, it picks another from Google Photos. Turn off the photo browser to pause refills.</p>
      <p class="muted">${esc(state.buffer.paused && running ? 'Hide the photo browser to resume refills.' : state.buffer.error || bufferText())}</p>
      <div class="row-actions">
        ${running
          ? `<button class="btn btn-secondary" data-action="browser" data-op="show">Show on computer</button><button class="btn btn-quiet" data-action="browser" data-op="hide">Hide</button><button class="btn btn-secondary" data-action="browser" data-op="restart">Restart browser</button><button class="btn btn-quiet" data-action="browser" data-op="stop">Turn off</button>`
          : `<button class="btn btn-primary" data-action="browser" data-op="start">Turn on photo browser</button>`}
      </div>
      ${b?.url ? `<p class="fineprint">Currently open: <span class="mono">${esc(b.url)}</span></p>` : ''}
    </section>

    ${remindersCard(standalone)}

    <section class="card" aria-labelledby="set-add">
      <h2 id="set-add">Add photos</h2>
      <div class="setting-row"><div><strong>Pick a photo</strong><span>Chooses one from your Google Photos library.</span></div><button class="btn btn-secondary btn-small" data-action="request" data-kind="random" ${activeJob() ? 'disabled' : ''}>Pick</button></div>
      <div class="setting-row"><div><strong>Import the open photo</strong><span>Brings in whichever photo is open in the photo browser on your computer.</span></div><button class="btn btn-secondary btn-small" data-action="request" data-kind="current" ${activeJob() ? 'disabled' : ''}>Import</button></div>
      ${placesRow()}
      ${jobHtml({ failures: false })}
      ${recent.length ? `<h3>Recent requests</h3><ul class="log">${recent.map(job => `<li class="log-${esc(job.state)}"><i class="status-dot" aria-hidden="true"></i><div><strong>${esc(jobLabel(job))}</strong>${job.state === 'failed' && job.error ? `<span>${esc(job.error)}</span>` : ''}</div><time>${esc(ago(job.created))}</time></li>`).join('')}</ul>` : ''}
    </section>

    ${standalone ? '' : `<section class="card" aria-labelledby="set-install">
      <h2 id="set-install">Keep it on your home screen</h2>
      <p class="muted">On iPhone, open this page in Safari, tap <b>Share</b>, then <b>Add to Home Screen</b>. On Android, open the browser menu and choose <b>Add to Home screen</b>. Life Memory then opens full screen like any other app.</p>
    </section>`}

    <section class="card" aria-labelledby="set-privacy">
      <h2 id="set-privacy">Privacy</h2>
      <ul class="bullets">
        <li>Your photos and notes are stored on your own computer, at up to 1600px.</li>
        <li>Only you can open this app, over your private network.</li>
        <li>Nothing is sent to an AI service. Dates and places come from what Google Photos shows; the rest is yours to add.</li>
        <li>Wikipedia is asked two things: the landmark within 100 m of a photo's GPS position (only the position is sent), and where your library's place names are (only the names are sent).</li>
        <li>Reminders travel through your phone maker’s notification service (Apple’s on iPhone), encrypted so only your phone can read them. They never include a photo or its details.</li>
        <li>Your Google sign-in stays inside the photo browser on your computer.</li>
        <li>Removing a memory here never touches the original in Google Photos.</li>
      </ul>
    </section>

    <section class="card" aria-labelledby="set-about">
      <h2 id="set-about">About</h2>
      <dl class="facts">
        <div><dt>Memories</dt><dd>${savedPhotos().length}</dd></div>
        <div><dt>Times revisited</dt><dd>${Number(state?.reviews) || 0}</dd></div>
        ${state?.publicUrl ? `<div><dt>App address</dt><dd class="mono">${esc(state.publicUrl)}</dd></div>` : ''}
      </dl>
    </section>
  </section>`;
}

// ---------- Reminders ----------
// Notifications belong to each device: `device` is this one's push subscription, if it has one.
const canPush = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
let worker = null, device = null;

function remindersCard(standalone) {
  const r = state?.reminders;
  if (!r) return '';
  const card = inner => `<section class="card" aria-labelledby="set-reminders"><h2 id="set-reminders">Reminders</h2>${inner}</section>`;
  if (!canPush) return card(`<p class="muted">${standalone ? 'This device can’t show notifications from Life Memory.' : 'On iPhone, notifications only work from the Home Screen app. Add Life Memory to your Home Screen, open it from that icon, then come back to this page.'}</p>`);
  if (Notification.permission === 'denied') return card('<p class="muted">Notifications are blocked for Life Memory on this device. On iPhone, allow them in <b>Settings → Notifications → Life Memory</b>, then reopen the app.</p>');
  if (!device) return card(`<p class="muted">Get a nudge to play, even when the app is closed.</p><button class="btn btn-primary btn-block" data-action="push-on">Turn on notifications</button>`);
  const clock = ms => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const when = r.mode === 'off' ? 'Reminders are paused.'
    : r.mode === 'test' ? `Next one around ${clock(r.next)}. Testing ends at ${clock(r.testUntil)}, then reminders become daily.`
    : `Next one ${new Date(r.next).toDateString() === new Date().toDateString() ? 'today' : 'tomorrow'} at ${clock(r.next)}.`;
  const choice = (mode, label) => `<button class="chip" data-action="reminder-mode" data-mode="${mode}" aria-pressed="${r.mode === mode}">${label}</button>`;
  return card(`
    <div class="chips" role="group" aria-label="How often">${choice('test', 'Every 5 min')}${choice('daily', 'Daily')}${choice('off', 'Off')}</div>
    <div class="field"><label for="reminder-time">Daily reminder time</label><input id="reminder-time" type="time" value="${esc(r.time)}" required></div>
    <p class="muted">${esc(when)}${r.lastSent ? ` Last sent at ${esc(clock(r.lastSent))}.` : ''}</p>
    ${r.error ? `<p class="reminder-error" role="status">${esc(r.error)}</p>` : ''}
    <div class="row-actions"><button class="btn btn-secondary" data-action="push-test">Send one now</button><button class="btn btn-quiet" data-action="push-off">Turn off on this device</button></div>`);
}

function showReminders(reminders) {
  state = { ...state, reminders };
  if (parseRoute().name === 'settings') renderSettings();
}
const registerDevice = async () => showReminders(await api('/api/push/subscribe', device.toJSON()));

// Find this device's subscription, and tell the server again in case it lost it.
async function loadDevice() {
  if (!canPush) return;
  worker = await navigator.serviceWorker.register('/sw.js');
  device = Notification.permission === 'granted' ? await worker.pushManager.getSubscription() : null;
  if (device) await registerDevice();
}
if (canPush) navigator.serviceWorker.addEventListener('message', event => {
  if (event.data?.type === 'review' && (!session || session.done)) location.hash = 'review';
});

// A tapped reminder lands here and goes straight into a round.
async function openReview() {
  if (session && !session.done) { history.replaceState(null, '', '#session'); return render(); }
  applyState(await api('/api/state'));
  if (parseRoute().name !== 'review') return;
  if (!state.buffer.ready) { location.replace('#play'); return; }
  history.replaceState(null, '', '#session');
  await startSession(state.sessionIds, '#play');
}

// ---------- Session ----------
// Each photo gets one round from the server: a multiple-choice question about its most memorable
// known detail (tap, never type), or an open "take a moment" prompt when nothing can be asked.
let picked = null;       // the option tapped this round ('' = "Not sure")
async function loadPhoto(id) {
  // Only a round we actually open consumes a pick. Leaving early keeps the rest.
  current = await api(`/api/photos/${encodeURIComponent(id)}/play`, {});
  questionIndex = Math.max(0, current.questions.findIndex(q => q.key === current.ask));
  revealed = false;
  picked = null;
  guess = '';
}

// A fact's value; the landmark also gets its Wikipedia summary and a link to the article.
function fact(f) {
  const link = /^https:\/\/en\.wikipedia\.org\/wiki\//.test(f.link || '') ? f.link : '';
  const name = link ? `<a href="${esc(link)}" target="_blank" rel="noopener noreferrer">${esc(f.value)}</a>` : esc(f.value);
  return f.detail ? `${name}<p class="fact-about">${esc(f.detail)} <span class="fact-source">Wikipedia</span></p>` : name;
}

// Places from the library's Google Photos Places page: they make "Where was this?" offer nearby
// places as the wrong answers.
function placesRow() {
  const p = state?.places;
  if (!p) return '';
  const what = p.syncing ? 'Reading your places from Google Photos…'
    : p.total ? `${p.total} places, ${p.located} on the map${p.synced ? ` · updated ${ago(p.synced)}` : ''}. Wrong answers to “Where was this?” are your own places near the right one.`
    : 'Reads your library’s places so “Where was this?” offers nearby places as wrong answers. Runs by itself weekly.';
  return `<div class="setting-row"><div><strong>Your places</strong><span>${esc(what)}</span>${p.error && !p.syncing ? `<span class="error-text">${esc(p.error)}</span>` : ''}</div><button class="btn btn-secondary btn-small" data-action="sync-places" ${p.syncing || activeJob() ? 'disabled' : ''}>${p.total ? 'Update' : 'Read'}</button></div>`;
}

function renderGame() {
  if (!session || !current) return;
  const total = session.ids.length, round = current.round || {}, choice = Array.isArray(round.options);
  const right = choice && picked === round.correct;
  const facts = (current.facts || []).length
    ? `<dl class="facts" aria-label="Everything about this photo">${current.facts.map(f => `<div><dt>${esc(f.label)}</dt><dd>${fact(f)}</dd></div>`).join('')}</dl>`
    : '<p class="muted">No details came with this photo yet. You can add some from Memories.</p>';
  const options = choice
    ? `<div class="options" role="group" aria-label="${esc(round.prompt)}">${round.options.map(o => {
        const state = !revealed ? '' : o === round.correct ? 'is-correct' : o === picked ? 'is-wrong' : 'is-dim';
        return `<button class="option ${state}" data-action="choose" data-value="${esc(o)}" ${revealed ? 'disabled' : ''}>${esc(o)}</button>`;
      }).join('')}</div>
      ${revealed ? '' : '<button class="btn btn-quiet btn-block not-sure" data-action="choose" data-value="">Not sure</button>'}`
    : '';
  const verdict = !revealed ? '' : choice
    ? `<p class="verdict ${right ? 'verdict-right' : ''}" role="status">${right ? `Yes, ${esc(round.correct)}!` : `It was ${esc(round.correct)}.`}</p>`
    : '<p class="verdict" role="status">Here’s what this photo holds.</p>';
  const actions = !revealed
    ? (choice
        ? '<div class="reveal-row"><button class="btn btn-quiet" data-action="skip">Skip</button></div>'
        : '<div class="reveal-row"><button class="btn btn-quiet" data-action="skip">Skip</button><button class="btn btn-primary btn-large" data-action="reveal">Reveal</button></div>')
    : choice
      ? '<button class="btn btn-primary btn-large btn-block" data-action="next">Next</button>'
      : `<p class="action-label" id="rate-label">How much came back?</p>
         <div class="ratings" role="group" aria-labelledby="rate-label">
          <button class="btn rate rate-again" data-action="rate" data-rating="again"><b>Not much</b><span>Soon again</span></button>
          <button class="btn rate rate-hard" data-action="rate" data-rating="hard"><b>Some</b><span>Tomorrow</span></button>
          <button class="btn rate rate-easy" data-action="rate" data-rating="easy"><b>Lots</b><span>In a while</span></button>
         </div>`;
  app.innerHTML = `<section class="session" aria-label="Memory ${session.index + 1} of ${total}">
    <div class="session-bar">
      <button class="icon-btn" data-action="end" aria-label="End session">${icon.close}</button>
      <div class="progress" role="progressbar" aria-label="Session progress" aria-valuemin="0" aria-valuemax="${total}" aria-valuenow="${session.index + 1}">${session.ids.map((_, i) => `<i class="${i < session.index ? 'done' : i === session.index ? 'now' : ''}"></i>`).join('')}</div>
      <span class="session-count">${session.index + 1} of ${total}</span>
    </div>
    <div class="session-body">
      <figure class="session-photo"><img src="/api/photos/${esc(current.id)}/image" alt="Your memory photo. Look closely and recall its details."></figure>
      <div class="session-panel">
        <h2 class="prompt">${esc(round.prompt || 'Take a moment with this photo.')}</h2>
        ${!choice && round.hint && !revealed ? `<p class="muted hint">${esc(round.hint)}</p>` : ''}
        ${options}
        ${revealed ? `<div class="answer">${verdict}${facts}</div>` : ''}
      </div>
    </div>
    <div class="action-bar">${actions}</div>
  </section>`;
}

function renderSummary() {
  const results = session.results, total = session.ids.length;
  const n = rating => results.filter(r => r === rating).length;
  const single = total === 1;
  const more = session.returnTo === '#play' && session.more;
  app.innerHTML = `<section class="session summary">
    <div class="welcome">
      <div class="welcome-art" aria-hidden="true">${icon.spark}</div>
      <p class="eyebrow">A little time, well remembered</p>
      <h1>${single ? 'Memory revisited.' : 'Session complete.'}</h1>
      <p class="lead">${single ? 'Your saved details will be here next time.' : `You spent time with ${plural(total, 'memory', 'memories')}. Your saved details will be here next time.`}</p>
      ${results.some(r => r !== 'skipped') ? `<div class="stats" aria-label="How this session went">
        <div class="stat"><strong>${n('easy')}</strong><span>got it</span></div>
        <div class="stat"><strong>${n('hard')}</strong><span>partly</span></div>
        <div class="stat"><strong>${n('again')}</strong><span>forgot</span></div>
      </div>` : ''}
      <div class="stack-actions">
        ${more ? `<button class="btn btn-primary btn-large btn-block" data-action="start">Play ${more} more</button>` : ''}
        <button class="btn ${more ? 'btn-secondary' : 'btn-primary btn-large'} btn-block" data-action="end">${session.returnTo.startsWith('#memory/') ? 'Back to this memory' : 'Done'}</button>
        <a class="btn btn-quiet btn-block" href="#memories">Browse your memories</a>
      </div>
    </div>
  </section>`;
}

async function startSession(ids, returnTo) {
  if (!ids.length) throw new Error('Add a photo first, then come back to play.');
  const version = routeVersion;
  await loadPhoto(ids[0]);
  if (version !== routeVersion) return;
  session = { ids, index: 0, results: [], returnTo, done: false, more: 0 };
  if (parseRoute().name === 'session') await render(); else location.hash = 'session';
}

async function advance(rating) {
  const playing = session;
  if (rating) await api(`/api/photos/${encodeURIComponent(current.id)}/review`, { rating });
  if (session !== playing) return;
  session.results.push(rating || 'skipped');
  session.index++;
  if (session.index >= session.ids.length) {
    session.done = true;
    current = null;
    renderSummary();
    window.scrollTo(0, 0);
    api('/api/state').then(next => {
      if (session === playing) applyState(next, { rerender: true });
    }).catch(() => {});
    return;
  }
  await loadPhoto(session.ids[session.index]);
  renderGame();
  window.scrollTo(0, 0);
}

function endSession() {
  const target = session?.returnTo || '#play';
  session = null; current = null;
  location.replace(target);
}

// ---------- Rendering & state ----------
function renderRoute(route = parseRoute()) {
  if (route.name === 'settings') renderSettings();
  else if (route.name === 'memories') renderMemories();
  else renderPlay();
}

function applyState(next, { rerender = false } = {}) {
  const previous = state;
  if (previous) {
    for (const job of next.jobs ?? []) {
      const before = previous.jobs?.find(j => j.id === job.id);
      if (!isActive(before)) continue;
      if (job.state === 'done') toast(job.kind === 'refresh' ? 'Details updated from Google Photos.' : 'A new memory just arrived.');
      else if (job.state === 'failed') toast('That photo didn’t make it. You can try again.');
    }
  }
  const snapshot = s => JSON.stringify([s?.photos, s?.buffer, s?.jobs, s?.browser, s?.reviews, s?.places, s?.reminders]);
  const changed = snapshot(previous) !== snapshot(next);
  state = next;
  const route = parseRoute();
  updateChrome(route);
  if (rerender && route.name === 'session' && session?.done) {
    const more = next.buffer.ready ? next.sessionIds.length : 0;
    if (more !== session.more) { session.more = more; renderSummary(); }
  }
  if (rerender && changed && ['play', 'memories', 'settings'].includes(route.name) && !document.querySelector('#sheet')?.open && document.activeElement?.id !== 'reminder-time') renderRoute(route);
}

async function render() {
  const version = ++routeVersion, route = parseRoute();
  updateChrome(route);
  if (route.name === 'review') {
    try { await openReview(); } catch (error) { toast(error.message); location.replace('#play'); }
    return;
  }
  if (route.name === 'session') {
    if (!session) { location.replace('#play'); return; }
    if (session.done) renderSummary(); else renderGame();
    window.scrollTo(0, 0);
    return;
  }
  session = null; current = null;
  try {
    applyState(await api('/api/state'));
    if (version !== routeVersion) return;
    if (route.name === 'memory') await renderMemory(route.id, version); else renderRoute(route);
  } catch (error) {
    if (version !== routeVersion) return;
    app.innerHTML = `<section class="screen"><div class="empty"><h2>${error.status === 404 ? 'That memory isn’t here anymore' : 'Couldn’t open your memories'}</h2><p class="muted">${esc(error.message)}</p>${error.status === 404 ? '<a class="btn btn-primary" href="#memories">Back to memories</a>' : '<button class="btn btn-primary" data-action="retry">Try again</button>'}</div></section>`;
  }
  if (version === routeVersion) window.scrollTo(0, 0);
}

let pollTimer, polling = false;
function schedulePoll(delay) {
  clearTimeout(pollTimer);
  pollTimer = setTimeout(poll, delay ?? (activeJob() ? 1500 : 6000));
}
async function poll() {
  if (state && !document.hidden && !polling) {
    polling = true;
    const before = state, finished = session?.done;
    try {
      const next = await api('/api/state');
      if (state === before && session?.done === finished) applyState(next, { rerender: true });
    } catch {} finally { polling = false; }
  }
  schedulePoll();
}

// ---------- Actions ----------
const actions = {
  retry: () => render(),
  end: () => endSession(),
  async start(button) {
    const version = routeVersion;
    const next = await api('/api/state');
    if (version !== routeVersion) return;
    applyState(next);
    if (button.dataset.practice === 'true') {
      return startSession(next.practiceIds ?? next.sessionIds, location.hash === '#memories' ? '#memories' : '#play');
    }
    if (!next.buffer.ready) {
      toast('No new photos ready yet. You can practice saved memories.');
      if (session?.done) endSession(); else renderPlay();
      return;
    }
    await startSession(next.sessionIds, '#play');
  },
  single: button => startSession([button.dataset.id], `#memory/${button.dataset.id}`),
  choose(button) {
    if (revealed) return;
    picked = button.dataset.value; revealed = true; renderGame();
    app.querySelector('.answer')?.scrollIntoView({ block: 'nearest', behavior: 'auto' });
  },
  // Right means it comes back later; wrong or "Not sure" means it comes back soon.
  next: () => advance(picked === current?.round?.correct ? 'easy' : 'again'),
  reveal() { revealed = true; renderGame(); app.querySelector('.answer')?.scrollIntoView({ block: 'nearest', behavior: 'auto' }); },
  rate: button => advance(button.dataset.rating),
  skip: () => advance(),
  async request(button) {
    await api('/api/jobs', { kind: button.dataset.kind });
    applyState(await api('/api/state'));
    renderRoute();
    schedulePoll(1200);
  },
  async 'push-on'() {
    // iOS only shows its prompt when asked directly from the tap, so ask before anything else.
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') { renderSettings(); throw new Error('Notifications were not allowed.'); }
    worker ||= await navigator.serviceWorker.register('/sw.js');
    await navigator.serviceWorker.ready;
    const key = Uint8Array.from(atob(state.reminders.publicKey.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
    device = await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    await registerDevice();
    await actions['push-test']();
  },
  async 'push-test'() {
    showReminders(await api('/api/push/test', { endpoint: device.endpoint }));
    toast('Sent. It should appear in a few seconds.');
  },
  async 'push-off'() {
    const { endpoint } = device;
    const reminders = await api('/api/push/unsubscribe', { endpoint });
    await device.unsubscribe();
    device = null;
    showReminders(reminders);
  },
  async 'reminder-mode'(button) {
    showReminders(await api('/api/reminders', { mode: button.dataset.mode }));
  },
  async 'sync-places'() {
    const places = await api('/api/places/sync', {});
    state = { ...state, places };
    if (parseRoute().name === 'settings') renderSettings();
    toast('Reading your places from Google Photos…');
    schedulePoll(3000);
  },
  'dismiss-job'(button) {
    dismissedJob = button.dataset.id;
    try { sessionStorage.setItem('lm.dismissedJob', dismissedJob); } catch {}
    renderRoute();
  },
  async browser(button) {
    const op = button.dataset.op;
    if (!['start', 'stop', 'restart', 'show', 'hide'].includes(op)) return;
    const status = await api(`/api/browser/${op}`, {});
    if (status && typeof status === 'object' && 'running' in status) state = { ...state, browser: status };
    updateChrome();
    if (parseRoute().name === 'settings') renderSettings();
    toast({ stop: 'Photo browser turned off.', restart: 'Photo browser restarted.', show: 'The photo browser is now on your computer’s screen.', hide: 'Photo browser hidden again.', start: 'Photo browser is on.' }[op]);
    schedulePoll(1500);
  },
  async refresh(button) {
    await api('/api/jobs', { kind: 'refresh', id: button.dataset.id });
    toast('Re-reading this photo’s details from Google Photos…');
    schedulePoll(1500);
  },
  async delete(button) {
    const ok = await confirmSheet({ title: 'Remove this memory?', body: 'The photo and the details you saved will be removed from Life Memory. The original stays in Google Photos.', confirmLabel: 'Remove memory' });
    if (!ok) return;
    await api(`/api/photos/${encodeURIComponent(button.dataset.id)}`, undefined, 'DELETE');
    toast('Memory removed.');
    location.replace('#memories');
  }
};

app.addEventListener('click', async event => {
  const button = event.target.closest('[data-action]');
  if (!button || button.disabled) return;
  const action = actions[button.dataset.action];
  if (!action) return;
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  try { await action(button); } catch (error) { toast(error.message); } finally {
    if (button.isConnected) { button.disabled = false; button.removeAttribute('aria-busy'); }
  }
});

app.addEventListener('change', async event => {
  if (event.target.id !== 'reminder-time' || !event.target.value) return;
  // Not re-rendered here: the iOS time wheel is still open and fires for every turn.
  try { state = { ...state, reminders: await api('/api/reminders', { time: event.target.value }) }; } catch (error) { toast(error.message); }
});
app.addEventListener('focusout', event => { if (event.target.id === 'reminder-time') setTimeout(() => { if (parseRoute().name === 'settings') renderSettings(); }, 250); });

window.addEventListener('hashchange', () => { render().then(() => app.focus({ preventScroll: true })); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) schedulePoll(200); });

await render();
schedulePoll();
loadDevice().catch(() => {});
