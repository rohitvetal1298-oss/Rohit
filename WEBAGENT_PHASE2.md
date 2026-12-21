# Web agent · Phase 2 (+ APK confirmation before download)

## Changed from Phase 1
- **APK is now confirmed BEFORE it downloads.** `HeadlessWebEngine.startDownload` does the duplicate check + HEAD request
  and, for an APK (name / MIME / URL path), stops there and returns `needs_apk_confirmation` with file name, exact size
  (or "unknown" if the server hides it) and source URL. Nothing is fetched or saved until the user says yes.
  After "yes" the model calls the new tool `confirm_apk_download(url)` -> `AmitWebAgent.downloadApprovedApk` -> same cookies
  and User-Agent, verifier still checks the file, saved only (never installed). No other new safety rules were added.

## Phase 2
1. **Editable model ladder** - Settings -> Web access -> "Web agent · Gemini model ladder" (`settings.webAgentModels`, one
   model per line, top = first, `src/lib/modelLadder.ts`). Default list is only a starting point.
2. **(key, model) cooldowns** - `GeminiLadder.kt` (+ `PairCooldowns`): 429 = 45 s on that pair, next key same model;
   503 = 20 s on that pair, two busy keys -> next model; 401/403 = key rests 1 h on all models; 404 = model rests 10 min.
   JS (`keyPool.ts`: `markPairCooldown`, `pairCooldownSnapshot`, `applyNativeCooldowns`) stays the single source of truth:
   it seeds native before a task and saves the cooldowns native set after it. Shared with chat (same `model -> key` store).
3. **Popup / redirect control** - `PopupPolicy.kt` + `onCreateWindow` in `HeadlessWebEngine`: real `target="_blank"` /
   `window.open` URLs are swapped into the active WebView (cookies + task kept); empty, repeated or flooding popups and
   A->B->A redirect ping-pong are dropped. Downloads already carry exact `CookieManager` cookies + User-Agent + Referer.
4. **Domain playbook** - `DomainPlaybook.kt`, file `webagent_playbook.json` (no HTML, only button text/tag/selector hint +
   waits, per host + target type). Replayed without Gemini; a miss falls back to the Brain; 2 failed runs drop it.

## Logs (`adb logcat -s JarvisWebAgent`)
`[JarvisWebAgent] APK gate | BEFORE download`, `Key/model switch`, `Model switch`, `Key rejected`, `Popup swap`,
`Popup drop`, `Popup/redirect drop`, `Playbook hit`, `Playbook miss`, `Playbook | saved`, plus the Phase 1 Verify / Duplicate skip lines.

## Tests
- Kotlin: `GeminiLadderTest`, `PopupPolicyTest`, `DomainPlaybookTest`, updated `WebAgentVerifierRunnerTest`.
- Jest: `__tests__/WebAgentTools.test.ts` (Phase 2 block).
- By hand: (1) `/webagent <page that serves an .apk> FILE get the apk` -> expect the confirmation, nothing in the Downloads
  folder; say yes -> file appears, not installed. (2) Put a bad model on top of the ladder -> log shows `Model switch ... 404`.
  (3) Run the same shortener site twice -> second run logs `Playbook hit`.
