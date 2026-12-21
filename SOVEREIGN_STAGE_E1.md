# Sovereign · Stage E1 — Module 6: Jarvis + Ultron autonomous intelligence layer

Everything is background / backend. **No UI file was touched.**

## What is new
| # | Item | Where | Notes |
|---|---|---|---|
| 1 | Predictive pre-fetcher | `habitCore.ts` (habit clustering), `learning.ts` (`recordHabit`, `loadHabits`), `prefetch.ts`, `sovereignTick.ts` | A page the **user** asks for (voice / tool / share / Telegram mission) is a habit sample. After 3 different days in the same ~25-minute slot the slot is a "usual time". Within the 15 minutes before it, the approved recon (one HEAD, no WebView) + the user's own watcher check run in the background and are cached (`amitai:prefetch:v1`, 6 h). The mission's `preFlightRecon` reuses a probe younger than 20 min. Also a schedule (`schedules.ts`) whose prompt contains a URL is pre-fetched shortly before it runs. **Approved only**: watcher URL, Settings approved URL, or a URL the user wrote in a schedule; a habit alone never fetches an arbitrary site. |
| 2 | Negative memory (dead-end cache) | `avoidList.ts` (+ `nativeHandoff.ts`, `shizukuInput.ts`, `missionRuntime.ts`) | `amitai:avoidlist:v1`: ad-trap URLs/hosts, labels, selectors, Shizuku coordinates (24 px grid + screen signature, per app). Skipped only after repeat (ad-trap URL after 1 sighting, labels/coords after 2). Expires after 30 days idle (90 if it kept repeating). Used: (a) the web agent goal gets "Known dead ends here (skip them): …"; popups the native engine dropped (`Popup drop` mission-log events) become ad-trap entries; (b) native handoff skips a download label that led nowhere before; (c) `tap_at` via Shizuku refuses a spot that did nothing twice on the same screen. **It never blocks a link the user typed** (guardrail 5): a redirect into a known ad trap is simply not followed, the original link goes to the agent. |
| 3 | Device-aware throttling | `deviceGate.ts`, `laneScheduler.ts` (`heavyForeground`), `keyPool.ts` (`refreshDeviceState`), `missionDag.ts` (`MissionQueue` gate), `scheduleTask.ts` | LANE_BACKGROUND pauses on battery < 20 % (not charging), low RAM, or a high-load foreground app (games, video calls, camera, navigation; editable JSON `amitai:device:heavyApps:v1`, defaults in `DEFAULT_HEAVY_APPS`). Foreground app comes from the existing `AmitUsage.topApps` (needs the usage-access permission the screen-time job already asks for; unknown = never pauses). The unified mission queue holds only `schedule`/`notification` missions; a voice/tool/share/Telegram command always runs. Charging + idle (no app used for 90 s) = **boost**: watchers run once they are 50 % through their interval. The hourly watchers job and the new tick both obey the gate. |
| 4 | Episodic mission memory | `episodes.ts`, hooked via `MissionEngine.onFinish`, tool `recall_mission` | One compact record per mission: goal, target, files (name, path, SHA-256, size), outcome, errors, 700-char digest (notice fields / summary note / text). Newest 200 in `amitai:episodes:v1`. `recall_mission` ("pichli PDF mein kya tha?") answers offline with no fetch and no model call. |
| 5 | Telegram remote relay | `telegramRelay.ts`, `telegram.ts` (`readSavedSince`), `sovereignTick.ts` | The user writes a link (+ words) or `/status`, `/cancel`, `/resume`, `/recall …`, `/help` into their own **Saved Messages**. Becomes a mission on the same queue (`source: 'telegram'`); the full verified result (incl. SHA-256) is sent back, split into Telegram-size parts. First poll = baseline (history is never replayed), command id is saved before it runs (a crash never repeats it), Jarvis' own replies (`🤖 Jarvis …`) are never executed, max 3 commands per poll. Needs: Settings Telegram tools + allow-send, Telegram intake flag (`amitai:mission:intake:v1.telegram`, opt-in as before). An APK is **never** confirmed from Telegram: the reply shows name, exact size, source URL, SHA-256 and says "Not installed … confirm in the app". A long mission answers "started" and the result is sent by the next poll. |
| — | The tick | `sovereignTick.ts`, `schedules.ts` (kind `sovereign`), `scheduleTask.ts`, `index.js` | Order: relay → device gate → pre-fetch → boosted watchers. One 15-minute alarm job (created at start only when Telegram relay is on or a watcher exists) + a 90 s in-process loop while the app is alive. |

