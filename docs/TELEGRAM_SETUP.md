# Telegram (your own account) — setup

Uses your real Telegram account (MTProto via the GramJS library), not a bot. It can see all your chats.

1. my.telegram.org → log in with your phone → **API development tools** → create an app → note **api_id** and **api_hash**.
2. AmitAI › Settings › Telegram › **Sign in to Telegram** (opens a pop-up): enter api_id, api_hash and your phone (+91…) → **Send code**.
3. Enter the code Telegram sends (it arrives inside the Telegram app first). If you use a two-step password, enter it too.
4. Optional: turn on **Allow sending** (every message still asks you on screen).

Only a session string is kept, in the phone's private store (never in Settings or a backup).
Signing out ends the session on Telegram's side as well; you can also see/kill it in Telegram › Settings › Devices.
The assistant reads and (with your tap) sends. It cannot delete, edit, join or leave anything.
Keep use human-sized: Telegram limits accounts that behave like spam bots.

Build note: package.json gained `telegram` + a few Node shims, and metro.config.js maps Node modules for it. The CI step now runs
`npm install` instead of `npm ci`; commit the refreshed package-lock.json afterwards and you can switch back to `npm ci`.
