# MODULE 8 (FINAL, v133-VERIFIED): Jarvis Autonomous YouTube Studio — "Delayed-Reveal Suspense Shorts" + GitHub Cloud Bridge

## 0. VERIFIED CODEBASE FACTS (audited against the v133 zip — trust these over any older assumption)

- Repo root inside the zip is `AmitAI-main-keyrotation/` (`package.json`: name `com.amit.ai`, version `4.7.8`). Refer to it as **AmitAI v133**, never `v111`.
- `LANE_BACKGROUND` lives in **`src/lib/laneScheduler.ts`**, NOT `keyPool.ts`. Import it from `laneScheduler`.
- `keyPool.ts` really exports: `pickKey(keys, model, tried, lane)`, `keysFor(settings)`, `markGood`, `reportKeyOutcome`, `markLimited`, `nextLadderModel`, `ladderFor`, `backgroundAdmit`, `laneAdmitter`, `readyCount`, `markPairCooldown`, `keyStates`. Use these for the 38-key swarm.
- The LLM call helper is `generate(GenInput)` in **`src/lib/docsum/geminiNative.ts`** (`{key, model, system?, parts, maxOutputTokens, temperature?, timeoutMs?}` → `{text, finishReason, blocked?}`). It has NO tools param, so Google-Search grounding is NOT available through it. Do not assume it.
- **`preFlightRecon` is NOT a function.** It is only a mission-DAG node id inside `missionRuntime.ts`. The real URL probe is `probeUrl()` in `src/lib/preflight.ts`. For RSS/trends/suggest/Wikipedia use plain `fetch` with timeout.
- **`sovereign_paused` does NOT exist anywhere in v133.** This module must CREATE it (see §1).
- `redTeamCritic.ts` is a **pure, local, mission-checkpoint verifier with no LLM call**. It cannot judge scripts. The No-Spoiler/Fact critic is therefore a NEW file (`ytCritic.ts`) that borrows only the *pattern* (bounded, verdict + issues).
- `learning.ts` has NO `avoidList`. Exports are feedback/route-telemetry/habits. Do not modify it; create a separate YouTube learning store (see §7).
- `telegram.ts` is an **MTProto user-session client** (not the Bot API). There is no Bot-API sender on the phone. Phone-side notifications must go through the existing `prepareTelegramSend` / `sendText` approval flow or whatever `telegramRelay.ts` already uses to reply to Saved Messages. Read `telegramRelay.ts` first and reuse its non-interactive reply path; do NOT invent a Bot API client on the phone. Cloud-side workflows DO use the Bot API (`TG_BOT_TOKEN`).
- **Keystore wrapper exists**: `NativeModules.AmitVoice.saveSecureJson(key, value)` / `loadSecureJson(key)` (Kotlin `AmitVoiceModule.kt` ~L1005/1017, AES-GCM in AndroidKeyStore). `telegram.ts` keeps its `native` const private, so the new bridge must read `NativeModules.AmitVoice` itself. The GitHub PAT goes ONLY there (key `amitai:github:v1`), never in plain AsyncStorage. If the native method is missing, refuse to store the PAT and log `[JarvisYT] secure storage unavailable`.
- `sha256(message): string` is exported from `src/lib/sha256.ts`.
- Existing workflow: only `.github/workflows/build-apk.yml`. `scripts/` has `convert-piper-model.py`, `fetch-tts.sh`. `assets/` has NO audio, so `assets/audio/bgm_suspense.mp3` is absent (BGM must stay optional).
- **Name collision:** `src/lib/youtube.ts`, `youtubeCore.ts`, `youtubeTools.ts` already exist. Do NOT create `src/lib/youtube/`. Use **`src/lib/ytStudio/`** for all new TypeScript.
- The zip has no `node_modules`. Run `npm ci` before `npx tsc --noEmit` and `npx jest`.

## 1. STRICT GUARDRAILS

