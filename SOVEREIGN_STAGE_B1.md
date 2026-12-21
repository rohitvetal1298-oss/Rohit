# Sovereign · Stage B · Part 1 — Module 2: DAG mission orchestrator

## What is new
| File | Role |
|---|---|
| `src/lib/missionDag.ts` | Pure engine: sequential / parallel / conditional (`when`) / fallback (`fallbackFor`) edges, checkpoint after every step, crash resume, cancel + rollback (temp files, locks), one unified queue (1 mission at a time; voice/tool > share > Telegram > notification > schedule) |
| `src/lib/fileRouter.ts` | Intent-first file router: study / book / notice / apk / other; notice field extraction (dates, deadline, amounts, IDs) |
| `src/lib/missionRuntime.ts` | Real graph `preFlightRecon -> fetchUrl -> intentRoute -> studyPdf / fullReadBook / invoiceOrNotice / apkGate`, `invoiceOrNotice -> calendarAdd + taskAdd`, `fetchUrl blocked -> shizukuFallback`; tools `run_mission`, `cancel_mission`, `resume_mission`; opt-in event intake; boot auto-resume |
| `agentTools.ts` | registers the 3 tools (only when the web agent is available) |
| `index.js` | starts intake + auto-resume at module scope (no UI file touched) |
| `AssistantBus.kt`, `ShareIntake.kt`, `AmitNotificationListener.kt` | emit `AmitMission` {source,text} when shared / notification text contains a link |
| `AmitWebAgentModule.kt` | `deleteTempFile(path)` (only inside the app's own folders) for rollback |
| `__tests__/MissionDag.test.ts` | 21 tests |

## Behaviour to know
- Intake from Share / notifications / Telegram is OFF by default (`amitai:mission:intake:v1` flags). Nothing runs on its own until allowed.
- An APK is never downloaded or installed by a mission: the gate returns file name, exact size and source URL; yes -> existing `confirm_apk_download`.
  The SHA-256 line says "not computed yet" until Stage D (hash gate) exists.
- `shizukuFallback` is a stub that fails honestly ("Stage C") until Module 4.
- `run_mission` is added to the Live voice "background tool" set, so a long mission does not block barge-in.
- A cancelled or failed mission deletes the temp files it downloaded; a finished one keeps them.
- Telemetry tag: `[JarvisSovereign] Mission | ...`.

## Not done yet (Stage A leftovers from Module 3)
Priority lanes (REALTIME / INTERACTIVE / BACKGROUND), `(model, taskType)` telemetry in `learning.ts`, Live key-rotation with context re-inject.

## Tests
`npm test -- MissionDag` (21 pass). Full `npm test`: the same 8 suites / 16 tests fail on the untouched v118 zip too (AutomationTools, GeminiLiveSessionManager, Puter, SettingsProviders, TalkAi, TalkAiGptResponse, VoiceLoop, geminiLiveSetup), none new.
`tsc` shows no error in the new/changed files. `./gradlew assembleDebug` was NOT run (no Android SDK here); the Kotlin edits are small and unbuilt.
