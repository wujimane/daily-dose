# Daily Dose

A medication tracker you install to your phone's Home Screen. Daily streaks, streak freezes, milestone badges and a plant that grows as you stay consistent. Reminder times can vary within a window each day.

Plain HTML, CSS and JavaScript in `public/`, plus a small Cloudflare Worker API in `src/worker.js` with a D1 database. Accounts use email sign-in codes (no passwords) with optional Face ID, and data is end-to-end encrypted before it syncs. See [docs/privacy-and-security.md](docs/privacy-and-security.md).

## Deploy (Cloudflare Workers)

The app lives in `public/`. `wrangler.jsonc` serves it as static assets, routes `/api/*` to the Worker, and binds the `daily-dose` D1 database (created automatically on first deploy; tables are created by the Worker on first request). Connected in Cloudflare with build command empty and deploy command `npx wrangler deploy`; every push to `main` redeploys.

## Run locally

```bash
npm install
npx wrangler dev
```

## Later

- Push notifications (needs a small Cloudflare Worker to send them).
- Real email delivery for sign-in codes (needs a domain).
- Calendar sync (Google, Apple, Outlook) so reminders land before or after meetings.

## Checks before a release

With `npm run dev` running in another terminal:

- `npm run test:layout`: signs up a test account and checks every screen at 320px and 390px wide, in light and dark mode. Fails on anything that sticks out of its box or off the screen, and on text that is hard to read against its background.
- `npm run test:scan`: live camera barcode and QR codes, reading a pharmacy label, and search results.
- `npm run test:lock`: auto-lock with a simulated Face ID.
- `npm run test:check`: "Can I take this?" (Advil against fluoxetine and lisinopril, real FDA data) and the Sometimes I take list.
- `npm run test:refill`: supply counting, the Today warning, a refill, and old doses folded into the count.
- `npm run test:schedule`: every other day, weekly and tapering schedules, supply by schedule, and off days not breaking the streak.
- `npm run test:history`: Garden's Day by day calendar (a dot per med each day; log a forgotten dose or undo one on a past day; streak, freezes and garden recalculate) and how many for Sometimes I take.
- `npm run test:dupe`: scanning a med you already have updates it instead of adding a second one.
- `npm run test:push`: reminders, end to end with a local fake push service that checks the signature and decrypts each push (needs `npx wrangler dev --var PUSH_TEST_HOSTS:127.0.0.1`).
- `npm run test:alerts`: emergency contacts by text and email. Invite, agree page, alerts, STOP, stop link and decline, with a local fake Twilio and Resend (needs `npx wrangler dev --var TWILIO_SID:ACtest --var TWILIO_TOKEN:testtoken --var TWILIO_FROM:+15550001111 --var TWILIO_API:http://127.0.0.1:9912 --var EMAIL_MODE:resend --var RESEND_KEY:retest --var EMAIL_FROM:alerts@example.com --var RESEND_API:http://127.0.0.1:9912`).
- `npm run test:family`: family sharing between two accounts (request, matching number, approve, encrypted summary, stop sharing, decline).
- `npm run test:standalone`: as a Home Screen app, switching screens doesn't change the URL (which would make iPhone ask for the camera again).

Set `BASE=https://daily-dose.mkarstet.workers.dev` to run them against the live site; the test account is deleted at the end.
