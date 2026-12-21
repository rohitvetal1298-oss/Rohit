# Web agent · Phase 3 · Part 1 (Human handoff + Mission log)

Phase 3 is split in two. **This zip = Part 1.** Part 2 (website change watchers + Telegram/notification alerts +
approved auto-refresh) comes next, after you test this.

## 1. CAPTCHA / login handoff
- Brain answers `ASK_USER` (captcha, login, OTP wall) -> `WebAgentRunner` calls `hands.requestHandoff()`.
- `HeadlessWebEngine.requestHandoff` moves the SAME live WebView (cookies + DOM + task state, no reload) into
  `WebHandoffActivity` (translucent dark overlay, banner, **Done / Resume** and **Cancel task**).
  The WebView is built on a `MutableContextWrapper` so it can be attached to an Activity and moved back.
  Images are switched ON only while the overlay is open (a captcha needs pictures) and OFF again afterwards.
- Alerts: a high-priority notification (full-screen intent + tap opens the overlay) and, via the
  `AmitWebAgentHandoff` event, JS speaks *"Sir, verification aa gaya hai, tap karke complete karein"*.
  Back on the overlay only hides it; the notification re-opens it.
- Done -> view goes back to the hidden engine, task continues; a handoff does not use up a step; the solved host is
  remembered so a leftover captcha widget does not ask again. Max 2 pauses per task, 5 min wait, then `NeedsUserInput`
  (same as before). Cancel -> `NeedsUserInput("You cancelled ...")`. Stop button / destroy always return the view.
- Files: `HandoffPolicy.kt`, `HumanHandoff.kt` (+ `WebHandoffActivity`), `WebAgentRunner.kt`, `HeadlessWebEngine.kt`,
  `AndroidManifest.xml` (activity), `AmitWebAgentModule.kt` (event), `webAgentTools.ts` (`listenForHandoff`).

## 2. Mission log screen
- `MissionLog.kt` copies every `[JarvisWebAgent]` line of a task (steps, redirects, key/model switches, verifier,
  popups, playbook, APK gate, duplicates, handoff) into `webagent_missions.json` (last 30 tasks, 300 events each, no HTML).
- `AmitWebAgent.getMissions()` / `clearMissions()` -> `src/lib/missionLog.ts` -> `src/screens/MissionLogScreen.tsx`.
- Open it: **Settings -> Web access -> "Web agent · Mission log"**. Tap a card for every event + final result, "Copy full log".

## Logs
`adb logcat -s JarvisWebAgent` -> new lines: `Handoff | paused`, `Handoff | user tapped Done / Resume`, `Handoff | ended: ...`, `Redirect | url`.

## Tests
- Kotlin: `HandoffPolicyTest`, `MissionLogTest` (new). Jest: `__tests__/MissionLog.test.ts` (new).
- By hand: (1) `/webagent https://www.google.com/recaptcha/api2/demo DATA read the page` -> notification + voice line, overlay opens,
  solve it, Done / Resume -> task continues; Mission log shows `HANDOFF` rows. (2) Press Cancel -> result "You cancelled the step".
  (3) Run any task -> Settings -> Mission log shows steps / redirects / key-model switches / verification / result.
