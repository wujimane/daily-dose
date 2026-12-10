# Daily Dose

A medication tracker you install to your phone's Home Screen. Daily streaks, streak freezes, milestone badges and a plant that grows as you stay consistent. Reminder times can vary within a window each day.

Plain HTML, CSS and JavaScript. No build step. Data is stored on the device (localStorage); use Settings → Save backup to keep a copy.

## Deploy (Cloudflare Workers)

The app lives in `public/`. `wrangler.jsonc` serves it as static assets. Connected in Cloudflare with build command empty and deploy command `npx wrangler deploy`; every push to `main` redeploys.

## Run locally

```bash
python3 -m http.server 8080 -d public
```

## Later

- Push notifications (needs a small Cloudflare Worker to send them).
- Calendar sync (Google, Apple, Outlook) so reminders land before or after meetings.
