# Daily Dose

A medication tracker you install to your phone's Home Screen. Daily streaks, streak freezes, milestone badges and a plant that grows as you stay consistent. Reminder times can vary within a window each day.

Plain HTML, CSS and JavaScript. No build step. Data is stored on the device (localStorage); use Settings → Save backup to keep a copy.

## Deploy (Cloudflare Pages)

Connect this repo in Cloudflare Pages. Framework preset: None. Build command: leave empty. Build output directory: `/`.

## Run locally

```bash
python3 -m http.server 8080
```

## Later

- Push notifications (needs a small Cloudflare Worker to send them).
- Calendar sync (Google, Apple, Outlook) so reminders land before or after meetings.
