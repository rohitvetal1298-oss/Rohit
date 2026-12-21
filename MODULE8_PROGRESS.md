# MODULE 8 PROGRESS — YouTube Studio (integrated into AmitAI v142)

Master specification: `docs/MODULE_8_SPEC.md` (carried forward from the uploaded v142 archive).
Source prompts: `MODULE_8_SPLIT_PARTS (1).md` supplied with the task. All six parts are integrated in this repository in one pass; the original v142 application files were not edited.

## Part 1 — Foundation [DONE / inherited]
- [x] `src/lib/ytStudio/ytGuard.ts` — fail-closed AsyncStorage kill-switch and injectable cloud sync.
- [x] `src/lib/ytStudio/ytLearning.ts` — bounded self-learning store.
- [x] `src/lib/ytStudio/topicScout.ts` — Trends / YouTube suggest / Wikipedia scout, paradox filter, grounding, SHA-256 dedupe.
- [x] `__tests__/ytGuard.test.ts`, `__tests__/ytLearning.test.ts`, `__tests__/ytTopicScout.test.ts` — inherited 24 tests.

## Part 2 — Script engine + critic [IMPLEMENTED]
- [x] `src/lib/ytStudio/prompts.json` — shared writer and critic prompts.
- [x] `src/lib/ytStudio/scriptGen.ts` — background lane key rotation, learning injection, storyboard schema validation, style lock and 30 KB limit.
- [x] `src/lib/ytStudio/ytCritic.ts` — separate healthy key/model pair, 70% reveal threshold helper, adversarial verdict, up to two repair attempts.
- [x] `__tests__/ytScriptGen.test.ts`, `__tests__/ytCritic.test.ts`.

## Part 3 — GitHub bridge + phone orchestration + analytics reader [IMPLEMENTED]
- [x] `src/lib/ytStudio/githubBridge.ts` — Keystore-only PAT config, dispatch, 30 KB guard, 204/401/403 handling, display-title run matching, yt-state reader and pause-variable sync.
- [x] `src/lib/ytStudio/notify.ts` — uses the existing Telegram Saved Messages send path (`sendText('me', ...)`); no phone-side Bot API client.
- [x] `src/lib/ytStudio/analyticsLoop.ts` — reads cloud analytics/learning JSON and merges the phone learning store; does not call YouTube APIs.
- [x] `src/lib/ytStudio/index.ts` — one-shot scout → writer → critic → dispatch → notify orchestration.
- [x] `__tests__/ytGithubBridge.test.ts`, `__tests__/ytAnalyticsLoop.test.ts`, `__tests__/ytStudioIndex.test.ts`.

## Part 4 — Cloud renderer + dry-run [IMPLEMENTED]
- [x] `scripts/requirements-yt.txt`, `scripts/yt_common.py`, `scripts/yt_timing.py`, `scripts/yt_ass.py`, `scripts/yt_visuals.py`, `scripts/render_short.py`.
- [x] `tests/fixtures/sample_storyboard.json` — 14 scenes, Devanagari narration and HUD.
- [x] `tests/test_yt_ass.py`, `tests/test_yt_timing.py`.
- [x] Edge TTS primary/fallback, word/sentence/ffprobe timing fallback, single ASS captions + HUD, Pollinations → Pexels → gradient, Ken Burns, xfade, optional BGM and dry-run modes.

## Part 5 — Upload, cap, analytics and workflows [IMPLEMENTED]
- [x] `scripts/yt_upload.py` — OAuth refresh, scope checks, IST 18:00/20:30 slot picker, channel + state cap, private-first resumable upload and synthetic-media disclosure.
- [x] `scripts/yt_analytics.py` — upload-playlist sync, h24/h48 checkpoints, learning feedback and daily Telegram summary.
- [x] `scripts/yt_state.py`, `scripts/bootstrap_state.sh`.
- [x] `.github/workflows/render_short.yml`, `.github/workflows/yt_analytics.yml`.
- [x] `scripts/get_refresh_token.py`.
- [x] `tests/test_yt_upload.py`.

## Part 6 — Setup, optional autopilot and audit [IMPLEMENTED; cloud execution pending]
- [x] `docs/YT_STUDIO_SETUP.md` — Google Cloud, OAuth In production, secrets, PAT permissions, yt-state setup, dry-run and limits.
- [x] `.github/workflows/yt_autopilot.yml`, `scripts/cloud_storyboard.py` — opt-in only (`YT_AUTOPILOT=true`), shared prompt file and second-key critic gate.
- [x] Original v142 archive comparison: 582 original files checked; 1 existing file changed (`MODULE8_PROGRESS.md` only), 0 missing, and 581 original files unchanged. New Module 8 implementation files were added. No `.tsx`, `theme.ts`, `VoiceHud.tsx`, `telegram.ts`, `learning.ts`, `keyPool.ts`, `redTeamCritic.ts`, `sovereignTick.ts`, or existing APK workflow was modified.
- [x] Secret scan by source inspection: no literal PAT, OAuth refresh token, client secret or Gemini key added. `gh_pat` is written/read only through `NativeModules.AmitVoice.saveSecureJson/loadSecureJson`; dispatch counter is the only new AsyncStorage item.
- [x] `status.containsSyntheticMedia` verified as a writable `videos.insert` field against the current YouTube Data API Video resource. See `docs/YT_STUDIO_SETUP.md`.

## Verification actually performed in this environment
- [x] `python3 -m py_compile scripts/*.py` — passed.
- [x] `python3 -m pytest -q tests` — **5 passed**.
- [x] YAML parse of all three new workflows — **3 passed**.
- [x] `python scripts/render_short.py --dry-run --offline-images --offline-voice --storyboard tests/fixtures/sample_storyboard.json` — **7/7 PASS**: libass, Devanagari font, ASS file, FFmpeg assembly, duration, resolution, HUD frame check.
- [x] TypeScript syntax transpilation of the six new `.ts` modules — passed (syntax only; not a full type-check).
- [ ] `npm ci` — timed out in this environment while fetching dependencies. The partial `node_modules` tree is not trusted.
- [ ] `npx tsc --noEmit` — could not run successfully because the timed-out install left required React Native / Jest type packages missing (`@react-native/typescript-config`, `@types/jest`, etc.).
- [ ] `npx jest --runInBand` — timed out; Jest suite is not claimed as passed.
- [ ] Live GitHub Actions, OAuth scopes, YouTube upload, Analytics API and Telegram Bot API were not run; configure secrets and test on the target repository before production.

## Important current-policy correction
The older v133 prompt says unaudited API uploads are locked private. Google's YouTube API revision history dated 2026-11-02 says that restriction was reversed. This implementation still uses private-first scheduling as a conservative review choice; do not describe the old restriction as current policy.

## Known limits / next verification
- GitHub cron may run late; public repository schedules may pause after 60 days of inactivity.
- Pollinations is unreliable; Pexels and gradient fallbacks are included.
- Fact-checking is grounded in the Wikipedia extract, not comprehensive live research.
- The full TypeScript type-check and Jest suite still need a network-enabled machine with `npm ci` completed.
- Verify GitHub PAT permissions, create `yt-state`, configure the listed secrets/variables, then run one private test upload before enabling autopilot.

**STATUS: ALL SIX PARTS INTEGRATED. Automated Python/dry-run checks pass. Full TypeScript/Jest and live cloud verification remain pending.**
