# Life Memory setup and handoff

Life Memory turns photos from your Google Photos library into a private recall game. This handoff is for Manoj or a developer taking over installation and maintenance.

Since version 2.0 the server drives its own dedicated Chrome profile over the Chrome DevTools Protocol (CDP). The server fetches new photos automatically and also supports manual requests. The phone polls the game for progress.

## Current deployment

- Game: https://manoj-maclinux.phoenix-lionfish.ts.net:3210 (phone or desktop on the Tailnet)
- Server checkout: `/home/manoj/workspace/life-memory-game`
- Local listener: `http://127.0.0.1:3210`
- Service: `life-memory.service`, managed by the `manoj` systemd user instance
- Installed unit: `/home/manoj/.config/systemd/user/life-memory.service` (tracked copy: `deploy/life-memory.service`)
- Owner configuration: `/home/manoj/.config/life-memory/environment` (`TAILNET_OWNER=…`)
- Database: `data/memory.sqlite` inside the checkout
- Dedicated browser: Google Chrome, profile `~/.local/share/life-memory/chrome-profile`, DevTools on `127.0.0.1:9223`, window class `LifeMemoryChrome`, kept on `LIFEMEMORY`, an invisible Hyprland headless output (virtual monitor)
- Hyprland config: `~/.config/hypr/monitors.lua` fixes `LIFEMEMORY` at `20000x0` (1280x900) and pins the laptop screen `eDP-1` at `0x0`. `~/.config/hypr/hyprland.lua` has `o.window("LifeMemoryChrome", { focus_on_activate = false })` so the window never takes focus.

Tailscale Serve forwards HTTPS port 3210 to the loopback listener. Devices using the game must be on the Tailnet and signed in as the configured owner. The loopback interface is trusted for administration, so `curl http://127.0.0.1:3210/...` works on the server without Tailscale headers. This is a single-user deployment.

The first real import from the owner's library was verified on 2026-12-03 (Chrome 158, English Google Photos).

## Use it from your phone

1. Install Tailscale on the phone and sign in with the owner account.
2. Open https://manoj-maclinux.phoenix-lionfish.ts.net:3210 in Safari (include `:3210`).
3. Optionally use Share → **Add to Home Screen** so it opens like an app.

Playing, browsing, and adding details work from anywhere on the Tailnet. Getting a new photo needs the computer on, logged in to its desktop, and the dedicated profile signed in to Google.

## One-time browser sign-in

The dedicated profile starts signed out. Sign in once and the session is kept in the profile:

1. Sit at the computer. In the game, open **Settings → Show on computer**, or run `curl -s -H 'Content-Type: application/json' -H 'X-Memory-Client: 1' -d '{}' http://127.0.0.1:3210/api/browser/show`. The **Life Memory** Chrome window moves onto your current screen.
2. Sign in to Google there and open Google Photos. Use English Google Photos labels for the current extractor.
3. Tap **Hide** (or `POST /api/browser/hide`) to send the window back to the virtual monitor. The next photo request also does this.
4. Settings now shows the browser as signed in. Request a photo from the game to confirm.

Nobody else should type the password: the sign-in is yours to do in that window.

## How it works

