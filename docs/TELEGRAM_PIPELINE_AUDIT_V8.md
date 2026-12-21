# Telegram pipeline hardening (V8)

Based on the V7 source review:

- Kept the existing GramJS `connect()` -> `sendCode()` -> `auth.SignIn` -> optional 2FA flow.
- Added an explicit Android WebSocket capability check before creating a Telegram client.
- Made the WebSocket shim resolve `WebSocket` from either `globalThis` or `window`, and return the native socket instance with binary frames configured.
- Made the crypto shim fail with a descriptive error if secure random generation is unavailable.
- Session persistence now fails visibly instead of swallowing native secure-storage errors; login is not reported as successful until the session is persisted.
- Restored sessions are checked with GramJS `checkAuthorization()` before being used; invalid sessions are cleared and require a new sign-in.
- Account profile retrieval is required before publishing login success.

Not changed:
- No API ID, API hash, phone number, OTP, or password is embedded in source.
- No Google OAuth, Maps, YouTube, Keep, Telegram read/send permissions, or GitHub workflow files were changed.
- No Telegram library migration was made.

Validation:
- `node --check` passed for `shims/websocket.js` and `shims/crypto.js`.
- Full TypeScript/Jest/Android Gradle build could not be run in this environment because project dependencies are not installed and package installation timed out.
- `package-lock.json` in the supplied archive does not contain a `node_modules/telegram` entry although `package.json` declares `telegram: ^2.26.0`. The current CI uses `npm install`; refresh and commit the lockfile in a network-enabled build environment before switching to `npm ci`.
- Real OTP delivery and Android device login remain to be tested on the user's phone.


## Android OTP crash fix (v9)

- The reported stack fails while `TelegramBaseClient` is being constructed, before `connect()` or `sendCode()`. GramJS constructs `new Semaphore(...)` in that constructor via its named `Semaphore` import from `async-mutex`.
- Added a small React-Native-safe `async-mutex` compatibility module and an explicit Metro alias for imports originating inside GramJS. This prevents the Android bundle from receiving an undefined `Semaphore` export at client construction.
- Added unit coverage for the Semaphore export, acquire/release behavior, serialized work, and release after a rejected callback.
- This fix targets the exact `undefined is not a function` constructor crash shown in the user's screenshot. Real OTP delivery and device login still require testing on Android.


## Telegram pipeline hardening (V10)

- Added bounded timeouts for connect, OTP request, OTP verification, two-step password verification, account-profile verification, and server logout.
- A stalled WebSocket/native bridge now returns a clear stage-specific error instead of leaving the login UI busy indefinitely.
- Revoked-session cleanup no longer creates an unhandled rejected promise.
- Logout now reports a missing GramJS LogOut API export instead of silently pretending the server-side logout ran; local encrypted session cleanup still occurs in `finally`.

Validation:
- `src/lib/telegram.ts` TypeScript transpile syntax passed.
- `shims/websocket.js`, `shims/crypto.js`, and `shims/async-mutex.js` Node syntax passed.
- Dependency lockfile could not be regenerated in this environment: npm registry DNS returned EAI_AGAIN. The supplied lockfile is missing installed package entries for direct dependencies including `telegram`, `@noble/hashes`, `react-native-get-random-values`, and several React Native shims. A network-enabled `npm install` must refresh it before treating the dependency graph as reproducible.
- Jest, Gradle compilation, and real Android OTP delivery were not run.
