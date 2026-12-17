# Privacy and security

## How data is protected

- Meds, dose history and streaks are encrypted on the phone (AES-256-GCM) before upload. The server stores only ciphertext.
- Each account has a random data key. The server holds it only in wrapped (encrypted) form:
  - once per passkey, wrapped with a secret only that passkey can produce (WebAuthn PRF, unlocked by Face ID);
  - once with the recovery key, which is shown to the user once and never sent to the server.
- Accounts are tied to an email address. Sign-in is a one-time 6-digit code (hashed on the server, 10-minute expiry, 5 tries). No passwords.
- Face ID (a passkey) is optional, for faster sign-in. On Apple devices sharing an Apple Account it also unlocks data on a new phone.
- A new phone gets the data key in one of three ways, none of which lets the server read it:
  - **Approve from another phone:** the new phone sends an ECDH public key. The signed-in phone shows a 6-digit match number, and on approval encrypts the data key to that public key.
  - **Recovery key:** optional, created in Settings. It also works as a sign-in on its own.
  - **Face ID**, where the passkey has synced to the new phone.
- Until real email is connected (`EMAIL_MODE=resend`), a code is shown on screen only when creating a new account. Signing in to an existing account then requires approval from a signed-in phone or the recovery key.
- Sessions are HttpOnly, SameSite=Strict cookies on `/api`, stored hashed on the server, 90-day expiry.
- Account deletion removes every row for the user (blob, passkeys, sessions, pending approvals, codes, user).
- No analytics, ads or third-party scripts touch health data. Google Fonts is the only third-party request, and it carries no user data.

## Auto-lock

- With Face ID on, the app locks after time away (default 5 minutes; Immediately, 1, 5, 15, 60 minutes or Off, per device). Unlocking is a fresh passkey sign-in checked by the server, limited to this device's passkey.
- While locked, nothing behind the lock screen is shown, open sheets close, and requests to approve a new device wait until it's unlocked.
- The lock is a screen lock: data saved on the device for offline use is not re-encrypted while locked.

## Scanning a bottle

- Photos are read on the phone (barcode: ZXing; label text: Tesseract). They are never uploaded.
- The phone looks up the barcode number or drug name directly at the FDA's public database (api.fda.gov). Our server never sees the lookup. The FDA sees the phone's IP address and the search, as with any website.
- The scanning libraries and the OCR language file are self-hosted in `public/vendor`, so no third-party CDN is contacted.
- The label text is saved inside the encrypted data, so warnings show offline. About once a month the phone re-checks saved labels with the FDA (by label ID only) and notes when one has changed.
- Label text is shortened and is not medical advice; the screen says so and links to DailyMed for the full label.

## Checking meds against each other ("Can I take this?")
- Runs entirely on the device. Each saved med keeps the parts of its FDA label that warn about other drugs (interactions, contraindications, warnings, the Medication Guide; up to 20 KB), its ingredients and its FDA drug class. These live inside the encrypted data like the rest of the label.
- The quick check looks up only the drug you're thinking of taking, straight from the device to api.fda.gov, then compares labels locally. Your med list is never sent to the FDA, to Daily Dose's server, or to any interaction service. Nothing from a quick check is saved unless you choose "Add to Sometimes I take".
- It's a text search of FDA labels by name, ingredient and drug class (e.g. "NSAIDs"), not a clinical interaction checker. The app says so on every result and points to a pharmacist.
- "Sometimes I take" meds have no reminders and don't affect streaks. Their "took one" times are kept for 90 days, encrypted like the rest.

## Refill tracking
- Reading a label happens on the device: misread letters are fixed against a bundled list of drug names, the strength is checked against the strengths the FDA lists for that drug (a lookup by drug name only), and fields read from the photo are highlighted to check.
- Pills left, refills left and fill size are stored with the med, inside the encrypted data. The count drops as doses are tapped and is worked out on the device. The warning shows on Today about a week before running out.
- Reading a pharmacy label fills in QTY and REFILLS from the photo, on the device. Nothing about the supply is sent to the pharmacy, the FDA or Daily Dose's server.

## Dose history
- The dose log (which dose was tapped, at what minute) is now kept for good instead of 90 days, inside the encrypted data, so any past day can be fixed in Garden → Day by day. It's a few bytes a dose.
- "Sometimes I take" entries keep how many were taken (1 to 6) next to the time, also encrypted. Supply counts drop by that number.

## Family sharing
- A caregiver needs their own account. They ask to follow you by your email; your phone shows who is asking and a 6-digit number that must match theirs (same ECDH exchange as approving a new device), and you approve or decline. Requests expire after 10 minutes; an unknown email gets no hint either way.
- On approval your phone makes a separate random share key for that person and sends it to them encrypted to their request key. They never get your data key, so they can't read or change anything else.
- Your phones upload a small summary encrypted with that share key: med names, doses and dose times for the last 14 days, whether each was taken, and "Sometimes I take" times. No notes, supply, labels or garden. The server stores only the ciphertext and which two accounts it links, and only the follower's account can fetch it.
- The share keys live inside each person's own encrypted data, so they sync to their other devices. Either side can end it in Settings; the server deletes the stored summary at once. Deleting either account deletes the share.
- The summary updates when your phone opens and syncs, so "not marked taken" can also mean the phone hasn't synced; the caregiver screen says when it last updated.

