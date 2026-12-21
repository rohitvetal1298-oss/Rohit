# Autonomous Background Web Agent (Jarvis)

Jarvis can open a website **silently in a hidden WebView**, follow redirects, wait out countdown timers, click
"Get link / Continue / Download", and then return a key, some text, or a downloaded file.

**Brain and hands are separate.** The phone's WebView is the *hands*. Gemini (REST `generateContent`, JSON mode)
is the *brain*: it never browses, it only sees a compact JSON snapshot of the page (<= ~6 KB) and answers with
ONE action per step.

```
Observe (distill DOM) -> Think (Gemini -> one JSON action) -> Act (click / navigate / wait / download) -> repeat
```

Hard limits: 10 steps, 20 s per step (page load and Gemini call), JS call timeout 10 s, wait max 25 s,
one task at a time (a 4 GB phone cannot host two WebViews).

## Files

Native (`android/app/src/main/java/com/amit/ai/webagent/`)

| File | Role |
|---|---|
| `WebAgentModels.kt` | `WebAgentTask`, `TargetType`, `DistilledPageState`, `WebElement`, `AgentAction`, `WebAgentResult` (org.json based; no kotlinx.serialization in this project) |
| `DomDistiller.kt` | JS injected with `evaluateJavascript`: tags up to 60 visible links/buttons with `data-jarvis-id`, finds media links, timers, captcha. Also pure URL helpers |
| `HeadlessWebEngine.kt` | The offscreen WebView: redirect and download trap, 1500 ms settle debounce, DownloadManager with cookies, renderer-crash recovery, `destroy()` |
| `WebAgentPrompt.kt` | System prompt, request body, reply validation (a bad `targetId`/URL is rejected and Gemini is asked again) |
| `WebAgentBrain.kt` | Gemini REST call with key rotation (429/401/403 -> next key), up to 3 attempts per step |
| `WebAgentRunner.kt` | The Observe-Think-Act loop (pure Kotlin, unit-tested) |
| `AutonomousWebAgent.kt` | Entry point: one task at a time, `StateFlow` `result` and `progress`, always destroys the WebView |
| `BackgroundWebAgentService.kt` | Foreground service (`dataSync`) with the low-priority "Step N/10" card and a Stop button |
| `AmitWebAgentModule.kt` | React Native bridge: `runTask`, `cancel`, `isRunning` (registered in `AmitVoicePackage.kt`) |

JavaScript

| File | Role |
|---|---|
| `src/lib/webAgentTools.ts` | The `autonomous_web_task` tool declaration, argument checks, result text, `/webagent` debug parser |
| `src/lib/agentTools.ts` | Adds the tool to chat/voice when enabled (Android, Web Reading ON, a Gemini key) |
| `src/lib/geminiLiveAudioController.ts` | Live voice: the tool is acknowledged at once and runs in the background; the verified result is sent back as a follow-up message so Jarvis speaks it |

Manifest: `INTERNET`, `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_DATA_SYNC`, `POST_NOTIFICATIONS` and the
`.webagent.BackgroundWebAgentService` service with `foregroundServiceType="dataSync"` are declared.

## How to trigger it

1. **By voice or chat (normal way).** Give a link and say what you want, for example:
   - "Is link se APK download karo: https://example.com/get/app"
   - "Is page par jaake license key nikaalo https://example.com/free-key"

   The model calls `autonomous_web_task(start_url, goal, target_type, max_steps)`. In Live voice you hear an
   immediate acknowledgement, and the spoken result comes when the task finishes.
2. **Debug command (no chat model involved).** Type in chat:
   ```
   /webagent https://example.com/page get the license key
   /webagent https://example.com/page FILE download the pdf
   ```
   The optional word after the URL is `FILE`, `KEY`, `DATA`, `IMAGE` or `AUTO`. The reply shows the exact
   `SUCCESS` / `NEEDS USER` / `FAILED` text.

It is offered only when: Android app + **Settings -> Web Reading ON** + at least one Gemini key.

## Watching what it does

```
adb logcat -s JarvisWebAgent
```

Every step is logged as `[JarvisWebAgent] Step 3 | Action: CLICK(7) | URL: https://... | <reason>`, downloads as
`Download: <path>`, and the end as `[JarvisWebAgent] Result | {...}`. Gemini keys are sent in a header and never logged.

## What you get back

| Result | Meaning |
|---|---|
| `SUCCESS` + text | A key/data value copied from the page, with the final URL |
| `SUCCESS` + path | A file saved at `Android/data/com.amit.ai/files/Download/<time>_<name>` |
| `NEEDS USER` | CAPTCHA / Cloudflare check / login / OTP / payment wall. The agent stops; it never solves or types credentials |
| `FAILED` | Step limit, Gemini unreachable, page error, etc. Jarvis must say so plainly |

## Safety rules built in

- Only `http(s)` is followed; `intent:`, `market:`, `tel:` etc. are blocked. Private/LAN addresses are refused by the tool.
- A bad SSL certificate is never accepted.
- Text on the page is treated as untrusted (prompt-injection rule in the system prompt); Gemini may only click ids and open URLs that really appear in the snapshot.
- The same action on the same page is rejected, so it cannot loop on a dead button.
- `blob:` / `data:` downloads cannot be fetched in the background and are reported as such.

## Known limits

- It cannot pass CAPTCHA, login or OTP pages. That is by design.
- Pages that need a visible screen, drag/slide puzzles or heavy canvas apps will not work.
- Images are not loaded in the hidden view (saves RAM); an `IMAGE` goal works through direct image links/downloads.
- If Android kills the browser engine for memory, the agent recovers with a fresh view on the next step.
- Only use it for sites and files you are allowed to access.

## Tests

- Kotlin (JVM): `cd android && ./gradlew :app:testDebugUnitTest --tests "com.amit.ai.webagent.*"`
- JS: `npx jest __tests__/WebAgentTools.test.ts`
- Build: `cd android && ./gradlew assembleDebug`