## Mission graph (unchanged) + new hooks
`preFlightRecon (prefetch cache, ad-trap awareness) -> fetchUrl (avoid hints) -> shizukuFallback (avoid labels) -> integrityGate -> intentRoute -> …` and after every mission `onFinish -> episode`.

## Telemetry (`[JarvisSovereign]`)
`Prefetch | …`, `AvoidList | + scope kind "value" (reason)`, `Tick | relay=… background=… prefetched=…`, `Tick | background paused (reason)`, `Relay | command … / result sent … / baseline at …`, `Episode | id outcome files errors`, `Lanes | BACKGROUND paused: busy app in front (pkg)`, `Mission | N background mission(s) waiting: …`.

## Zero UI files touched
New: `avoidList.ts`, `habitCore.ts`, `deviceGate.ts`, `episodes.ts`, `prefetch.ts`, `telegramRelay.ts`, `sovereignTick.ts`, `__tests__/SovereignJarvis.test.ts`.
Changed (all non-UI): `learning.ts`, `laneScheduler.ts`, `keyPool.ts`, `missionDag.ts`, `missionRuntime.ts`, `webWatchers.ts`, `schedules.ts` (one new kind), `scheduleTask.ts`, `telegram.ts`, `nativeHandoff.ts`, `shizukuInput.ts`, `index.js`. No Kotlin changed in this stage. No screen / component / theme file.

## 3 end-to-end commands
1. Telegram link -> mission -> verified result back (baseline, SHA-256, no replay, own replies ignored):
   `npx jest __tests__/SovereignJarvis.test.ts -t "Telegram remote relay"`
2. Predictive pre-fetch + habit window + recon cache + early watchers (and device throttling of background work):
   `npx jest __tests__/SovereignJarvis.test.ts -t "Predictive pre-fetcher|Device-aware"`
3. Offline recall "pichli PDF mein kya tha" + negative memory (dead-end label/coord/ad trap):
   `npx jest __tests__/SovereignJarvis.test.ts -t "Episodic|Negative memory"`
Regression of the earlier gates (fake-download rejection + APK confirmation gate): `npx jest __tests__/SovereignGhost.test.ts -t "FAKE DOWNLOAD|APK"`

## Known limits (honest list)
- Kotlin was not touched and the app was **not built** here (no Android SDK). All of Module 6 is TypeScript, covered by Jest; run `./gradlew assembleDebug` yourself before shipping.
- Telegram has no push into this app (GramJS user session, no always-on socket), so the relay **polls** Saved Messages: ~90 s while the app process is alive, every 15 min (Android alarm) otherwise. Not instant.
- Pre-fetch timing: the in-app loop hits the 10–15 min window; the 15-minute alarm can only guarantee "within 15 min before" (it then runs late rather than never).
- Foreground-app detection needs the Usage-access permission; without it only battery/RAM throttle (nothing is paused by guesswork).
- Dead-end labels/coords/ad hosts are given to the web agent as text hints (the native WebView engine itself was not changed); Shizuku `tap_at` and native handoff enforce them in code.
- Heavy-app list and habit data are JSON only (no Settings UI, by the "zero UI" rule).


