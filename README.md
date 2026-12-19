# Life Memory

A private, phone-first photo recall game built from your Google Photos library. The server drives its own dedicated Chrome profile to pick photos from Google Photos. There is no Google API key, no browser extension, and no AI service.

Installation, the one-time browser sign-in, operations, backups, and troubleshooting are in the [setup handoff](docs/SETUP_HANDOFF.md).

## Open the app

**https://manoj-maclinux.phoenix-lionfish.ts.net:3210**. Connect the phone or computer to Tailscale with the owner account. On iPhone, Share → **Add to Home Screen** makes it open like an app.

The Node server listens only on `127.0.0.1:3210`. Tailscale Serve provides HTTPS on Tailnet port 3210, and the app checks the Tailscale owner identity. Funnel (public internet) is not enabled.

## How photos arrive

Life Memory keeps **10 unseen photos** ready on your computer. A session opens **5 fresh photos**. Tap **Play 5 more** to keep going. Opening a photo in a round starts a background refill for that one spot, even if you skip it. Leaving a session early keeps the unopened photos in the queue. Browsing Memories and seeing the cover on Play leave the queue alone.

The picker chooses a random calendar month from the date range it can read in Google Photos. It favors years outside the queue and recent sessions, then looks for an unused photo close to that month. It skips videos, saved media IDs and identical image files. A photo from a different day with a place, an album, named people or a description gets preference over a screenshot or a photo with few clues. This uses visible Google Photos details alone. Similar shots from the same event can still appear.

**Play** shows how many new photos are ready. If you play faster than Google Photos loads, you can play a shorter session or wait for more. **Memories → Practice saved memories** keeps your review schedule available separately. **Pick a photo** and **Import the open photo** add directly to Memories.

The server controls a dedicated Chrome profile (`~/.local/share/life-memory/chrome-profile`) over the Chrome DevTools Protocol on `127.0.0.1:9223`. It runs on the invisible `LIFEMEMORY` Hyprland monitor and stores a JPEG up to 1600 px per memory. Refills need a running desktop and a one-time Google sign-in. In **Settings**, **Turn off** or **Show on computer** pauses refills. **Turn on** or **Hide** resumes them. Ready photos and saved memories remain playable from the server while Chrome is off.

## How a round works

Each photo asks **one** question, about its most memorable known detail: the occasion (from album names), then the place, who was there, and the year. You answer by tapping one of four options, or **Not sure**; nothing needs typing. The wrong options are real places, occasions and people from your other photos, or nearby years, and look-alikes of the right answer are left out. For **Where was this?** they are places from your own library near the right one: a photo in Rome offers Florence, Milan or Pisa, not Madurai. Places are asked by their own name ("Rome", not "Rome, Metropolitan City of Rome Capital, Italy"), and places within 25 km (the same city, such as Vatican City for Rome) are never offered. Tapping reveals everything known about the photo: date and time, place, occasion, people, description and camera.

- In saved practice, a right answer brings the photo back later. A wrong answer or **Not sure** brings it back soon. Gaps run from 10 minutes up to 90 days.
- Later rounds of the same photo rotate to its other details.
- When nothing can be asked as a choice, the photo becomes a quiet "take a moment" prompt with a reveal and a three-way "how much came back?".
- **Your places.** The game keeps its own atlas of the places in your library. About once a week, after a photo arrives (or from **Settings → Your places**), it reads Google Photos' Places page in a separate browser tab and looks the place names up on English Wikipedia for their positions; only the names are sent. Each photo the game captures adds its place with the photo's own exact GPS position, which replaces a looked-up one. Names Wikipedia cannot place (small villages, ambiguous names) gain a position once a photo from there arrives.
- **Landmark.** When a photo has a GPS position, the reveal names the most notable Wikipedia landmark within 100 m (for example the Pantheon for a photo taken in Piazza della Rotonda), with a two-sentence summary and a link to the article. The lookup happens once, when the photo is captured or refreshed, and sends only the coordinates to English Wikipedia. Homes, streets and other places without a nearby article show no landmark, and a failed lookup never stops a capture.
- Details come from Google Photos' Info panel: the date from the photo itself (not album date ranges), time, place, album names, faces Google has named, description, camera and file name. Correct or add details on the memory's page in **Memories**. **Refresh details from Google Photos** re-reads them and keeps your notes. Nothing is guessed by AI.

Extraction recognizes English Google Photos labels and depends on Google's page layout, which can change. Known layout details are recorded in [Live Google Photos notes](docs/SETUP_HANDOFF.md#live-google-photos-notes). Missing details stay blank.

## Reminders

**Settings → Reminders** sends notifications to the phone, even with the app closed. On iPhone this only works from the Home Screen app. Choose **Daily** at a set time (this computer's clock, default 8:00 pm), **Every 5 min** for testing, or **Off**. The first device to turn notifications on starts in testing mode, which becomes the daily reminder after two hours. Tapping a notification opens a fresh session when photos are ready, or the Play screen if the queue is empty. This needs Tailscale connected. Turning off notifications leaves photo refills running. A daily reminder missed because the computer was asleep or offline is still sent up to two hours late.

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

`npm test` covers host, origin, and owner checks, browser control endpoints, server-run requests (with a fake browser), image validation, deduplication that keeps notes, corrections, review scheduling, calendar sampling, queue persistence, concurrent refills, consecutive sessions, and capture extraction fixtures. On 2026-12-03, live random captures from the owner's library ran through the deployed service against real Chrome 158 on the virtual monitor: date, place and filename were read, in about 2 s warm and 6–7 s from a stopped browser. Signed-out detection, start, stop, restart, show and hide, and keeping the user's focus were checked the same way.
