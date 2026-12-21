# Web agent · Phase 3 · Part 2 (Website change watchers)

## What it does
- Watch any public page (UPSC / MPSC notice pages etc.). Entries (`url`, `label`, `lastHash`, `intervalMin`, last links, timestamps)
  are one JSON value in AsyncStorage (`amitai:webwatchers:v1`). No Room / WorkManager.
- One hourly job of the app's EXISTING scheduler (`ScheduleKind 'watchers'`, handled in `scheduleTask.ts`) checks every watcher that is due
  (default 6 h, minimum 30 min). Check = plain `fetch` (no WebView, light on 4 GB RAM) -> clean visible text + PDF/DOC/ZIP/APK/image links
  -> SHA-256. First check = baseline (no alert). A change -> notification + Telegram (existing Telegram bridge, only if enabled) naming NEW files.
- Expiring keys: a watcher may carry `refresh_goal`; on a change the web agent is re-run ONLY when the URL is listed in
  **Settings -> Web access -> Approved auto-refresh URLs** (domain or full URL, one per line). Otherwise the alert says it was skipped.
- Voice/chat tool `watch_website` (add | list | remove | check_now). UI: Settings -> Web access -> "Website watchers".

## Files
`src/lib/webWatchers.ts` (new), `src/components/WebWatchersSection.tsx` (new), `__tests__/WebWatchers.test.ts` (new),
`webAgentTools.ts` (tool + `defaultWebAgentHooks` export), `scheduleTask.ts`, `schedules.ts`, `types.ts` (`webAgentApprovedUrls`), `SettingsScreen.tsx`,
`__tests__/WebAgentTools.test.ts` (tool list now 3).

## Logs / test
- `adb logcat | grep Watcher` (JS console): `Watcher | baseline saved | CHANGED | no change | check failed`.
- By hand: Settings -> Website watchers -> paste a page -> "Watch this page" (baseline) -> change test: watch a page you control, edit it, "Check now" -> notification (+ Telegram).
- Auto-refresh test: add the same URL to Approved auto-refresh URLs, create the watcher via chat with refresh_goal, change the page.

## Notes
- JS-only pages (content rendered by script) show little text to a plain fetch; hash then follows only the static HTML. Say so and use a longer interval or the web agent for such sites.
- Pages with live counters / dates change every check and will alert every time; watch a more specific URL.
