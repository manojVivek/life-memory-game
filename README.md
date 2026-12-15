# Life Memory

A private, phone-first photo recall game built from your Google Photos library. The server drives its own dedicated Chrome profile to pick photos from Google Photos. There is no Google API key, no browser extension, and no AI service.

Installation, the one-time browser sign-in, operations, backups, and troubleshooting are in the [setup handoff](docs/SETUP_HANDOFF.md).

## Open the app

**https://manoj-maclinux.phoenix-lionfish.ts.net:3210**. Connect the phone or computer to Tailscale with the owner account. On iPhone, Share → **Add to Home Screen** makes it open like an app.

The Node server listens only on `127.0.0.1:3210`. Tailscale Serve provides HTTPS on Tailnet port 3210, and the app checks the Tailscale owner identity. Funnel (public internet) is not enabled.

## How photos arrive

Ask for a photo in the app. The server opens Google Photos in a dedicated Chrome profile (`~/.local/share/life-memory/chrome-profile`) and controls it over the Chrome DevTools Protocol on `127.0.0.1:9223`. The window lives on `LIFEMEMORY`, an invisible Hyprland virtual monitor, so it never appears on your screen unless you ask (**Settings → Show on computer**). A random request picks from across your whole library, weighted towards older photos (the newest few percent are skipped), and avoids photos already in the game. The server reads the visible date, place, description, and filename, and stores a JPEG of at most 1600 px. Your browser setup lives in the app's **Settings**: status, show and hide, start, stop, restart.

The profile needs one Google sign-in, done by you in that window. After that the server can start, stop, and reuse the browser on its own whenever a photo is requested, as long as the computer is on and logged in to its desktop. The game itself keeps working from the phone even when the browser is closed.

## How a round works

Each photo asks **one** question, about its most memorable known detail: the occasion (from album names), then the place, who was there, and the year. You answer by tapping one of four options, or **Not sure**; nothing needs typing. The wrong options are real places, occasions and people from your other photos, or nearby years, and look-alikes of the right answer are left out. For **Where was this?** they are places from your own library near the right one: a photo in Rome offers Florence, Milan or Pisa, not Madurai. Places are asked by their own name ("Rome", not "Rome, Metropolitan City of Rome Capital, Italy"), and places within 25 km (the same city, such as Vatican City for Rome) are never offered. Tapping reveals everything known about the photo: date and time, place, occasion, people, description and camera.

- A right answer brings the photo back later; a wrong answer or **Not sure** brings it back soon. Gaps run from 10 minutes up to 90 days.
- Later rounds of the same photo rotate to its other details.
- When nothing can be asked as a choice, the photo becomes a quiet "take a moment" prompt with a reveal and a three-way "how much came back?".
- **Your places.** The game keeps its own atlas of the places in your library. About once a week, after a photo arrives (or from **Settings → Your places**), it reads Google Photos' Places page in a separate browser tab and looks the place names up on English Wikipedia for their positions; only the names are sent. Each photo the game captures adds its place with the photo's own exact GPS position, which replaces a looked-up one. Names Wikipedia cannot place (small villages, ambiguous names) gain a position once a photo from there arrives.
- **Landmark.** When a photo has a GPS position, the reveal names the most notable Wikipedia landmark within 100 m (for example the Pantheon for a photo taken in Piazza della Rotonda), with a two-sentence summary and a link to the article. The lookup happens once, when the photo is captured or refreshed, and sends only the coordinates to English Wikipedia. Homes, streets and other places without a nearby article show no landmark, and a failed lookup never stops a capture.
- Details come from Google Photos' Info panel: the date from the photo itself (not album date ranges), time, place, album names, faces Google has named, description, camera and file name. Correct or add details on the memory's page in **Memories**. **Refresh details from Google Photos** re-reads them and keeps your notes. Nothing is guessed by AI.

Extraction recognizes English Google Photos labels and depends on Google's page layout, which can change. Known layout details are recorded in [Live Google Photos notes](docs/SETUP_HANDOFF.md#live-google-photos-notes). Missing details stay blank.

## Reminders

**Settings → Reminders** sends notifications to the phone, even with the app closed. On iPhone this only works from the Home Screen app. Choose **Daily** at a set time (this computer's clock, default 8:00 pm), **Every 5 min** for testing, or **Off**. The first device to turn notifications on starts in testing mode, which becomes the daily reminder after two hours. Tapping a notification opens a round, which needs Tailscale connected. A daily reminder missed because the computer was asleep or offline is still sent up to two hours late.

`lib/push.js` implements Web Push with Node's own crypto, `lib/reminders.js` holds the schedule, and `public/sw.js` shows the notification. The signing key and device subscriptions live in the database.

## Run and maintain

Requires Node.js 22.13 or later and Google Chrome with Hyprland for the browser window. There are no npm dependencies.

```sh
npm test
npm start
systemctl --user status life-memory
systemctl --user restart life-memory
journalctl --user -u life-memory -n 50
```

Configuration is in `deploy/life-memory.service` and `~/.config/life-memory/environment` (`TAILNET_OWNER`). Data lives in the ignored `data/memory.sqlite`, which holds personal photos, notes, and reviews. Stop the service before copying `data/` for a backup. Removing a memory does not touch the Google Photos original.

## Security notes

The DevTools port is loopback-only, but any program running as this user can control the dedicated Chrome profile and its Google session through it. Your main Chrome profile is not involved. The server only runs a fixed capture function in the page and never fetches client-supplied URLs. Reminders go through the device's push service (Apple, Google, Mozilla or Microsoft; no other address is accepted) and are encrypted for that device. Its only other outside requests go to English Wikipedia: the landmark lookup, which sends a photo's coordinates and nothing else, and the places lookup, which sends the names on your Google Photos Places page.

## Validation

`npm test` covers host, origin, and owner checks, browser control endpoints, server-run requests (with a fake browser), image validation, deduplication that keeps notes, corrections, review scheduling, and capture extraction fixtures. On 2026-12-03, live random captures from the owner's library ran through the deployed service against real Chrome 158 on the virtual monitor: date, place and filename were read, in about 2 s warm and 6–7 s from a stopped browser. Signed-out detection, start, stop, restart, show and hide, and keeping the user's focus were checked the same way.
