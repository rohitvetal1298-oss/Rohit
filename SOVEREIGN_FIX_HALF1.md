# Sovereign audit fixes — Half 1 (v141)

Fixed
1. Module 7.5 Red-Team Critic is now a REAL second-pass Gemini audit (`src/lib/redTeamModelAudit.ts`, wired in `missionRuntime.ts` onFinish).
   - Runs only for high-stakes results (APK, deadline, exam/legal/notice file, suspect page, redirect to another host, duplicate file).
   - Uses a different (key, model) pair than the work (ladder[1..] first; same model only with a different key).
   - Asks: "Find any missing date, fake redirect, contradiction, or corrupted data."
   - Model can only add findings / downgrade; never upgrades. Any error/timeout/bad JSON -> local verdict stands (`modelAudit.status`).
2. Module 3 adaptive routing now works in the MAIN web agent: ladder is `ladderFor(settings,'webagent')` (fastest reliable first),
   Kotlin returns per-model `calls` [{model, ok, ms}] (GeminiLadder/PairCooldowns -> AutonomousWebAgent -> AmitWebAgentModule),
   JS records them with `noteModelCall(..., 'webagent', ...)` (learning.ts / routeStats).
3. Module 5 pre-flight HEAD now also runs in plain `autonomous_web_task` (dead link / duplicate URL / direct file / suspect page)
   before any WebView starts. Mission runtime passes `preflight_done` so a URL is probed only once. New optional `force` argument.

Files changed: src/lib/redTeamCritic.ts, src/lib/redTeamModelAudit.ts (new), src/lib/missionRuntime.ts, src/lib/webAgentTools.ts,
android/.../webagent/{GeminiLadder,AutonomousWebAgent,AmitWebAgentModule}.kt, __tests__/RedTeamModelAudit.test.ts (new), __tests__/WebAgentTools.test.ts.
No UI file touched.

# Half 2 (v142)

Fixed
4. Everyday `autonomous_web_task` (voice "ye site kholo") now runs through the DAG mission (`shouldRouteViaMission` in agentTools.ts).
   IMAGE tasks, `direct:true` and bad URLs stay on the plain agent. A key/data/page-text result is now read out in full by `formatMissionResult`.
5. Reactive intake: the flags could never be switched on (nothing wrote them). Now `share` is ON by default (the user sent the link),
   `notification` / `telegram` stay opt-in via the new voice tool `set_mission_intake`. Kotlin link filter accepts `www.` links too
   (`AssistantBus.LINK_RE`), and `www.` links become https:// missions.
6. 9 test suites that already failed in the uploaded zip are green (stale mocks/expectations only; no product code changed for them):
   CausalConsumer, geminiLiveSetup, GeminiLiveSessionManager, TalkAi, TalkAiGptResponse, AutomationTools, Puter, SettingsProviders, VoiceLoop.

Checked, no change needed
- docsum/keyScheduler: with the shared bridge a 429/503 already rests only the (key, model) pair in keyMatrix; the local key-level rest is only
  for DAILY quota or when no bridge is given. What stays in keyScheduler is rpm/tpm/rpd PACING, which keyMatrix does not do.
- Drift repair: `executePlaybookTool` already passes `geminiMarkPicker`, so the one-element vision pick for the single broken step is automatic.

Not done (needs a phone / Gradle)
- Kotlin web agent calling AutomationManager directly (the JS mission does the handoff via nativeHandoff.ts).
- Kotlin unit tests for AutomationManager. `./gradlew assembleDebug` was NOT run.

Result: `npm test` -> 98 suites, 993 tests, all passing.