1. On startup, the server starts a single background worker to fill ten unseen slots in SQLite. Manual jobs and the worker take turns using the same browser. The worker checks again every 20 seconds and starts a replacement as soon as a queued photo is played. Failures use a retry delay that grows from one to 30 minutes.
2. `server.js` runs it immediately through `lib/browser.js`:
   - It makes sure the `LIFEMEMORY` headless output exists (`hyprctl output create headless LIFEMEMORY`; it disappears on reboot). Its position comes from `monitors.lua`.
   - If Chrome is not reachable on the DevTools port, it launches it with `hyprctl eval 'hl.exec_cmd(…, { workspace = "<the virtual monitor's active workspace> silent" })'`. The command runs through `uwsm-app`, so Chrome lives in its own systemd scope outside the service and survives service restarts. The service finds the Hyprland session by scanning `/run/user/$UID/hypr/*/.socket.sock`.
   - It keeps the window on the workspace the virtual monitor is showing, and every Hyprland change is wrapped so focus is returned to the monitor that had it before.
   - It reuses a Google Photos tab or opens one (`PUT /json/new`). Google's sign-in or "about" page means the profile is signed out, and the request fails with a "Sign in" message.
   - It evaluates `lib/capture.js` in the tab (`Runtime.evaluate`). In `random` mode the server first reloads the library (`Page.navigate`). Capture then searches the timeline for a random month and clicks a new photo thumbnail (see [How random picks are chosen](#how-random-picks-are-chosen)). It then reads the visible details, downloads the image with the tab's own session, resizes it to a JPEG of at most 1600 px, and returns `{source, metadata, image}`.
3. The server validates and stores the photo in SQLite. Random captures reject saved media IDs and identical image bytes. An explicit reimport or refresh updates the stored photo and keeps the notes and review history.

Files:

- `server.js`: HTTP endpoints, owner checks, request runner, SQLite storage, static files.
- `lib/browser.js`: launching, stopping, and inspecting the dedicated Chrome; the minimal CDP client (Node's built-in `WebSocket`).
- `lib/capture.js`: Google Photos DOM selectors, metadata extraction, in-tab download and resize. It is serialized into the page, so it must stay self-contained.
- `lib/buffer.js` and `lib/session.js` manage the refill worker, photo preferences and session selection.
- `lib/questions.js`: detail fields, choosing each photo's round (`buildRound`: priority occasion → place → people → food → year, rotating by review count; wrong options drawn from other photos with look-alikes removed, or nearby years), the reveal's `facts`, and review intervals.
- `public/`: the phone-first web app.
- `test/`: API tests (with a fake browser), capture fixtures, question/review checks.

API used by the app (all JSON; non-GET requests need `X-Memory-Client: 1`):

| Endpoint | Purpose |
|---|---|
| `GET /api/state` | Photos, upcoming `sessionIds`, saved `practiceIds`, `buffer` status, recent requests, review count and browser status |
| `POST /api/photos/:id/play` | Open a round with `{}`. Records the showing and frees one queued slot. Reading a memory with GET has no such effect |
| `POST /api/jobs` | Request a photo: `{kind: 'random'}`, `{kind: 'current'}` (the photo open in the browser), or `{kind: 'refresh', id}` (re-read a stored memory's details, keeping notes) |
| `GET /api/browser` | Browser status |
| `POST /api/browser/start` · `/stop` · `/restart` | Control the dedicated Chrome |
| `GET/POST/DELETE /api/photos/:id…` | The photo's `round` (one multiple-choice question), `facts` for the reveal, image, notes, reviews, removal |

`signedIn` is `true` when a Google Photos tab is open, `false` when the profile sits on Google's sign-in or about page, and `null` when unknown (for example, browser stopped). Right after a start it can briefly read `true` before Google redirects a signed-out profile.

## Security and privacy

- The DevTools port listens on `127.0.0.1` only. Any program running as the `manoj` user can control this Chrome profile through it, including its Google session. This was accepted for a single-user machine. Your main Chrome profile is untouched: Chrome refuses remote debugging for the default profile.
- Google credentials and cookies stay in the dedicated profile. The server receives only the resized image and the visible details, including raw Info text, which may contain interface labels.
- The server does not ask the browser to run anything except the fixed capture function, and never fetches a client-supplied URL.
- No AI service is involved. Unknown facts become prompts for you to fill in.

## How random picks are chosen

The Google Photos timeline is virtualized. A busy year can fill most of its scroll height. To give each month a chance, the picker reads dates from the thumbnail labels on the first and last screens, then targets a random month within that span. It prefers years outside the queue and recent memories. Up to eight jumps narrow the search using the dates actually shown at each position. When a month is empty, the picker tries a nearby sampled month. Missing dates or exhausted candidates allow random jumps anywhere. A short grid uses the months visible in that grid.

Random picks skip videos and known media IDs. The server rejects identical image bytes even under a different ID. For an automatic pick from a recent day, a likely screenshot, or a photo without a place, people, album or description, the worker tries one alternative and keeps the stronger candidate. No pixels are sent to a classification service.

`photos.buffered` marks a reserved photo until a round opens it. `photos.lastShown` captures skips as well as ratings. Existing databases start with their last review times. The longest-waiting pick starts a session, then the game spreads the remaining picks across years and months. The next session can start immediately from the other five. A partial queue plays a shorter session. Saved practice uses due memories first and avoids recent showings. The worker pauses on **Turn off** or **Show on computer**, resumes on **Turn on**, **Restart browser** or **Hide**, and runs independently of reminder settings.

## Why a virtual monitor

Chrome stops drawing a page whose window is not on screen. On a hidden Hyprland workspace the page reports `document.visibilityState === 'hidden'`. Google Photos' clicks then never navigate, and the full-size image never loads, even when the URL is opened directly. Flags such as `--disable-backgrounding-occluded-windows` do not help, because the compositor sends no frames. The window must be on a workspace that some monitor is actively showing.

A Hyprland headless output is such a monitor, and nobody sees it. Placement matters:

- **Position.** With `position = "auto"` the laptop screen gets placed right next to the new output, and the cursor and focus can wander onto it. Hence the fixed `20000x0` position and the pinned `eDP-1` in `monitors.lua`. If you add external monitors, give them explicit positions too, away from `20000x0`.
- **Active workspace.** Only the output's active workspace is drawn. The server places the window there rather than on a named workspace.
- **Alternatives rejected.** Plain headless Chrome (`--headless`) would avoid all of this, but Google treats headless browsers as automation. Disguising it was not acceptable. Popping the window onto the real screen during each capture would be visible, and would fail while the screen is locked.

Not yet verified: capture while the screen is locked or the laptop display is off. The virtual monitor should keep drawing, but check before relying on it.

## Live Google Photos notes

Findings from live runs (Chrome 158, English UI, December 2026). Update this section when Google changes its viewer.

- **Image host.** The full-size photo is served from `photos.fife.usercontent.google.com/pw/…` (older: `*.googleusercontent.com`). Both are accepted.
- **Session-bound image URLs.** They return 403 without the Google session cookies, so the image is downloaded inside the Photos tab (`fetch` with `credentials: 'include'`).
- **Hidden preloaded photos.** The viewer keeps neighbouring photos as same-sized `<img>` elements in `aria-hidden` or `visibility: hidden` slides. Capture ignores anything inside `[aria-hidden="true"]`.
- **Date.** The Info panel shows only "15 Oct" (no year) for current-year photos. The shown `<img>` has an `aria-label` like "Photo – Landscape – 15 Oct 2026, 15:10:23", which is used first.
- **Info panel.** It has no landmark role. Its fields have labels such as `Date taken: …`, `Filename: …`, a `textarea[aria-label="Description"]`, and an `[aria-label="Edit location"]` element whose text is the place ("Add a location" when empty).
- **Back to the library.** The back arrow is `a[aria-label="Back to photos and videos"]`, not a "Back" button.
- **Grid timing.** Library thumbnails (`a[href*="/photo/"]`) render a moment after leaving the viewer; capture waits up to about 6 seconds.
- **Errors.** `captureGooglePhoto` returns `{error}` instead of throwing, so the game shows the real reason.
- **Videos.** Library thumbnails are labelled "Photo – …" or "Video – …". Random selection skips videos, which only give a poster frame.
- **Info panel timing.** On a freshly opened photo the panel takes a second or more to render; capture waits for its labelled fields (up to about 4 seconds) before reading.
- **Cold start.** Right after launch the tab may still be redirecting; capture waits for `document.readyState === 'complete'` on `photos.google.com` and gives the grid 2.5 seconds.
- **Focus.** Hyprland's `focus_on_activate` is on. Google Photos navigation makes Chrome request activation, which pulled focus onto the invisible monitor. The window rule above prevents this, and the server also returns focus after every capture.
- **Motion photos.** Some viewers have no dated `aria-label` and ignore the first Info click. Capture retries Info once, and in random mode falls back to the clicked thumbnail's label for the date.
- **Location text.** The place field can include "Estimated location" and "Learn more"; only the first line is kept.
- **Image load time.** On a freshly loaded page the full-size image can take several seconds; capture waits up to about 10 seconds.
- **People and albums.** The panel text has a `People` section (names Google already knows, plus lines like "3 faces available to add", which are skipped) and an `Albums` section (album names and "N items · …" lines with date ranges). The photo's own date is read from the `Details` section on, because album date ranges come first. Labelled fields `Time taken: …`, `Camera name: …` and `Filename: …` are read by their `aria-label`.
- **Panel already open.** Google remembers the Info panel's state. A visible `Close info` button means it is open; clicking `Open info` then would close it, so capture checks first.
- **GPS position.** The Info panel's map is a link titled "Show location of photo on Google Maps" to `https://www.google.com/maps?q=loc:41.8992,12.4768`. Google keeps hidden zero-size copies of it for other photos, so only the visible one is read. Photos without a position have no map. The coordinates feed the Wikipedia landmark lookup (`lib/landmark.js`), which also runs when a memory is refreshed.
- **Places page.** `photos.google.com/places` lists every place in the library as links to `./search/…`, labelled with the place name (about 240 on this library). The list is virtualised: only on-screen cards exist, so `collectGooglePlaces` scrolls its scroller in steps and collects names as it goes (about 10 seconds). It runs in a new tab that is closed afterwards, so the photo tab is untouched. The page gives names only; positions come from Wikipedia (`lib/places.js`), about 60% of names resolve, and photos' own GPS positions fill in and correct the rest.
- **Probing a change.** With the browser running you can inspect the live page through `http://127.0.0.1:9223` (for example `curl -s http://127.0.0.1:9223/json/list`, or a CDP client calling `Runtime.evaluate`). Then update `lib/capture.js` and its fixture in `test/capture.test.js`.

## Run from a checkout

Requirements: Node.js 22.13 or later (with `node:sqlite` and global `WebSocket`), Google Chrome, and Hyprland for the browser window. There are no npm dependencies.

```sh
npm test
npm start          # http://127.0.0.1:3210
```

Do not start a second server on port 3210 while the service runs. For a scratch instance with throwaway data, use `DATA_DIR=/some/tmp/dir PORT=3299 node server.js`. A scratch server also begins refilling on startup. Set `BROWSER_DEBUG_PORT` and `BROWSER_PROFILE` to separate values before starting it to keep it away from the live Chrome profile. Automated tests inject a fake browser.

Environment variables: `PORT` (3210), `PUBLIC_URL`, `TAILNET_OWNER`, `DATA_DIR` (`data/`), `BROWSER_DEBUG_PORT` (9223), `BROWSER_PROFILE` (`~/.local/share/life-memory/chrome-profile`), `BROWSER_OUTPUT` (`LIFEMEMORY`), `CHROME_BIN` (`google-chrome-stable`).

## Recreate the Linux service and Tailnet endpoint

On a replacement machine, edit `deploy/life-memory.service`: `WorkingDirectory`, the absolute `ExecStart` Node and script paths, `EnvironmentFile`, and `PUBLIC_URL`. Check the Node path with `command -v node`. Then create the owner configuration:

```sh
mkdir -p ~/.config/life-memory ~/.config/systemd/user
chmod 700 ~/.config/life-memory
printf '%s\n' 'TAILNET_OWNER=your-tailscale-login@example.com' > ~/.config/life-memory/environment
chmod 600 ~/.config/life-memory/environment
cp deploy/life-memory.service ~/.config/systemd/user/life-memory.service
systemctl --user daemon-reload
systemctl --user enable --now life-memory
curl --retry 3 --retry-connrefused --retry-delay 1 -fsS http://127.0.0.1:3210/health
tailscale serve status
tailscale serve --bg --https=3210 http://127.0.0.1:3210
```

Check that Tailnet port 3210 is unused, and keep other Serve routes intact. Use Serve, not Funnel. For startup without an interactive login, check `loginctl show-user "$USER" -p Linger`; it is enabled on the current machine. The game itself starts without a desktop, but the browser needs a logged-in Hyprland session. Then do the one-time browser sign-in.

Add the virtual monitor to `~/.config/hypr/monitors.lua`, adjusting `eDP-1` to the machine's real outputs, then run `hyprctl reload` and `hyprctl configerrors`:

```lua
hl.monitor({ output = "eDP-1", mode = "preferred", position = "0x0", scale = omarchy_monitor_scale })
hl.monitor({ output = "LIFEMEMORY", mode = "1280x900@30", position = "20000x0", scale = 1 })
```

And add this to `~/.config/hypr/hyprland.lua`, so the hidden window can never take focus:

```lua
o.window("LifeMemoryChrome", { focus_on_activate = false })
```

The unit uses `KillMode=process`, so restarting the service leaves the browser running.

## Updates and operations

```sh
systemctl --user status life-memory --no-pager
journalctl --user -u life-memory -n 50 --no-pager
tailscale serve status
curl -s http://127.0.0.1:3210/api/browser            # browser status
curl -s http://127.0.0.1:9223/json/list               # tabs in the dedicated Chrome
```

After updating source, run `npm test`, then `systemctl --user restart life-memory`. Run `systemctl --user daemon-reload` first if the installed unit changed. Refresh the app on the phone after frontend changes. Browser-side changes (`lib/capture.js`) take effect on the next request; there is nothing to reload in Chrome.

To reset a stuck browser: **Settings → Restart browser**, or `POST /api/browser/restart`. Stopping closes the window through CDP (`Browser.close`); the next photo request starts it again.

To stop hosting only this app:

```sh
curl -s -H 'Content-Type: application/json' -H 'X-Memory-Client: 1' -d '{}' http://127.0.0.1:3210/api/browser/stop
systemctl --user disable --now life-memory
tailscale serve --https=3210 off
```

This leaves source files, stored memories, and the browser profile intact. Delete `~/.local/share/life-memory/chrome-profile` to remove the Google session.

## Backups and restoration

Back up the entire `data/` directory while the service is stopped, so the SQLite database and WAL files stay consistent. Keep backups outside the checkout, for example under a private `~/life-memory-backups/`. Also keep the installed unit and owner configuration. Git backs up source only: `data/` and `.env` are ignored. The browser profile does not need a backup: signing in again recreates it.

To restore, stop the service, set the current `data/` aside, put the backup in its place owned by the service user, start the service, and check the collection and review history.

Deleting a memory removes its game record and review history, not its Google Photos original. Deletion is not secure erasure of SQLite pages or older backups.

## Migrating from the 1.x extension

Version 2.0 removes the extension and drops the `devices` and `pairing` tables on startup. Remove the old **Life Memory · Google Photos relay** extension from your main Chrome (`chrome://extensions` → Remove) and delete `~/.local/share/life-memory-relay`. The earlier Hyprland autostart for the main Chrome was also removed; the server now starts its own browser when it needs it.

## Troubleshooting

- **The game URL cannot be reached:** check Tailscale on both devices, service health, and the Serve mapping. Check loopback `/health` first. If the Tailnet hostname fails but the node is reachable, fix MagicDNS on the client.
- **403 or "private to its Tailnet owner":** the client must be signed in to Tailscale as `TAILNET_OWNER`, and must reach the app through Tailscale Serve.
- **"Unexpected host" or "Origin not allowed":** check the full `PUBLIC_URL` and port. Restart after changing service environment values.
- **"Sign in to Google Photos…":** do the one-time browser sign-in (**Settings → Show on computer**).
- **"No desktop session is running":** log in to the computer's desktop; the browser cannot open without Hyprland.
- **"The Life Memory browser did not start":** check `command -v google-chrome-stable`, and that the profile is not already open in another Chrome process (`pgrep -af life-memory/chrome-profile`).
- **No photo thumbnails found:** the library tab is on a page without photos. Browse to the library or an album in the Life Memory window, or restart the browser.
- **Capture or metadata extraction fails:** Google may have changed its page. See [Live Google Photos notes](#live-google-photos-notes) and update `lib/capture.js`; fixture tests alone cannot prove live compatibility.
- **Dates or places are wrong or missing:** check the memory's original details and save corrections. Names and dishes need your input.

When asking for help, include the failed action, the exact error, and `curl -s http://127.0.0.1:3210/api/browser`. Avoid sharing a raw database, photo, or credential when an error message will do.