## Module 7.1 — Counterfactual What-If Planner
Added `src/lib/counterfactualPlanner.ts` and wired `counterfactualPlan` between `preFlightRecon` and `fetchUrl` in `missionRuntime.ts`. It scores three virtual paths (direct file, offscreen WebView, native handoff) using estimated latency, quota cost, and risk informed by Module 6's `avoidList`. Native handoff is deliberately retained as a recovery path rather than selected as an unsolicited first action. The selected direct-file strategy is passed into the existing fetch tool; the planner does not bypass integrity checks, APK confirmation, or existing native fallback. A bounded 40-entry JSON decision history is stored locally. Added `__tests__/CounterfactualPlanner.test.ts`.

**Module 7 progress:** 1/6 complete. Points 2–6 are intentionally untouched.
**Verification note:** This environment has no installed `node_modules`, so Jest / TypeScript / Android Gradle checks could not be executed here. Run `npm ci`, `npm test -- --runInBand __tests__/CounterfactualPlanner.test.ts`, and `cd android && ./gradlew assembleDebug` in the project environment.


## Module 7.2 — Self-Authoring Sandboxed Micro-Tools
Added `src/lib/microTools.ts` and `__tests__/MicroTools.test.ts`. Successful web-agent responses may optionally include a `JARVIS_MICROTOOL_JSON:` single-line JSON envelope describing up to 12 declarative selectors (`css`, `text`, `aria`) and a read-only purpose (`title`, `content`, `download_link`, `date`, `amount`). The validator rejects executable/stateful content (including `fetch`, XHR, `document.cookie`, `eval`, storage APIs, WebSocket, and JavaScript URLs), unknown actions, control characters, malformed domains, and oversized rules. No code is executed: stored entries are JSON selector hints only.

The mission runtime supplies exact-domain, goal-matched learned hints to the existing web agent and records validated metadata after a response. Entries are capped at 80 and expire after 90 days. This is advisory only: the agent must verify selectors against the current page; no selector can trigger clicks, submissions, downloads, or other writes by itself. No UI files or native framework dependencies were changed.

**Verification:** `npx jest __tests__/MicroTools.test.ts --runInBand` and regression `npx jest __tests__/Playbook.test.ts __tests__/CounterfactualPlanner.test.ts --runInBand`. Full Android build remains `cd android && ./gradlew assembleDebug`.

**Module 7 progress:** 2/6 complete. Points 3–6 remain untouched.


## Module 7.3 — Personal Causal World Graph
Added `src/lib/causalGraph.ts` and `__tests__/CausalGraph.test.ts`. The graph persists versioned nodes and enabled Cause → Effect edges in `amitai:causal-graph:v1` (AsyncStorage through the existing mission runtime). Default chain: `exam_form → deadline → required_pdf → calendar_event → telegram_alert`. Notice/invoice extraction updates the exam-form fact and, when present, the deadline fact; changes propagate `needs_check` nodes with source version and effect metadata. Existing approved calendar/task mission steps remain responsible for creating reminders; a successful calendar action updates/completes its graph node and queues the downstream Telegram-alert effect as `needs_check`.

The graph is bounded (240 nodes / 480 edges), cycle-safe (64-node propagation cap), validates persisted JSON, avoids re-propagating identical facts, and increments versions when facts change. It never sends Telegram messages or creates external events on its own: pending effects are records for existing opt-in handlers, preserving user approval and Telegram allow-send settings. No UI files or native dependencies changed.

**Verification:** `npx jest __tests__/CausalGraph.test.ts --runInBand`; regressions: `npx jest __tests__/MicroTools.test.ts __tests__/CounterfactualPlanner.test.ts --runInBand`. Android build: `cd android && ./gradlew assembleDebug`.

**Module 7 progress:** 3/6 complete. Points 4–6 remain untouched.


## Module 7 · Point 4 — Idle Nightly Consolidation

