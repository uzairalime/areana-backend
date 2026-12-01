# Auth

Two login worlds: **passwordless email OTP** for players (player web app;
the Flutter app is planned, not built),
**email + password** for owners, staff, and super admins (web panels).

## Player: email OTP

### `POST /auth/request-otp` — public
Sends a fresh random 6-digit code. Rate limited: 5 codes/hour per email
(+ a per-IP cap), 5 attempts per code. Only **one** code is live at a time
— requesting a new one replaces the old. There is no master code.
One QA player is the exception: when `DEMO_OTP_EMAIL` and a 6-digit
`DEMO_OTP_CODE` are both set, that address skips the inbox and the
hourly cap, and the same code keeps working. See
[LIVE-ACCOUNTS.md](LIVE-ACCOUNTS.md).

```json
// request
{ "email": "player@example.com" }
// response 201
{ "message": "Login code sent to your email" }
```
The code is bcrypt-hashed in the DB, expires in 10 minutes. In dev it's also
logged to the console and visible in Mailpit (`:8025`).

Errors: `429` if the hourly limit is reached; `503` if email delivery fails.
Failed deliveries are not stored, so they do not consume the
hourly quota or replace a previously sent code. SMTP diagnostics are logged
on the backend; credentials and provider error details are not returned to clients.

For local development, start Mailpit before requesting a code. With Docker,
run `docker compose up -d mailpit`. On macOS without Docker, install it with
`brew install mailpit`, then run `mailpit`. Keep `SMTP_HOST=localhost` and
`SMTP_PORT=1025`, and read the captured email at `http://localhost:8025`.
Mailpit captures messages locally; delivery to a real inbox requires a real
SMTP provider and its credentials in `.env`.

For Resend, use `SMTP_HOST=smtp.resend.com`, `SMTP_PORT=465`,
`SMTP_USER=resend`, and your Resend API key as `SMTP_PASS`. Set
`MAIL_FROM=Areana <no-reply@arenax.buzz>` using the verified sending
domain. Restart the API after changing its environment. See the
[Resend SMTP settings](https://resend.com/docs/send-with-smtp).

If the backend logs Prisma `P2021` for `public.OtpCode`, the configured
database has not been initialized. Follow the fresh-install or existing-database
procedure in [DEPLOY.md](DEPLOY.md), then run `npm run db:seed`. Seeding supplies the
`player` role required by `/auth/verify-otp`.

### `POST /auth/verify-otp` — public
Verifies the code and returns tokens. **First verification = signup**: `name`
and `phone` are required only when the account doesn't exist yet.

```json
// request (returning user)
{ "email": "player@example.com", "code": "482913" }

// request (first time — signup)
{
  "email": "new@example.com", "code": "482913",
  "name": "Ahmed Khan", "phone": "03001234567",
  "city": "Lahore",                       // optional
  "referralCode": "AREANA-X7K2P9"          // optional — referrer's code
}

// response 201
{
  "accessToken": "eyJ...",
  "refreshToken": "eyJ...",
  "user": {
    "id": "cm3x...", "email": "new@example.com",
    "name": "Ahmed Khan", "role": "player",
    "permissions": ["bookings.create", "bookings.read", "reviews.write",
                    "favorites.manage", "games.manage", "referrals.read"]
  },
  "welcomePromoCode": "WELCOME-AB12CD"     // only on signup WITH a referral code
}
```
A new player gets a unique `referralCode` (`AREANA-XXXXXX`) for inviting friends.
If they signed up with someone's code, a pending referral is recorded and a
15%-off welcome promo is minted for them (code returned once, here).

Errors: `401` wrong/expired code, `400` missing name/phone on signup,
`403` account suspended.

### `POST /auth/refresh` — public
```json
// request
{ "refreshToken": "eyJ..." }
// response — same shape as verify-otp (without welcomePromoCode)
```
Refresh tokens **rotate**: each refresh returns a new refresh token and
revokes the old one. Rotation keeps a grace window via
`RefreshSession.replacedById`, so a lost-response retry proves it is a
retry of the same rotation instead of theft; a reused revoked token
(reuse detection) revokes the whole session family. Clients refresh
single-flight (one in-flight refresh per session).

### `POST /auth/logout` — public (present the refresh token)
Revokes that refresh session (and its device token).

### `POST /auth/logout-all` — authenticated
Revokes **all** of the caller's refresh sessions (change-password also
signs out everywhere). Access tokens are stateless, so revocation takes
effect at the next refresh, not instantly.

### `GET /auth/sessions` — authenticated
The caller's live refresh sessions (device, last use) — the panel's
session list. There is no per-session revoke endpoint; use `logout-all`.

## Owner & staff: password login

### `POST /auth/owner/register` — public
Arena owners self-register; the account starts as `pending` and needs
super-admin approval before it can log in.
```json
// request
{ "email": "owner@arena.pk", "password": "secret123", "name": "Ali", "phone": "03001112233" }
// response 201
{ "message": "Owner account created. Waiting for admin approval.", "userId": "cm3x..." }
```

### `POST /auth/staff/login` — public
One login for owners, staff, and super admins (any role with a password).
Players are rejected here (`403` — they use the app).
```json
// request
{ "email": "owner@arena.pk", "password": "secret123" }
// response — same token shape as verify-otp
```

### `GET /auth/me` — authenticated
Returns the current user with their role (no password hash).

## Current user & devices

### `GET /users/me` — authenticated
Full profile with role name.

### `PATCH /users/me` — authenticated
```json
{ "name": "Ahmed", "phone": "03001234567", "city": "Karachi" }
```

### `POST /users/me/device-tokens` — authenticated
Registers an FCM token so the user receives push notifications.
```json
{ "token": "fcm:APA91...", "platform": "android" }
```
Upserts by token (re-installs don't duplicate). Dead tokens are pruned
automatically when FCM reports them invalid. Tokens are revocable on
logout and on password change.

## Token model

| Field | Value |
|---|---|
| Access TTL | 15 min (`JWT_ACCESS_TTL`) |
| Refresh TTL | 7 days (`JWT_REFRESH_TTL`) |
| Payload | `{ sub, email, roleId, roleName }` |

Permissions are **not** baked into the token — the `JwtStrategy` loads the
user's role and its current permission keys from the DB on every request, so
panel-made role changes take effect immediately. See [permissions.md](permissions.md).
