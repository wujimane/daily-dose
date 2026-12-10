# Privacy and security

## How data is protected

- Meds, dose history and streaks are encrypted on the phone (AES-256-GCM) before upload. The server stores only ciphertext.
- Each account has a random data key. The server holds it only in wrapped (encrypted) form:
  - once per passkey, wrapped with a secret only that passkey can produce (WebAuthn PRF, unlocked by Face ID);
  - once with the recovery key, which is shown to the user once and never sent to the server.
- Sign-in uses passkeys (no passwords). The recovery key also signs in and unlocks data on a new device.
- Sessions are HttpOnly, SameSite=Strict cookies on `/api`, stored hashed on the server, 90-day expiry.
- Account deletion removes every row for the user (blob, passkeys, sessions, user).
- No analytics, ads or third-party scripts touch health data. Google Fonts is the only third-party request, and it carries no user data.

## Planned: private reminders

Push notifications will carry only a random dose ID. The service worker looks the ID up in the on-device data (IndexedDB) and builds the notification text locally. The server knows only that some account has reminders at certain times.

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
- [ ] Email backup for account recovery (needs an email provider)
