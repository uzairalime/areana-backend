# Live accounts

Replaced on the live database on 26 Nov 2026. The previous three accounts were removed. Venues (24) now belong to the new owner, and existing bookings were moved to the new player.

These accounts are active on the live database.

| Role | Email | Password | Where to sign in |
|---|---|---|---|
| super_admin | superadmin@arenax.buzz | Areana#Super26 | Admin panel, email and password |
| owner | owner@arenax.buzz | Areana#Owner26 | Owner panel, email and password |
| staff | staff@arenax.buzz | Areana#Staff26 | Owner panel, email and password. Linked to all 24 venues |
| player | arslanapax@gmail.com | No password | Player app. Sign in with the email code sent to this address. Phone on the account: +92 3037886587 |
| player (demo) | demo.player@arenax.buzz | Static OTP `864201` | Player app and player web. Same code every time. Name: Demo Player. Phone: +92 3005550199. City: Lahore |

The player app does not accept a password. Players sign in with a one-time code, Google, or Apple.

The demo player is the only static code. Added 1 Dec 2026 so the whole player flow can be tested without an inbox. Requesting a code for `demo.player@arenax.buzz` does not send email. Enter `864201` on the code screen. The code does not expire and can be used again. Any other email still gets a random code by email. The server reads this from `DEMO_OTP_EMAIL` and `DEMO_OTP_CODE`.