- Runs only when the existing device gate reports both `charging=true` and `idle=true`; high-load foreground apps, low battery and low-memory pauses remain authoritative.
- Executes at most once per local calendar day, with a persisted completion marker and best-effort bounded steps.
- Deduplicates persisted native web-agent mission logs and compact mission episodes, prunes expired negative-memory entries, silently refreshes SHA-256 website watcher baselines, and pre-stages tomorrow's current-affairs headline candidates.
- Watcher baseline refresh is deliberately silent: it never sends notifications/Telegram messages and never invokes auto-refresh missions. Morning pre-stage only caches up to 30 headlines; it does not call the model, write Drive, send Telegram, or mark stories as seen.
- No UI, Room, WorkManager, new service, or heavy dependency added. Telemetry uses `[JarvisSovereign]`.
- Coverage: once-per-day guard, cleanup ordering, best-effort failure handling, and charging+idle-only trigger.

## Module 7 · Point 5 — Adversarial Red-Team Critic Verifier

- Added `src/lib/redTeamCritic.ts`, a bounded, deterministic local critic that checks mission status, route/follow-up evidence, file-integrity evidence, SHA-256 shape, APK confirmation details, and failure language in calendar/task/study outputs.
- Runs in the existing mission `onFinish` hook before the final checkpoint is persisted and before the episode is recorded. The report is stored in `completedOutputs.redTeamCritic` and included in the final mission result.
- Unsupported outcomes are downgraded from unconditional `SUCCESS` to `COMPLETED — REVIEW REQUIRED`; critical evidence failures become `NOT_VERIFIED`. It never retries, clicks, downloads, installs, sends messages, or performs any other action.
- This point is deliberately offline and deterministic: it does not make a second LLM/API call, consume Gemini quota, or pretend that a model's opinion is independent proof. It adversarially checks the actual checkpoint evidence available to the app.
- Coverage: verified path, missing integrity evidence, malformed hash, failed/paused status, failed follow-up action, APK confirmation guard, and bounded report formatting (`__tests__/RedTeamCritic.test.ts`).
- No UI files or existing safety gates changed.

**Module 7 progress:** 5/6 complete. Point 6 remains.


## Module 7 · Point 6 — Speculative Intent Pre-Warming & Zero-Trust Ephemeral Web Context

- Added `src/lib/intentPrewarm.ts`: a local, deterministic intent predictor (`download`, `study`, `notice`, `book`, `research`) that prepares routing context before the existing mission steps. It never launches a fetch, click, download, install, or external action.
- Added exact-host allow-list validation for any future speculative web warm-up; wildcard and substring host matches are rejected. The current point does not perform speculative network requests.
- Web-agent text may be staged only in a bounded in-memory context (12 missions max, 6,000 chars, 90-second TTL), bound to the exact source host and consumed once. Marked `untrusted`; markup, controls and obvious instruction-injection lines are removed. Nothing is written to AsyncStorage, logs, episodes, or model prompts.
- The existing deterministic file router receives the short-lived evidence excerpt; APK confirmation, file integrity, user-typed URL behavior, and all existing action gates remain unchanged. Context is cleared after routing.
- Added `__tests__/IntentPrewarm.test.ts` for prediction-only behavior, exact-host approval, sanitization, expiry, host binding and one-shot consumption. No UI, native module, dependency, Room, WorkManager, or service changed.

**Module 7 progress (see the v131 corrections below for what was actually missing):** 6/6 points. Run `npx jest __tests__/IntentPrewarm.test.ts __tests__/RedTeamCritic.test.ts __tests__/CausalGraph.test.ts __tests__/MicroTools.test.ts __tests__/CounterfactualPlanner.test.ts --runInBand` and `cd android && ./gradlew assembleDebug` in the project environment before release.

## Module 7 · v131 audit fixes (approved by the owner item by item)

Decisions taken: cookie wipe after every task = YES; raw page text in checkpoints = left as is; voice pre-warm = KEY ONLY (no Shizuku); nightly watcher baseline = left as is.

