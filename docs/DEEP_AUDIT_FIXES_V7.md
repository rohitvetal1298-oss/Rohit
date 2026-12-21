# AmitAI v7 deep-audit fixes

This update is based only on `AmitAI-GeminiLive-pipeline-mic-telegram-fixed-v6.zip`.

## Changes
- Gemini Live microphone capture now treats every negative `AudioRecord.read()` result as a terminal reader error, emits a diagnostic for the active generation, and exits instead of spinning indefinitely. Zero-length reads use a short backoff.
- Telegram credentials and MTProto session are now stored through Android Keystore AES-256/GCM encryption in a dedicated private preference file. Existing legacy Telegram data is migrated to encrypted storage on first read and the old plaintext preference is cleared only after the encrypted write succeeds. No plaintext fallback is used for new writes.
- Telegram store loading is single-flight, validates the stored session shape, and migrates legacy entries even when the encrypted slot is simply empty.
- Telegram sign-in cancellation now rejects pending code/password waits, invalidates the in-flight login generation, disconnects the pending client, and prevents a late connect/sendCode result from continuing a cancelled sign-in.
- Telegram client connection creation is single-flight to avoid concurrent duplicate MTProto clients.
- Telegram sign-out now resolves `Api.auth.LogOut` from the actual top-level GramJS module export.
- The React Native `async-mutex` Semaphore shim now implements `waitForUnlock()` with a real waiter queue; tests cover wake-up, mutual exclusion, ordering, and release after rejection.
- Foreground voice-call startup now reports success only after the service has had time to enter its foreground state. If `startForeground()` fails, the service clears its running/mic-gate state and releases its wake lock.
- `package-lock.json` root metadata was aligned with `package.json` (AmitAI 4.7.0 and current declared dependencies). The CI workflow already uses `npm install` to refresh dependency entries; full lockfile regeneration could not be completed in this network-restricted environment.

## Verification performed
- TypeScript/TSX syntax transpilation: 147 files, no syntax diagnostics.
- JavaScript syntax checks: async-mutex shim, crypto shim, Metro config all pass.
- Semaphore/Mutex runtime checks: pass.
- Android Gradle Kotlin compile attempted but blocked before compilation because Gradle 9.4.1 could not be downloaded (`UnknownHostException: services.gradle.org`).
- Jest suite and on-device OTP/microphone tests were not run in this environment.

## Preserved
- No `.github/workflows` files changed.
- No tests were deleted or weakened.
- Existing v6 features and prior Mic Pipeline v5 changes retained.
