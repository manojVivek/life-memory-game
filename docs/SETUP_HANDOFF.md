# Life Memory setup and handoff

Life Memory turns photos from your signed-in Google Photos browser into a private recall game. This handoff is for Manoj or a developer taking over installation and maintenance. The server is deployed, the relay extension is installed and paired in Chrome on this machine, and the first real photo import was verified on 2026-12-03.

## Current deployment

- Game: https://manoj-maclinux.phoenix-lionfish.ts.net:3210
- Server checkout: `/home/manoj/workspace/life-memory-game`
- Local listener: `http://127.0.0.1:3210`
- Service: `life-memory.service`, managed by the `manoj` systemd user instance
- Installed unit: `/home/manoj/.config/systemd/user/life-memory.service`
- Owner configuration: `/home/manoj/.config/life-memory/environment`
- Database: `data/memory.sqlite` inside the checkout
- Extension download: the game's **Connect** screen, or `/extension.zip`
- Installed extension (unpacked): `/home/manoj/.local/share/life-memory-relay`, loaded in Google Chrome's default profile (extension ID `egahdmbeagkdkjfilgbmdbofagieidgg`, derived from that path)
- Browser autostart: `~/.config/hypr/autostart.lua` starts Chrome on Google Photos at login, silently on workspace 9

Tailscale Serve forwards HTTPS port 3210 to the loopback listener. Devices using the game must be on the Tailnet and have the configured owner's Tailscale identity. The local loopback interface is trusted for administration. This is a single-user deployment, not a multi-user application.

The implementation includes pairing, browser requests, photo storage, metadata prompts, editable answers, and review scheduling. Automated tests and browser checks with synthetic data passed during implementation. Extraction from the owner's signed-in Google Photos gallery was verified on 2026-12-03 (see [Live Google Photos notes](#live-google-photos-notes)); Google layout and language changes may require selector adjustments again.

## Finish setup in your browser

1. Connect the desktop computer to Tailscale and open the game URL. Connect your phone to Tailscale too if you want to play there.
2. Open **Connect**, download the extension ZIP, and extract it to a permanent folder. Keep that folder after installation; the browser loads the extension from it. On this machine it is `~/.local/share/life-memory-relay`: `unzip -o artifacts/life-memory-relay.zip -d ~/.local/share/`.
3. In Chrome, Brave, or Edge, open the Extensions page (`chrome://extensions`, `brave://extensions`, or `edge://extensions`). Enable **Developer mode**, click **Load unpacked**, and select the extracted `life-memory-relay` folder containing `manifest.json`.
4. In the game, click **Create pairing code**. Open the extension from the browser toolbar, enter the full game address including `https://` and `:3210`, enter the code, and click **Pair this browser**. Allow the requested access to the game server. Codes are single-use and expire after 10 minutes; generating a new code replaces the previous one.
5. Open Google Photos in the same browser profile and sign in. Use English Google Photos labels for the current extractor. Open an individual still photo and wait for it to load.
6. If multiple Google Photos tabs are open, select the intended tab in the extension popup. Click **Import open photo**.
7. Open **Your memories** in the game. Confirm the image is correct. Use **Add details** to check or correct its date and place and add people, food, or a story.
8. Start a session, recall a detail, reveal the saved answer, and rate your recall. Save corrections explicitly before advancing.

The extension works in desktop Chromium browsers, not mobile Safari or mobile Chrome. A phone can play from the server's saved collection without the desktop browser. Importing new photos requires the paired desktop browser to be open and awake with a Google Photos tab available.

## Verify the first real import

Complete these checks before relying on unattended photo requests:

- Import an open photo and confirm the correct image appears in the collection.
- Compare its extracted date and location to Google Photos. Missing details should be blank, not invented.
- Save a personal detail, reload the game, and confirm it remains available in the questions.
- Import the same photo again. It should update the existing memory and preserve your saved answers.
- From a Google Photos library or album with thumbnails visible, request **Pick a photo from browser** in the game. Allow up to 30 seconds for the extension to poll, or use **Check for requests now** in its popup.
- Complete a review and confirm the game's review count increases.