- **ZERO UI changes.** Do NOT touch `VoiceMode.tsx`, `theme.ts`, `TalkAiDashboard.tsx`, `VoiceHud.tsx`, the circular "प्रथम" UI, or any `*.tsx`. Control surface = Telegram + existing agent tools only.
- No new heavy native frameworks (no Room/KSP/WorkManager). No new Kotlin unless unavoidable (it should not be).
- **Zero on-device rendering** (Moto G45, 4 GB). No FFmpeg/TTS/image work on the phone. The phone only builds storyboards (<30 KB JSON), dispatches, and reads results.
- **Phone is NOT the scheduler.** Android kills the app, so all time-based work (daily pipeline trigger, analytics) runs on GitHub Actions `cron`. The phone is an optional on-demand generator/dashboard.
- **OAuth/YouTube secrets live ONLY in GitHub Secrets.** The phone never holds YouTube credentials.
- **Global kill-switch (two layers):**
  - Phone: new `src/lib/ytStudio/ytGuard.ts` exports `isPaused()` / `setPaused(bool)` over AsyncStorage key **`sovereign_paused`** (stored as the string `"true"`). Every phone-side job (scout, script, critic, dispatch, analytics sync) calls `isPaused()` first and aborts with `[JarvisYT] paused, skipping`.
  - Cloud: every workflow's first step reads repo Actions variable **`YT_PAUSED`**; if `true`, exit 0 immediately. `setPaused()` also best-effort PATCHes `YT_PAUSED` through the GitHub API (needs PAT "Variables: read/write"; if the PAT lacks it, log a warning and continue).
- **Policy safety:** original storytelling (never copy source text), cuts every 3–5 s, **max 2 uploads per IST day**, `status.containsSyntheticMedia = true`, `status.selfDeclaredMadeForKids = false`. Vary voices, structures and topics (YouTube "inauthentic / mass-produced content" policy risk: do not ship an identical template every time).
- All logs tagged `[JarvisYT]`.

## 2. ONE-TIME YOUTUBE / GOOGLE SETUP (document in `docs/YT_STUDIO_SETUP.md`; do not skip)

1. Google Cloud project → enable **YouTube Data API v3** and **YouTube Analytics API**.
2. OAuth consent screen → set publishing status to **"In production"** (NOT "Testing": Testing-mode refresh tokens expire in 7 days and would silently kill the pipeline).
3. Generate ONE refresh token with all three scopes together:
   - `https://www.googleapis.com/auth/youtube.upload`
   - `https://www.googleapis.com/auth/youtube.readonly`
   - `https://www.googleapis.com/auth/yt-analytics.readonly`
   Include a `scripts/get_refresh_token.py` helper (local OAuth installed-app flow, `access_type=offline`, `prompt=consent`). A token missing any scope must make the analytics job log `[JarvisYT] token missing scope: <name>`.
4. **API audit warning:** videos uploaded through an API project that has not passed Google's YouTube API Services compliance audit are locked to **private**. Until the audit is approved, scheduled public publishing will NOT work. The dry-run/first uploads must be treated as private. Put the audit-request link and this warning in the setup doc and in the first Telegram message.
5. Scheduling rule: YouTube only honours `status.publishAt` when `status.privacyStatus == "private"`. The uploader must send `privacyStatus: "private"` together with `publishAt` (RFC 3339 UTC). IST 18:00 = 12:30 UTC, IST 20:30 = 15:00 UTC.
6. Verify in current YouTube docs that `status.containsSyntheticMedia` exists on `videos.insert`; if the field name differs, use the documented one and note it in the setup doc.

## 3. SHARED STATE ON AN ORPHAN BRANCH (`yt-state`)

GitHub runners are ephemeral, so persistent cloud state lives in files on an orphan branch `yt-state`, written by workflows via `GITHUB_TOKEN` (workflow `permissions: contents: write`) with `concurrency: group: yt-state` (serialize writers). Files:

- `used_topics.json` (SHA-256 topic fingerprints, shared with the phone's `usedTopics.json` logic)
- `uploads_log.json` (jobId, videoId, title, topic fingerprint, publishAt, hookStyle)
- `analytics.json` (per-videoId checkpoints: `h24`, `h48` with views/likes/comments/avgViewDuration/retention%)
- `learning_feedback.json` (avoid-list hook styles, follow-up queue)
- `queue/` (pending storyboards, only for the autopilot path in §6)

The phone reads these through `GET /repos/{o}/{r}/contents/{path}?ref=yt-state` (PAT needs **Contents: read**). Fine-grained PAT permissions overall: **Actions: read & write**, **Contents: read**, **Variables: read & write** (optional, for kill-switch sync), repo-scoped to this one repo only.

## 4. PHONE-SIDE TYPESCRIPT (`src/lib/ytStudio/`)

All files: pure logic separated from I/O so jest can test them; every I/O entry point starts with `isPaused()`.

### 4.1 `topicScout.ts` — Paradox Story Scout
- Niche: Hindi Shorts on Mystery, Unsolved History, Military Mind-Games, Science Secrets.
- Sources via plain `fetch` (8 s timeout, no key): Google Trends RSS, YouTube suggest endpoint, Hindi/English Wikipedia "On this day"/featured feeds.
- Keep only **Paradox Stories**: a feared/genius/ruthless figure did something that looks stupid or impossible at first, with a real explanation.
- **Grounding (anti-hallucination):** for each candidate, fetch the Wikipedia REST summary (`/api/rest_v1/page/summary/{title}`, hi then en). A topic with no grounding extract is rejected. The extract (<=1,500 chars) is passed to `scriptGen` and `ytCritic`.
- Dedupe: persist `usedTopics.json` (AsyncStorage + mirror to `yt-state/used_topics.json` when the bridge is configured). Fingerprint = `sha256(normalize(entity + '|' + core_action))`. Never reuse.

### 4.2 `scriptGen.ts` — 5-Beat Delayed-Reveal Engine
- Use `generate()` from `docsum/geminiNative.ts`, keys from `keysFor(settings)`, `pickKey(keys, model, tried, LANE_BACKGROUND)` (import `LANE_BACKGROUND` from `laneScheduler`), and `backgroundAdmit`/`reportKeyOutcome`/`nextLadderModel` for rotation. Record the `(key, model)` pair used so the critic can pick a different one.
- Output: compact JSON storyboard, **12–16 scenes, each 3–5 s, total 45–60 s** (never fewer than 12; a scene longer than 5 s must be split).
- Beats (timing is a guide; the 70% rule is enforced by the critic):
  1. **0–4 s Shocking Paradox Hook:** open on the bizarre action, ZERO explanation.
  2. **4–18 s Escalating Confusion:** 2–3 strange actions ("Ye kya pagalpan hai?"). Attach **HUD badges** such as `ARMY: 1,50,000`, `GATES: OPEN`, `ARROWS: 0`.
  3. **18–35 s Danger / Genius Aura:** show how feared/brilliant he was, deepening the contradiction.
  4. **35–50 s Silent Tension Climax:** peak standoff, answer still withheld.
  5. **50–60 s Delayed Reveal + Punchline:** the twist appears ONLY here; end with a one-line psychological takeaway.
- **Visual style lock** appended to every `imagePrompt`: `low-poly 3D historical/sci-fi world with expressive 2D paper-cutout cartoon characters, bold dark outlines, dramatic lighting, vertical 9:16, no text`.
- Storyboard schema (keep serialized size <30 KB):
  ```json
  {"job_id":"yt-20261220-1","fingerprint":"<sha256>","caption_mode":"devanagari",
   "title":"<60 chars","description":"","tags":[],"hashtags":[],
   "hook_style":"<short label>","publish_slot":"18:00|20:30",
   "scenes":[{"i":1,"beat":1,"dur":3.5,"narration":"…","image_prompt":"…",
              "hud":[{"text":"ARMY: 1,50,000","from":0.5,"to":3.5}]}]}
  ```
- SEO: high-CTR title (<60 chars), description, tags, hashtags, `caption_mode` = `devanagari` or `hinglish`.
- Follow-up use of the avoid-list: before prompting, load `ytLearning` avoid hook styles and inject "do not open with: …".

### 4.3 `ytCritic.ts` — Adversarial No-Spoiler + Fact Gate
New file (NOT `redTeamCritic.ts`). Runs a second `generate()` pass on a **different healthy `(key, model)` pair** than the writer (pass the writer's pair in `tried`). Strict JSON verdict `{pass, failed_checks[], fixes[]}`. Checks:
1. **Spoiler:** the real reason/twist must not be revealed before **70%** of cumulative narration time.
2. **Hook:** 0–3 s punchy enough to stop a scroll.
3. **Policy:** no misleading claims, no copied/copyrighted text, no real-person defamation, no graphic gore.
4. **Fact-check (History/Science):** every checkable claim (names, dates, numbers, causal claim) must be supported by the grounding extract from the scout; unsupported numbers must be softened ("लगभग") or removed; invented quotes are an automatic fail. The critic must list each unsupported claim.
5. **Structure:** 12–16 scenes, each 3–5 s, total 45–60 s, ≤30 KB, style lock present.
Any fail → regenerate with `fixes` fed back, **max 2 retries**, then drop the topic and log `[JarvisYT] critic rejected after retries`. Dispatch is impossible without a recorded pass (`criticPassed` flag in the payload meta, re-verified by `render_short.py`).

### 4.4 `githubBridge.ts` — Cloud Bridge
- Config (all four in ONE Keystore JSON via `NativeModules.AmitVoice.saveSecureJson('amitai:github:v1', …)`): `gh_owner`, `gh_repo`, `gh_pat`, `gh_workflow` (default `render_short.yml`). Export `saveGithubConfig`, `loadGithubConfig`, `clearGithubConfig`.
- `dispatchRenderJob(storyboard)`: abort if paused; minify and trim redundant fields; hard-fail above **30 KB** (GitHub's 65 KB limit applies to all inputs together). `POST https://api.github.com/repos/{owner}/{repo}/actions/workflows/{workflow}/dispatches` with headers `Authorization: Bearer {pat}`, `Accept: application/vnd.github+json`, `X-GitHub-Api-Version: 2022-11-28`, body `{"ref":"main","inputs":{"job_id":"…","storyboard":"<minified json string>"}}`. `204` = success. On `401`/`403` log `[JarvisYT] GitHub token invalid or missing Actions write permission` and return `{ok:false}` (never throw). Also enforce a local 2/day counter as a courtesy (the real cap is cloud-side, §5.6).
- `getLatestRenderStatus(jobId)`: `workflow_dispatch` returns no run id, so match the run by **`display_title === "render-<job_id>"`** via `GET …/actions/workflows/{workflow}/runs?event=workflow_dispatch&per_page=10`. Never use blind `per_page=1`. Notify via the existing Telegram phone path (see §0) on success/failure.

### 4.5 `analyticsLoop.ts` (phone = reader only)
Reads `yt-state/analytics.json` and `learning_feedback.json` through the bridge, merges into the phone's `ytLearning` store (§7), and posts the daily summary. It NEVER calls YouTube APIs and never sees OAuth credentials.

## 5. CLOUD WORKFLOWS

### 5.1 `.github/workflows/render_short.yml`
```yaml
name: render-short
run-name: render-${{ inputs.job_id }}
on:
  workflow_dispatch:
    inputs:
      job_id:     { description: "unique job id", required: true, type: string }
      storyboard: { description: "minified storyboard JSON", required: true, type: string }
permissions: { contents: write }
concurrency: { group: yt-state, cancel-in-progress: false }
jobs:
  render:
    runs-on: ubuntu-latest
    timeout-minutes: 30
    env:
      STORYBOARD_JSON: ${{ inputs.storyboard }}   # env var, NEVER interpolated inside a run: script
      JOB_ID: ${{ inputs.job_id }}
      YT_PAUSED: ${{ vars.YT_PAUSED }}
      YT_CLIENT_ID: ${{ secrets.YT_CLIENT_ID }}
      YT_CLIENT_SECRET: ${{ secrets.YT_CLIENT_SECRET }}
      YT_REFRESH_TOKEN: ${{ secrets.YT_REFRESH_TOKEN }}
      PEXELS_API_KEY: ${{ secrets.PEXELS_API_KEY }}
      TG_BOT_TOKEN: ${{ secrets.TG_BOT_TOKEN }}
      TG_CHAT_ID: ${{ secrets.TG_CHAT_ID }}
```
Steps: exit 0 if `YT_PAUSED == 'true'` → checkout → `sudo apt-get update && sudo apt-get install -y ffmpeg fonts-noto-core` → `pip install edge-tts requests google-api-python-client google-auth` → `python scripts/render_short.py` (reads `os.environ["STORYBOARD_JSON"]`, parses with `json.loads`; no shell interpolation anywhere) → `if: always()` cleanup of `work/` and `out/` → commit state files to `yt-state`.

### 5.2 `scripts/render_short.py`
1. **Pre-flight:** verify `criticPassed`, scene count 12–16, each `dur` 3–5 s. Verify ffmpeg has libass (`ffmpeg -filters | grep -w ass`) and `fc-list :lang=hi` finds "Noto Sans Devanagari".
2. **Voice + timing:** `edge-tts` `hi-IN-MadhurNeural`, rate `+5%`, per-scene or whole-script with exponential-backoff retry (e.g. 2/4/8 s, 4 tries), then fallback to `hi-IN-SwaraNeural`. **Word timing fallback chain:** (a) `WordBoundary` events if the voice emits them; (b) otherwise `SentenceBoundary` events, splitting each sentence's time across its words proportionally to character length; (c) otherwise measure `voice.mp3` with `ffprobe` and distribute evenly. Never fail the render because word timestamps are missing. Write `voice.mp3`.
3. **Captions + HUD in ONE `.ass` file (no `drawtext`):**
   - Style `Cap`: bold, Noto Sans Devanagari, 1-word pop (yellow active word / white), Alignment 2, `MarginV=140`.
   - Style `Hud`: Alignment 8 (top-center), `BorderStyle=3` (opaque dark pill box), semi-transparent black back colour, white bold text; each `hud` badge becomes a `Dialogue` with the scene-relative `from/to` converted to absolute timeline times. Libass handles Devanagari shaping, so Hindi badges work.
4. **Visuals:** per scene `1080x1920` image from Pollinations (3 tries, new `seed` each try, 2–4 s delay between tries, 40 s timeout). Fallback 1: Pexels (only if `PEXELS_API_KEY`). Fallback 2: moody dark gradient canvas generated by ffmpeg `gradients`/PIL so the render never breaks. Log which fallback was used per scene.
5. **FFmpeg edit:** `zoompan` Ken Burns with alternating zoom-in/pan directions, 0.2–0.3 s `xfade` transitions, cuts every 3–5 s (never static), `ass=` filter with `fontsdir=/usr/share/fonts/truetype/noto`, mix BGM from `assets/audio/bgm_suspense.mp3` at `-20dB` only if the file exists (else skip). Output `out/final_short.mp4` (H.264, AAC, 1080x1920, ≤60 s).
6. **2/day cap (cloud, source of truth):** before uploading, compute the target publish date in IST, then query the channel (`playlistItems.list` on the uploads playlist + `videos.list` with `part=status,snippet`) and count videos whose `publishAt` or `publishedAt` falls on that IST date, plus rows in `uploads_log.json`. If count ≥ 2, move to the next free slot (18:00 / 20:30 IST) on the next day with free capacity; never exceed 2 per IST day.
7. **Upload:** `videos.insert` with `status: {privacyStatus: "private", publishAt: <UTC RFC3339>, containsSyntheticMedia: true, selfDeclaredMadeForKids: false}`, `snippet` from the storyboard SEO package. Resumable upload with retry.
8. **Notify:** Telegram Bot API (`TG_BOT_TOKEN`, `TG_CHAT_ID`, both optional) with `videoId`, title, scheduled IST time, and (until audit passes) a reminder that the video is locked private.
9. Append to `uploads_log.json` and `used_topics.json`; **cleanup** all temp media/audio.
10. **Dry-run:** `python scripts/render_short.py --dry-run --storyboard tests/fixtures/sample_storyboard.json` performs steps 1–5 with `--offline-images` (gradient canvases, no network except optional edge-tts), skips upload and Telegram, and prints a PASS/FAIL report for: Devanagari font present, HUD badge rendered (frame-grab at a badge timestamp, non-empty pixels in the pill region), `.ass` valid, ffmpeg assembly OK, output duration 45–60 s, resolution 1080x1920. Commit `tests/fixtures/sample_storyboard.json` (14 scenes, Hindi narration with Devanagari HUD text in at least one badge).

### 5.3 `.github/workflows/yt_analytics.yml`
- `on: schedule: - cron: "17 */6 * * *"` plus `workflow_dispatch`. (GitHub cron is UTC and may run late; the logic must be idempotent.) Same `YT_PAUSED` gate, `concurrency: yt-state`, same secrets.
- `scripts/yt_analytics.py`: sync videoIds from the channel uploads playlist (`playlistItems.list`), not from local state. For each video, when age ≥ 24 h and no `h24` checkpoint (likewise 48 h), pull views/likes/comments from Data API and `averageViewDuration` + `averageViewPercentage` from the Analytics API; write checkpoints to `analytics.json`.
- Learning rules (write results to `learning_feedback.json`): retention `<55%` → add the video's `hook_style` to the avoid-list and mark "sharpen Beat 1"; high views AND retention (compute vs the channel's rolling median, require both above it) → queue 2 follow-up related paradox topics.
- Daily summary at ~21:30 IST through Telegram Bot API (uploads today, views, best/worst retention, cap status). Respect the 2/day cap in the summary text.

### 5.4 `.github/workflows/yt_autopilot.yml` (optional, off by default)
`schedule` cron at 06:00 and 09:00 UTC-equivalent slots plus `workflow_dispatch`. Only if repo variable `YT_AUTOPILOT == 'true'` and `queue/` has no ready storyboard for the next free slot: run `scripts/cloud_storyboard.py` (scout + script + critic in Python, keys from secret `GEMINI_API_KEYS`, comma-separated), then trigger the same render path. Prompt text must be shared with the phone through `src/lib/ytStudio/prompts.json` (one source of truth, read by both TS and Python) to avoid drift.

## 6. EXACT GITHUB SECRETS / VARIABLES

Secrets: `YT_CLIENT_ID`, `YT_CLIENT_SECRET`, `YT_REFRESH_TOKEN` (scopes: upload + readonly + yt-analytics.readonly, app **In production**), optional `PEXELS_API_KEY`, `TG_BOT_TOKEN`, `TG_CHAT_ID`, and `GEMINI_API_KEYS` only if autopilot is enabled.
Variables: `YT_PAUSED` (`true`/`false`), `YT_AUTOPILOT` (optional).
Phone-side (Keystore only): `gh_owner`, `gh_repo`, `gh_pat` (fine-grained, this repo only: Actions R/W, Contents R, Variables R/W optional), `gh_workflow`.

## 7. SELF-LEARNING STORE (`src/lib/ytStudio/ytLearning.ts`)
AsyncStorage key `amitai:yt:learning:v1`: `{avoidHookStyles[], sharpenBeat1, followUpQueue[], lastSyncedAt}`. `scriptGen` reads it; `analyticsLoop` merges the cloud file into it. Do not edit `learning.ts`.

## 8. TESTS & DELIVERABLES

1. Jest (under `__tests__/`) for pure logic: fingerprint dedupe, 30 KB trim/limit, storyboard schema + 12–16 scene / 3–5 s validation, 70% no-spoiler math, run matching by `display_title`, kill-switch short-circuit, PAT never written to AsyncStorage. Python unit tests for `.ass` generation (HUD + caption timing) and the word-timing fallback chain.
2. Run `npm ci`, `npx tsc --noEmit`, `npx jest`, and the dry-run command; paste actual outputs.
3. Confirm with `git diff --name-only` that **no `*.tsx`, `theme.ts`, or UI file changed** and that `telegram.ts`, `learning.ts`, `keyPool.ts`, `redTeamCritic.ts` are untouched.
4. Deliver: `docs/YT_STUDIO_SETUP.md` (OAuth steps, In-production reminder, API-audit warning, secrets list, PAT permissions, how to create the `yt-state` branch, how to enable cron), the exact secrets list above, and the one-line dry-run command.
5. Known limits to state honestly in the final report: GitHub cron can lag and public-repo schedules pause after 60 days of inactivity; Pollinations is free but unreliable (fallbacks cover it); unaudited API uploads stay private; the fact-check is grounded only on the Wikipedia extract, not on live web search.