- **Zero-trust wipe (7.6, was missing):** new `EphemeralSession.kt`. Cookies, DOM storage and WebView cache are wiped at the end of every web task and before the next one starts. Exceptions, on purpose: a result of `NeedsApkConfirmation` (the approved APK download reuses the page cookies and wipes when it finishes) and `NeedsUserInput` (the user is solving a CAPTCHA/login; the resumed task keeps that session once). If the user never confirms an APK, the next task's start-wipe removes the cookies, so that late approved download may fail and must be re-run from the page.
- **Pre-warm (7.6):** `prewarmRealtimeKey()` loads the persisted (key, model) cooldown state when the first live input transcript arrives (`GeminiLiveSessionManager.handlePayload`, read-only check, 5 s throttle, never throws). No socket, no request, no Shizuku.
- **Ephemeral context:** fallback evidence is now sanitized too (fail-closed), expired entries are swept on staging, entries are cleared when any mission finishes (failed/paused/cancelled included), sanitizer input is bounded. Intent regex uses whole words (no more "profile" -> file) and `notice` is checked before `download`.
- **Micro-tools (7.2):** the 90-day expiry now works (stored `updatedAt` is kept; model-authored JSON can no longer set timestamps or hits). `text`/`aria` rules must be short plain labels (no instruction words, no `javascript:`/`data:` schemes). The stored domain is always the host actually visited, never one the model names.
- **Red-team critic (7.5):** the mission engine saves the checkpoint again after `onFinish`, so `completedOutputs.redTeamCritic` survives a restart.
- **Not changed, by decision:** raw `fetchUrl.text` still lands in the checkpoint (so "memory-only" in the 7.6 note above applies to the staged copy only); nightly watcher-baseline refresh still overwrites the hash; the critic stays offline/deterministic; causal-graph `needs_check` effects still have no consumer.
- **Verification:** pure logic (`intentPrewarm.ts`, `microTools.ts`) was executed with Node; Jest, tsc and Gradle were NOT run (no `node_modules` / Android SDK here). Run `npx jest __tests__/IntentPrewarm.test.ts __tests__/MicroTools.test.ts __tests__/MissionDag.test.ts --runInBand` and `cd android && ./gradlew testDebugUnitTest assembleDebug`.

### v131b - nightly watcher baseline no longer swallows changes
`refreshWatcherBaselines` compares first. A watcher whose page (hash or links) already differs from its last real check is left untouched (`held`), so the normal check alerts as usual through the existing notification / Telegram hooks; only unchanged or never-checked watchers get their baseline refreshed. No new message path was added. Test: `npx jest __tests__/SovereignGhost.test.ts -t "nightly"`.

### v133 - storage hygiene + causal-graph consumer (owner approved)
**Storage (page text stays 20,000 chars, but phone storage no longer grows):**
- The page text is stored ONCE (`fetchUrl` / `shizukuFallback` output). `intentRoute` no longer repeats it; the notice step and the episode digest read it from the fetch output. About half the checkpoint size, no information lost.
- `pruneCheckpoints` removes FINISHED checkpoints (done / failed / cancelled) older than 7 days or beyond the newest 15. Running and paused missions are never touched. Runs after every mission and in the nightly consolidation (`checkpointsRemoved` in the `[JarvisSovereign] Nightly` log). Episode records (700-char digest, newest 200) stay, so "pichli PDF mein kya tha?" still works. A failed mission older than 7 days can no longer be resumed.

**Causal-graph consumer (deadline changes now do something):**
- When the deadline of the SAME notice moves, `calendarAdd` MOVES the reminder Jarvis created earlier (event id kept in the new `calendar_link` graph node, which has no outgoing edges so propagation cannot overwrite it) instead of adding a duplicate. If the user deleted the event, a new one is created. Only events Jarvis itself created are ever edited.
- `telegram_alert` is sent only for a real change of a known deadline (old -> new, calendar result, source URL), never on the first sighting, once per change, and only through the existing gate (Settings Telegram + allow-send). If it cannot send, the mission result says so ("Telegram alert not sent ...").
- `required_pdf` effects are still records only. The graph tracks one notice at a time (a different notice replaces it).
- Verified in Node: pruning rules, and that the critic report added in `onFinish` is persisted. NOT run: Jest, tsc, Gradle. Run `npx jest __tests__/CausalConsumer.test.ts __tests__/SovereignJarvis.test.ts __tests__/NightlyConsolidation.test.ts --runInBand`.