Random selection covers loaded, visible photo links only. Browse to an older date or another album to change the pool. The relay may navigate the selected tab and briefly open its Info panel. It does not scan the whole library, automatically identify people, or recognize dishes. Unknown facts are personal prompts you fill in yourself.

## Keeping the browser available

Requests from the game only work while Chrome is running with the paired extension. The server cannot start the browser itself, and deliberately does not try: it runs as a background service and would open windows unexpectedly, fail while the session is logged out or locked, and tie the server to this desktop. Two things cover a closed browser instead:

- **Chrome starts at login.** `~/.config/hypr/autostart.lua` runs `google-chrome-stable https://photos.google.com/` through `uwsm-app` on workspace 9 without focusing it. The Google session is kept in the Chrome profile, so it starts signed in. The block is tracked in `deploy/hypr-autostart.lua`; append it to that file on a replacement machine. Remove it to stop the autostart; validate any edit with `hyprctl reload` and `hyprctl configerrors`.
- **The relay opens Google Photos when needed.** If a request arrives and no Google Photos tab is open, the extension opens one in the background (or a new unfocused window if Chrome has none), waits for it to load, and uses it. A **Pick a photo** request then picks from the library's first visible thumbnails. An **Import open photo** request still needs you to have a photo open, and fails with a clear message otherwise. If the tab ends up on a Google sign-in page, the request fails with “Sign in to Google Photos”.

If Chrome was quit while you are logged in, requests fail until it is reopened; the game itself keeps working for play. The computer must also be on and awake.

## Live Google Photos notes

Findings from the first live import (Chrome 158, English UI, December 2026). Update this section when Google changes its viewer.

- **Image host.** The full-size photo in the viewer is served from `photos.fife.usercontent.google.com/pw/…`, not only `*.googleusercontent.com`. Both hosts are accepted.
- **Session-bound image URLs.** Those URLs return 403 without the Google session cookies. The capture function therefore downloads the image inside the Google Photos tab (`fetch` with `credentials: 'include'`) and returns the bytes as a data URL. The extension's service worker never fetches Google URLs, never sees cookies, and no longer needs a `*.googleusercontent.com` host permission.
- **Hidden preloaded photos.** The viewer keeps the previous and next photos as same-sized `<img>` elements inside `aria-hidden` or `visibility: hidden` slides. Capture ignores images inside `[aria-hidden="true"]`.
- **Date.** The Info panel shows only “15 Oct” (no year) for photos from the current year. The shown `<img>` has an `aria-label` like “Photo – Landscape – 15 Oct 2026, 15:10:23”, which is used first; panel text is the fallback.
- **Info panel.** It has no landmark role. Its fields carry labels such as `Date taken: …`, `Filename: …`, a `textarea[aria-label="Description"]` and a `[aria-label="Edit location"]` element whose text is the place (“Add a location” when empty). Capture climbs from one of these to the panel-sized container to read the raw details.
- **Probing a change.** With the Photos tab open, inspect the page in DevTools (or with a browser automation tool) for the visible large `<img>`, its `aria-label`, and the labelled Info fields above, then update `extension/capture.js` and the fixture in `test/capture.test.js`.

## How the pieces fit together

