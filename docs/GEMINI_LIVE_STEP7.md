# Gemini Live voice integration — Step 7

## What is connected

- `VoiceMode` now offers **Standard Voice** and **Gemini Live**. Standard Voice remains the default and remains available as the fallback.
- Gemini Live uses the Android `GeminiLiveAudioModule` for 16 kHz mono PCM microphone capture and 24 kHz mono PCM playback.
- The existing `GeminiLiveSessionManager` owns the raw WebSocket connection and uses the saved Gemini provider key plus the extra Gemini keys. A 401/403/429 response rotates through the configured keys using the existing key-pool cooldown state.
- The Gemini Live path does not start the legacy recognizer or local TTS. The Standard Voice path is unchanged.
- Input and output transcriptions are displayed in the existing Voice Mode transcript UI.
- A tap while Gemini is speaking/thinking flushes and suppresses the current local playback; server interruption events also flush playback. The microphone remains available for the next utterance. A tap while listening pauses capture; another tap resumes it.
- App backgrounding stops microphone capture. Capture is restarted only after Android reports that the app has returned to the foreground; it is not restarted in the background.
- Saved local notes and recent chat excerpts are added to the Gemini Live system instruction. Current Live turn transcripts are kept in memory for reconnect setup, so a key rotation can continue with the recent exchange.
- Completed Live exchanges are written into the currently active local conversation. English, Hindi and Roman-Hindi "remember" phrases are routed to the existing local note store.

## Intentionally not changed

- Existing Standard Voice STT, TTS, and its chat/tool execution pipeline remain intact.
- Existing note records are read-only when context is assembled; no note is rewritten or deleted by Gemini setup.
- No Android manifest permission or Room/database schema was changed in this step.

## Not included yet

- Function calling is synchronous for this model; each call is executed through the existing permission-gated executor, and a tool result is sent before model generation resumes.
- No APK was built in this environment because Gradle Wrapper could not download Gradle 9.4.1 (`UnknownHostException: services.gradle.org`).
- Jest was not run because `node_modules` is not present. A full `tsc --noEmit` attempt is blocked by missing project dependencies and the absent `@react-native/typescript-config` package in this environment; this is not a passing typecheck.
