# JarvisYT Studio setup (AmitAI v142)

## Google Cloud / OAuth
1. Create a Google Cloud project and enable **YouTube Data API v3** and **YouTube Analytics API**.
2. Configure the OAuth consent screen and set publishing status to **In production**. Do not leave it in Testing: refresh tokens issued in Testing mode can expire after seven days.
3. Create an OAuth Desktop app and run `python scripts/get_refresh_token.py --client-secrets client_secret.json`. The helper requests these three scopes together:
   - `https://www.googleapis.com/auth/youtube.upload`
   - `https://www.googleapis.com/auth/youtube.readonly`
   - `https://www.googleapis.com/auth/yt-analytics.readonly`
4. Store the printed refresh token as the GitHub secret `YT_REFRESH_TOKEN`. Never commit `client_secret.json` or the refresh token.

## API audit / private publishing warning
The uploader deliberately starts with `privacyStatus: private` as a conservative review gate. YouTube requires `publishAt` to be paired with `privacyStatus: private`, and the video must not have been previously published. See the [Video resource](https://developers.google.com/youtube/data/reference/rest/v3/videos). Important correction to the older v133 spec: Google’s YouTube API revision history dated **November 2, 2026** says uploads from unverified API projects are no longer restricted to private viewing mode. Therefore do not claim that an unaudited project is automatically locked private; still complete any compliance review Google requires before changing the app’s private-first policy. Audit/support information: https://support.google.com/youtube/contact/yt_api_form

## GitHub repository configuration
Required secrets:
- `YT_CLIENT_ID`
- `YT_CLIENT_SECRET`
- `YT_REFRESH_TOKEN` (all three scopes above)

Optional secrets:
- `PEXELS_API_KEY` (secondary image source)
- `TG_BOT_TOKEN`, `TG_CHAT_ID` (cloud notifications)
- `GEMINI_API_KEYS` (only when optional autopilot is enabled)

Repository variables:
- `YT_PAUSED` = `true` or `false` (global cloud kill-switch; set `true` to stop all cloud jobs)
- `YT_AUTOPILOT` = `true` only to opt into optional autopilot; default/off is false.

Phone-side GitHub bridge configuration is stored only in Android Keystore using `NativeModules.AmitVoice.saveSecureJson/loadSecureJson`, under `amitai:github:v1`. Configure `gh_owner`, `gh_repo`, `gh_pat`, and `gh_workflow` (`render_short.yml` by default). Use a fine-grained PAT scoped to this repository with **Actions: read/write**, **Contents: read**, and **Variables: read/write** (Variables permission is optional for remote kill-switch sync). The PAT is never stored in AsyncStorage.

## yt-state branch and schedules
Run `bash scripts/bootstrap_state.sh` from a clone with push access to create the orphan `yt-state` branch. It holds `used_topics.json`, `uploads_log.json`, `analytics.json`, `learning_feedback.json`, and `queue/`. Enable GitHub Actions for the repository and leave the `render_short.yml` workflow_dispatch and `yt_analytics.yml` cron workflow enabled. Analytics cron is `17 */6 * * *` UTC; GitHub may start scheduled jobs late.

## Dry run
```bash
python scripts/render_short.py --dry-run --offline-images --offline-voice --storyboard tests/fixtures/sample_storyboard.json
```

## Important operational limits
- Maximum two uploads per India Standard Time calendar day; target slots are 18:00 and 20:30 IST. The cloud uploader is the source of truth; the phone-side counter is only a courtesy cap.
- GitHub cron can lag, and scheduled workflows in public repositories can be disabled after 60 days of repository inactivity.
- Pollinations is free but unreliable; Pexels and a generated gradient are fallbacks.
- Fact-checking is grounded only in the Wikipedia extract fetched by the scout, not a live comprehensive web search.
- The phone builds and dispatches storyboards only; all media rendering and upload work happens on GitHub runners.
- The optional autopilot is disabled unless `YT_AUTOPILOT == 'true'` and a Gemini key secret is configured.
- `status.containsSyntheticMedia` is confirmed as a writable boolean for `videos.insert` and `videos.update` in the current [YouTube Data API Video resource](https://developers.google.com/youtube/data/reference/rest/v3/videos). The relevant policy change is recorded in the [YouTube API revision history](https://developers.google.com/youtube/data/revision_history). The uploader sets it to `true`; this disclosure is for realistic altered/synthetic content, so apply it according to the actual video content and current YouTube policy.

## Controlling the studio from the phone (voice or chat)
1. Create the fine-grained PAT (permissions above), **copy** it, then say: "YouTube studio ko GitHub se jodo, owner <name>, repo <name>". The app reads the token from the clipboard into the Keystore. Do not speak or paste the token into chat.
2. "Ek naya short banao" starts one run (keep the app open for a few minutes).
3. "Studio status batao", "analytics sync karo", "studio pause karo" / "studio resume karo".

The workflows create `yt-state` on their first run; `scripts/bootstrap_state.sh` is optional.
