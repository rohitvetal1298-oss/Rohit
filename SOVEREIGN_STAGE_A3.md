# Sovereign · Stage A · Part 3 — Module 3 finished

## What changed
| File | Change |
|---|---|
| `src/lib/routeStats.ts` (new, pure) | rolling latency (EMA 0.3) + success rate (last 20 calls) per `(model, taskType)`; `rank(ladder, taskType)` |
| `src/lib/learning.ts` | persists the telemetry (`amitai:route-stats:v1`, saved every 5 calls and at most every 10 s, no timers); `recordRoute`, `preferredModels`, `routeTelemetryReport` |
| `src/lib/keyPool.ts` | `noteModelCall(model, taskType, ok, ms)`, `ladderFor(settings, taskType)` (Settings ladder, fastest reliable first) |
| `src/lib/liveClose.ts` (new, pure) | `classifyLiveClose(code, reason)`: 1013 -> 429; 1008 / 1011 / 1012 / 1014 -> 503 (401 / 403 / 429 when the text says so); 1000 / 1001 / 1006 -> plain network |
| `GeminiLiveSessionManager.ts` | close codes go through `classifyLiveClose`; Live connect latency and key rejections feed the telemetry (`taskType 'live'`) |
| `src/api/openai.ts` | chat success (with latency) and limit / busy / bad-key failures feed the telemetry (`'chat'`) |
| `docsum/keyScheduler.ts` | `Health.coolingMs(key, model?)` / `limited(key, status, raw, model?)`, `acquire(est, model?)`: with the shared matrix a 429 / 503 rests ONLY that `(key, model)` pair (no more whole-key rest); a DAILY quota still rests the whole key |
| `docsum/pipeline.ts` | optional `route` hook: records every call, and two busy (503) answers in a row switch the job to the next ladder model at once |
| `docsum/runtime.ts` | wires `route` to the Settings ladder; health bridge is model-aware |
| `__tests__/RouteStats.test.ts` | 22 tests |

## How the three open items are covered
1. **Telemetry in learning.ts** — done: speed + reliability per `(model, taskType)`, saved across restarts. `ladderFor()` reorders the USER'S ladder only (a model that is not in the ladder is never added; a model with < 3 samples keeps its slot so it still gets tried; a model below 50 % success sinks to the end).
2. **Live recovery** — a quota / policy / server close now rests only that `(key, model)` pair, the next healthy key (fastest first, REALTIME lane) opens, and `buildSetup` runs again, so the memory snapshot and `CURRENT LIVE SESSION CONTINUITY` (the call's own recent turns, including the half-finished one) go back in. That re-inject path already existed; what was missing was the close-code -> status mapping and the telemetry.
3. **Model ladder in Settings** — the editable list already lives in Settings → Web access (`webAgentModels`). It is now the one ladder for every Gemini task: web agent (as before), bulk summaries (new fast-switch) and the adaptive order. No Settings file was edited (zero UI).

## Honest limits
- **Chat** records telemetry but does NOT switch the user's chosen chat model; the user's model stays the user's choice.
- **Long PDF writer (`longPdf.ts`)** and the **web agent** are not on the new `route` hook yet (web agent keeps its native ladder; its latency is not fed back).
- The Settings label still says "Web agent · Gemini model ladder" (changing text = UI file).
- Gradle not run; the only Kotlin change in Module 3 is from Part 2.
- **jest is not installed in this sandbox** (no node_modules, no network). I compiled the pure modules with `tsc` and ran `RouteStats.test.ts` (22/22) plus the older `KeyMatrix` / `LaneScheduler` tests through a tiny jest-style shim: all pass except one `toBeDefined` call my shim does not implement. Run the real thing on your machine:
  `npm test -- RouteStats LaneScheduler KeyMatrix LiveKeyPool DocSum LongPdf`
- `DocSum.test.ts` was NOT run here (needs `fflate`); the scheduler change keeps old behaviour when no `health` is attached, which is what that suite uses.

## Log lines
`[JarvisSovereign] KeyMatrix | ...` and `[JarvisSovereign] Lanes | ...` as before.
