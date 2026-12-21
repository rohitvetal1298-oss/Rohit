# Sovereign · Stage C — Module 4: Dual-layer body control (Web ↔ Shizuku fusion)

## What is new
| Item | Where | Notes |
|---|---|---|
| Web → Native handoff | `src/lib/nativeHandoff.ts`, wired in `missionRuntime.ts` (`nativeHandoff` hook = the `shizukuFallback` step) | `{ url, goal, expectedType }` → real browser via `AutomationManager` (open, read, tap **Download-style labels only**) + Shizuku `ls`/`stat` to find the new file in Downloads → focus returned to AmitAI in `finally`. CAPTCHA/login → `needs_user` (mission pauses, nothing is solved). APK → `needs_apk` (name, exact size, source URL; never installed). |
| Popup / ad-redirect hijacker | already in `webagent/PopupPolicy.kt` + `HeadlessWebEngine.kt` | Verified, no change: `onCreateWindow` drops empty / repeated / flooding popups, swaps real `target=_blank` links into the SAME WebView (cookies kept, Referer kept); `shouldOverrideUrlLoading` drops redirect ping-pong and non-web schemes. |
| Zero-AI fast playbooks | `UiFingerprintPolicy.kt` (pure rules), `VerifiedVisualMemory.kt` (store), `AutomationManager.kt` (`playbook_record/replay/heal/list`), `AmitAutomationModule.kt`, `automation.ts` | Fingerprint = `viewId`, `text`, class, structure hash, **relative** coordinates. No screenshots stored. Replay re-finds each fingerprint on the live tree, so no Gemini call. Risky labels (send/pay/delete) and password fields are never recorded or replayed. 3 failed runs in a row pause a flow. |
| Self-healing drift recovery | `playbookCore.ts`, `playbookTools.ts` | 1) local relocate (same words ≥ 60 %, same class, near the old place); 2) only if that fails, native returns `playbook_drift` + the numbered `ScreenMarks` list; ONE vision call (`captureMarkedScreen` + Gemini via the key pool, `webagent` lane) picks the element; `playbook_heal` rewrites that ONE step; replay resumes from that step. Max 3 vision calls per run; a step is never repaired twice. |
| Mis-tap watchdog | `MisTapPolicy.kt` (pure), `AutoTapWatcher.kt` | After an auto-tap: app left / ad landing page → `BACK`, next scan retries, max 2 retries, then the rule stops and `AmitAutomationError` `mistap_escalated` is emitted (also in `watch_status.last_escalation`). Never presses BACK while an ad / Skip control is visible (existing `shouldBlockBack` rule); ignores AmitAI's own overlay and the notification shade. |
| New agent tools | `playbookTools.ts` → registered in `agentTools.ts` (needs Action Mode + automation tools on) | `playbook_record`, `playbook_replay`, `playbook_list`. |

## Telemetry
`[JarvisSovereign] Handoff | …`, `[JarvisSovereign] Playbook | flow= steps= vision_calls= outcome=`, Kotlin logcat tag `JarvisSovereign` (`Playbook | …`, `MisTap | …`).

## Zero UI files touched
No change to `VoiceMode.tsx`, `theme.ts`, `TalkAiDashboard.tsx`, `VoiceHud.tsx` or any other screen/component.

## Known limits (honest list)
- Kotlin was **not compiled** here (no Android SDK; the Gradle plugin portal is blocked in this sandbox). The Kotlin code and its two JVM test files (`UiFingerprintPolicyTest`, `MisTapPolicyTest`) were reviewed by hand only. Run `./gradlew testDebugUnitTest assembleDebug` before shipping.
- The playbook is recorded through `tap_index` only (the numbered-marks path). `tap_element` / `tap_at` are not recorded.
- Handoff file pickup reads `/sdcard/Download` through Shizuku; if Shizuku is off the handoff reports the problem instead of guessing. The file stays in the user's Downloads (it is not registered as a temp file, so rollback never deletes it).
- SHA-256 of the handed-off file is Stage D.
- `AutomationManager.playbookReplay` taps through `dispatchGesture` at the re-found node's centre, same as `tap_index`.

## Tests
`npm test -- NativeHandoff Playbook MissionDag` (JS) · Kotlin: `UiFingerprintPolicyTest`, `MisTapPolicyTest`.
