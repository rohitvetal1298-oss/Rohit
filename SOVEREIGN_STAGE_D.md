# Sovereign · Stage D — Module 5: Silent "Ghost/Ops" backend layer

## What is new
| Item | Where | Notes |
|---|---|---|
| Pre-flight header recon | `src/lib/preflight.ts`, used by `missionRuntime.defaultProbe` | One `HEAD` (or a 1-byte ranged `GET` when the server refuses HEAD / hides the type) before any WebView. Returns `finalUrl` (after redirects), `content-type`, `content-length` (total size also from `Content-Range`), file name (`Content-Disposition` / URL), `isFile` (direct download), `dead` (404/410), `suspect` (URL ends like a file but the server sends HTML), `duplicateOf` (this URL was downloaded before and the file is still on the phone). Offline / refused probe = never "dead", the web agent still gets its turn. |
| SHA-256 integrity + duplicate gate | `src/lib/fileGate.ts` (rules + JSON store `amitai:filehash:v1`), new mission step `integrityGate` | Every fetched file: size + SHA-256 + signature check. **Rejected**: missing, empty, truncated (smaller than the server's Content-Length), HTML page wearing `.pdf`/`.apk`, wrong signature, APK without `AndroidManifest.xml`. **Duplicate** (same SHA-256, old file still on disk): not processed again, new copy deleted. **New**: stored as `{sha256, size, sourceUrl, name, path, ts}` (last 300). |
| Native hasher | `webagent/FileDigest.kt` (`FileDigest`, `FileInspector`), `AmitWebAgent.inspectFile(path, withHash)` | Streams the file in 64 KB chunks (no big byte arrays on a 4 GB phone). Reuses the existing `WebMissionVerifier` signature rules. |
| APK gate with real hash | `confirm_apk_download` in `webAgentTools.ts`, `describeSavedApk` | Step 1 (unchanged): file name, exact size, source URL shown BEFORE any download. Step 2 (new): after the user's yes the file is saved, hashed and verified; the tool result tells the model to read **file name, exact size, source URL and SHA-256** and says "NOT installed". Nothing in the app installs an APK. A fake APK (HTML / no manifest) is reported as `APK REJECTED`. |
| Silent watcher hash alerts | `webWatchers.ts` (existing Phase 3B watchers, extended) | SHA-256 of clean visible text + document links (existing). New: visitor/hit counters are ignored (dates are NOT), and a PDF/DOC/ZIP **replaced under the same URL** is caught by an ETag / size / Last-Modified signature (max 6 light HEADs per page). Alert (notification + Telegram) only on a real change; first run = silent baseline. |
| CAPTCHA / login handoff | already built in Phase 3A (`HumanHandoff.kt`, `WebHandoffActivity`) | Verified, no change: the SAME live WebView moves into a translucent overlay, user taps, **Done / Resume**, view goes back to the hidden engine, the task continues. In a mission a captcha that ends the task becomes a `paused` mission (`resume_mission`). |

## Mission graph now
`preFlightRecon -> fetchUrl (-> shizukuFallback) -> integrityGate -> intentRoute -> studyPdf | fullReadBook | invoiceOrNotice(-> calendarAdd, taskAdd) | apkGate`

## Telemetry
`[JarvisSovereign] Recon | …`, `[JarvisSovereign] Integrity | NEW / DUPLICATE / REJECTED / apk verified …`, `[JarvisSovereign] Watcher | CHANGED …`, Kotlin logcat tag `JarvisSovereign` (`Integrity | native …`).

## Zero UI files touched
Changed: `missionRuntime.ts`, `webAgentTools.ts`, `webWatchers.ts`, `AmitWebAgentModule.kt`. New: `fileGate.ts`, `preflight.ts`, `FileDigest.kt`, `FileDigestTest.kt`, `__tests__/SovereignGhost.test.ts`. No screen / component / theme file.

## Tests (run here)
`npx jest SovereignGhost MissionDag WebWatchers WebAgentTools` -> 4 suites pass (existing MissionDag / WebWatchers / WebAgentTools tests unchanged and green).
Full `npm test`: 78 suites pass; the same 8 suites / 16 tests that fail on the untouched v122 zip still fail (AutomationTools, GeminiLiveSessionManager, Puter, SettingsProviders, TalkAi, TalkAiGptResponse, VoiceLoop, geminiLiveSetup), none new. `tsc`: no error in the changed files.

### 3 end-to-end commands
1. Full pipeline (recon -> fetch -> hash -> route -> notice -> calendar/task):
   `npx jest __tests__/SovereignGhost.test.ts __tests__/MissionDag.test.ts -t "mission graph|url mission graph"`
2. Fake-download rejection (HTML page saved as `.pdf`: mission fails, nothing summarised, temp file deleted):
   `npx jest __tests__/SovereignGhost.test.ts -t "FAKE DOWNLOAD"`
3. APK confirmation gate (not downloaded, not installed, name + size + URL shown, SHA-256 after approved download):
   `npx jest __tests__/SovereignGhost.test.ts -t "APK"`

## Known limits (honest list)
- Kotlin was **not compiled** here (no Android SDK / kotlinc in this sandbox). `FileDigest.kt`, the `inspectFile` bridge and `FileDigestTest.kt` were reviewed by hand only. Run `./gradlew testDebugUnitTest assembleDebug` before shipping.
- Duplicate detection by content needs the new native `inspectFile`; on an old build without it the gate passes files through unchecked (logged, never blocks).
- The pre-flight GET fallback and the in-place PDF check use plain `fetch`; sites that need cookies or block non-browser clients can answer 403 to HEAD: the web agent then decides, as before.
- A file handed off to the user's own Downloads folder is hashed but never deleted by rollback or by the duplicate rule (only app folders are touched).
- Watchers still see only static HTML (JS-rendered pages show little text).