The game queues a `current` or `random` capture request. The paired extension polls for work, opens a Google Photos tab if none is open, executes the capture function in that tab (which also downloads the displayed image using the tab's session), resizes it to a JPEG up to 1600 pixels, and uploads it with visible metadata. The server stores the result in SQLite and uses fixed question templates with the available details and your corrections. No AI service is involved.

- `server.js`: HTTP endpoints, owner checks, pairing, request queue, SQLite storage, static files.
- `extension/background.js`: browser polling, opening a Photos tab on demand, capture orchestration, resizing, upload.
- `extension/capture.js`: Google Photos DOM selectors, visible metadata extraction, and the in-tab image download.
- `extension/popup.*`: pairing, tab selection, manual capture, pause control.
- `lib/questions.js`: question templates and review intervals.
- `public/`: responsive game, collection, editor, and connection screen.
- `scripts/package-extension.py`: packages extension source into the downloadable ZIP.
- `test/`: API integration tests, capture fixtures, and question/review checks.

Google credentials and cookies stay in the browser; the image is downloaded by the Google Photos tab itself and only its bytes reach the extension and server. The server receives photo bytes and visible details, including raw Info text that may contain interface labels. It stores hashes of relay tokens; the extension stores its token locally. Disconnecting a browser in **Connect** revokes that token. Pausing the extension stops polling for requests; its manual import buttons still work.

## Run from a checkout

Requirements are Node.js 22.13 or later with `node:sqlite`, npm, and Python 3. There are no npm dependencies to install.

From the repository root:

```sh
node --version
node -e "require('node:sqlite'); console.log('SQLite available')"
python3 --version
npm run package:extension
npm test
npm start
```

Open `http://127.0.0.1:3210`. Do not start a second process on port 3210 while the deployed service is running. Packaging is required on a fresh checkout because `artifacts/` is ignored by Git. The app creates `data/` and the SQLite schema on startup; there is no separate database setup command.

## Recreate the Linux service and Tailnet endpoint

The tracked unit in `deploy/life-memory.service` is configured for the current machine. On a replacement machine, edit its `WorkingDirectory`, absolute `ExecStart` Node/script paths, `EnvironmentFile`, and `PUBLIC_URL` before copying it. Check the Node path with `command -v node`.

Create the owner configuration with your Tailscale login email, using the path referenced by the unit:

```sh
mkdir -p ~/.config/life-memory ~/.config/systemd/user
chmod 700 ~/.config/life-memory
printf '%s\n' 'TAILNET_OWNER=your-tailscale-login@example.com' > ~/.config/life-memory/environment
chmod 600 ~/.config/life-memory/environment
```

Replace the example email before starting. `TAILNET_OWNER` must be set for the private Tailnet deployment. `PUBLIC_URL` must exactly match the HTTPS address used in the browser, including its port. Keep local `PORT=3210` unless you also update the loopback host allowlist in `server.js` and the proxy target. The extension accepts HTTPS `*.ts.net` addresses and HTTP localhost addresses; arbitrary domains are not currently supported.

With the unit adapted and the ZIP built:

```sh
cp deploy/life-memory.service ~/.config/systemd/user/life-memory.service
systemctl --user daemon-reload
systemctl --user enable --now life-memory
curl --retry 3 --retry-connrefused --retry-delay 1 -fsS http://127.0.0.1:3210/health
tailscale serve status
tailscale serve --bg --https=3210 http://127.0.0.1:3210
```

Check that Tailnet port 3210 is unused before configuring it. Keep other Serve routes intact. Tailscale must already be installed, signed in, and able to serve HTTPS; follow any setup link printed by its CLI. Use Serve for this private endpoint, not Funnel.

For startup without an interactive login, check `loginctl show-user "$USER" -p Linger`. Lingering is enabled on the current machine. A replacement machine may need an administrator to enable it with `loginctl enable-linger USERNAME`.

Verify `/health` both locally and through the new Tailnet HTTPS URL; both should return `{"ok":true}`. Update the default game URL in `extension/popup.js` if distributing the extension for a new machine, rebuild the ZIP, and pair browsers with the new address.

## Updates and operations

Check service health and recent logs:

```sh
systemctl --user status life-memory --no-pager
journalctl --user -u life-memory -n 50 --no-pager
tailscale serve status
```

After updating source, run `npm test` and `npm run package:extension`, then `systemctl --user restart life-memory`. Run `systemctl --user daemon-reload` first if the installed unit changed. The browser extension does not update itself: replace its extracted files with the new ZIP contents, preserving the same folder, then click **Reload** on its Extensions page. Pair again if its stored connection was lost or revoked. Reloading from the same folder keeps the extension ID, the pairing, and the stored token. On this machine:

```sh
npm test && npm run package:extension
unzip -o -q artifacts/life-memory-relay.zip -d ~/.local/share/
diff -r extension ~/.local/share/life-memory-relay && echo "installed copy matches source"
# then click Reload on the relay's card in chrome://extensions and check its version
```

The reload click is manual on purpose. Automating it would need the Chrome DevTools Protocol, which Chrome (136+) refuses on the default profile, and reloading extensions through it additionally needs `--enable-unsafe-extension-debugging --remote-debugging-pipe`. Both would mean a separate, signed-out profile and weaker browser security. Bump `version` in `extension/manifest.json` with each change so the Extensions page shows which build is loaded. Refresh the game after frontend changes.

Stop only this application with:

```sh
systemctl --user disable --now life-memory
tailscale serve --https=3210 off
```

This leaves source files and stored memories intact.

## Backups and restoration

Back up the entire `data/` directory while the service is stopped so the SQLite database and any WAL files stay consistent. Store backups outside the checkout, for example under a private `~/life-memory-backups/` directory. Also retain the installed service and owner configuration needed to rebuild the deployment. Git is a source-code backup only; `data/`, `.env`, and `artifacts/` are ignored.

For restoration, stop the service, preserve the current data directory separately, and restore the backup as the checkout's `data/` directory with ownership belonging to the service user. Then start the service and verify the collection and review history. Restored device token hashes may allow previously paired browsers to reconnect; revoke any devices you no longer want in **Connect**.

Deleting a memory removes its game record and review history, not its Google Photos original. Deletion is not secure erasure of SQLite pages or older backups.

## Troubleshooting

- **The game URL cannot be reached:** check Tailscale on both devices, service health, and the Serve mapping. Verify loopback `/health` first. If the Tailnet hostname fails but the node is reachable, fix MagicDNS on the client; keep the configured HTTPS hostname for the app.
- **403 or “private to its Tailnet owner”:** ensure the client device belongs to the configured Tailscale login and that `TAILNET_OWNER` matches it. Reach the app through Tailscale Serve; the owner check depends on its identity headers.
- **“Unexpected host” or “Origin not allowed”:** check the full `PUBLIC_URL`, port, and loopback host allowlist. Restart after changing service environment values.
- **The extension ZIP returns 404:** run `npm run package:extension` from the repository root.
- **Pairing fails:** generate a fresh code, allow the extension access to the exact game host, and confirm the game opens from that desktop. After repeated failed attempts, wait one minute before retrying.
- **A request stays pending:** keep the desktop awake, Chrome running, and polling unpaused. A Photos tab is opened automatically if missing. Use **Check for requests now**. Requests expire after about three minutes; the game reports the failure when it refreshes. Retry once the browser is ready.
- **No photo thumbnails found:** open a library or album with visible photos. If its layout is unsupported, open an individual photo and use **Import open photo**.
- **Capture or metadata extraction fails:** wait for the photo to load, check the selected tab and English labels, and retry. Inspect the extension's service-worker errors from its Extensions page. Adjust `extension/capture.js` if Google's layout changed, using [Live Google Photos notes](#live-google-photos-notes); fixture tests alone cannot prove live compatibility.
- **“Could not download this photo”:** the image URL was refused, usually because the tab's Google session expired. Reload the Photos tab, sign in if asked, and retry.
- **“Sign in to Google Photos”:** an automatically opened tab landed on Google's sign-in page. Sign in in that Chrome profile.
- **Dates or places are wrong or missing:** inspect **Add details → Original details from the browser** and save corrections. Names and dishes require your input. Do not treat extracted text as verified ground truth.
- **Changes do not appear:** rebuild the extension ZIP, reload the installed extension, refresh the game, and restart the server if backend code changed.

When requesting help, include the failed action, exact error, browser version, and whether the request came from the popup or the game. Avoid sharing a raw database, photo, or credential when an error message will suffice.