## Camera permission
- The camera is only used while the scanner is open, and frames never leave the phone.
- On iPhone, a Home Screen web app can't keep the camera permission for good: iOS asks again after the app is restarted (and, before this fix, every time the app changed its URL). The app now switches screens without changing the URL when it runs from the Home Screen, so it asks once per launch. Apple hasn't offered a way for web apps to keep it (see WebKit bug 215884); App Store apps can.

## Reminders (push notifications)

- Turned on per phone in Settings. On iPhone this works only in the Home Screen app (iOS 16.4 and later).
- The phone uploads the next 7 days of reminder times, each with a new random ID. No med name, dose or schedule goes to the server. A phone is known only by a random ID and token, not by its account, so the server can't link reminders to an email.
- Each push is encrypted for that phone (RFC 8291) and signed with the server's VAPID key (RFC 8292), made on first use and kept in the database. The push carries only the random ID.
- The service worker looks the ID up on the phone (IndexedDB) and writes the notification there, e.g. "Time for Fluoxetine 20 mg". Med names show on the lock screen, as with any reminder app.
- End of day (on by default, 9 PM, changeable in Settings): one more reminder if a dose due by then is still untaken. It is planned the same way, a time and a random ID.
- Tapping Taken uploads a new plan, so that dose's follow-up isn't sent. The server sends due reminders every minute and deletes each row once sent. Ones more than 30 minutes late are dropped.
- Turning reminders off, or the phone dropping its subscription, deletes the phone and its reminders on the server. Phones not heard from in 60 days are deleted.
- Only Apple, Google, Mozilla and Microsoft push services are accepted as push addresses.

## Emergency contacts (text or email alerts)

- You add up to 3 people to your account, each reached by text or by email. They don't need the app. You can pick them from your contacts where the phone allows it, or type a name and number or email address. Each gets an invite and must tap **I agree** on a web page before getting anything. Opening the link alone doesn't agree, so a link preview or mail scanner can't agree for them. They can stop at any time: reply STOP to a text, or use the link in each email (again a button, not just opening the link).
- Texts say only your chosen first name and the time a dose was due, e.g. "Mason hasn't checked off a medication dose that was due at 8:00 AM." They never name a med. The server only lets a name (letters and numbers) and a time like "8:00 AM" into a text, so no other words can be put in one.
- The phone uploads the next 7 days of alert times (dose time plus 1–4 hours) and the dose time to quote. Doses already taken are left out, so tapping Taken cancels that alert. If you don't tap Taken, or your phone is off, the alert is still sent.
- What the server keeps: each contact's phone number or email address and whether they agreed, tied to your account; your name for texts; upcoming alert times. With contacts set up, the server can tell when a dose went unchecked. That's the one thing it learns about your doses. Your contacts' names stay in your encrypted data.
- What the providers see: Twilio sees a texted contact's number and each text's words. Resend (email, the same service as sign-in codes) sees an emailed contact's address and each email's words. At most 4 alerts per person per day, and at most 5 invites a day.
- Removing a contact, or deleting your account, deletes their number or address.

## Rules that apply (US, researched Dec 2026; not legal advice)

- **HIPAA:** generally not applicable to a direct-to-consumer app with no provider or insurer involved. Don't claim "HIPAA compliant".
- **FTC Health Breach Notification Rule (2024 update):** covers health apps. Unauthorized disclosure counts as a breach, including sharing with ad or analytics tools. Data encrypted to HHS standards is excluded from the breach definition.
- **FTC Act Section 5:** privacy statements must be accurate.
- **Washington My Health My Data Act**, plus similar laws in Nevada and Connecticut: opt-in consent to collect, separate consent to share, deletion rights, a consumer health data privacy policy, no sale without signed authorization. Washington has a private right of action.
- **FDA:** medication reminder apps fall under enforcement discretion. Avoid dosing advice or clinical decision features.
- **GDPR**, if EU or UK users: health data is a special category and needs explicit consent.

## Before opening to the public

- [ ] Consumer health data privacy policy page, linked from the app's start screen
- [ ] Terms of use
- [ ] Written breach-response plan (who, what, notify within 60 days per HBNR)
- [ ] Short review by a privacy lawyer
- [ ] Rate limiting on the sign-in endpoints
- [ ] Connect real email: buy a domain, set up Resend (or Cloudflare Email Service), set `EMAIL_MODE=resend`, `EMAIL_FROM`, and the `RESEND_KEY` secret
- [ ] The email address is stored in plain text (needed to send codes). Mention it in the privacy policy.
