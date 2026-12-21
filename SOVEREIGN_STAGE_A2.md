# Sovereign · Stage A · Part 2 — Module 3: priority lanes + compute balancing

## What changed
| File | Change |
|---|---|
| `src/lib/laneScheduler.ts` (new, pure) | `LaneGate`: LANE_REALTIME / LANE_INTERACTIVE / LANE_BACKGROUND over the shared `(key, model)` matrix |
| `src/lib/keyPool.ts` | owns one `lanes` gate; `pickKey(keys, model, tried, lane = INTERACTIVE)` (old callers unchanged); `beginLane`, `recordKeyLatency`, `backgroundAdmit`, `laneAdmitter`, `refreshDeviceState` (battery + RAM, cached 20 s) |
| `src/lib/docsum/keyScheduler.ts` | optional `admit` gate: bulk work WAITS (does not fail) when paused; leaves the voice key alone |
| `longPdf.ts`, `docsum/runtime.ts`, `docsum/pipeline.ts` | bulk PDF jobs run in the BACKGROUND lane |
| `GeminiLiveSessionManager.ts` | picks keys in the REALTIME lane, marks the lane busy while the call is open, records connect latency per key |
| `AmitResearchModule.kt` | `memoryInfo()` (free MB + Android low-memory flag) |
| `__tests__/LaneScheduler.test.ts` | 9 tests |

## Rules
- REALTIME: the fastest healthy key (lowest rolling latency, EMA 0.3); cooling / invalid keys skipped; never throttled.
- INTERACTIVE: unchanged round-robin (chat, web agent steps).
- BACKGROUND pauses when battery < 20 % and not charging, or RAM < 350 MB / Android low-memory flag. Unknown readings never pause.
- BACKGROUND (2+ keys) never takes the key REALTIME would use; when only that key is ready it waits ("capacity reserved for voice").
- BACKGROUND (1 key) runs only when voice / interactive are idle for 15 s.
- Log tag: `[JarvisSovereign] Lanes | ...`.

## Honest limits
- The only latency feed so far is the Live connect time; before the first sample the REALTIME pick is plain round-robin. The `(model, taskType)` telemetry in `learning.ts` is the next Module 3 part.
- Interactive steps do not call `beginLane` yet, so the 1-key quiet window is driven by REALTIME only.
- "High-load foreground app" pause is Module 6, not done here.
- Preemptive Live recovery on quota close codes (re-inject context) is still open.
- Gradle was not run (no Android SDK here); the one Kotlin addition is a 10-line method.

## Test
`npm test -- LaneScheduler KeyMatrix LiveKeyPool DocSum LongPdf` (all pass). Full run: the same 8 suites / 16 tests as on the untouched zip fail, nothing new. `tsc`: no errors in touched files.
