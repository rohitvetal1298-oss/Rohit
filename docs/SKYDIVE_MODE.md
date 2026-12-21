# Skydive mode (Android)

An Android version of what OpenAI's Skydive does on a Mac: you talk, the
assistant **sees the screen live** and **acts while you are still speaking**,
and it can **draw on the screen** to show you where to tap.

Off by default. Settings › Action Mode › **Skydive mode**. It needs Action Mode
(the accessibility service) switched on.

## What it does, and how

| Skydive feature | Here |
|---|---|
| Hears you continuously, no push-to-talk | Gemini Live (already in AmitAI) |
| Knows when it is being addressed | `gemini-3.8-live` has always-on proactive audio; the prompt says "stay silent unless addressed" |
| Sees the screen as live video | `ScreenVision.kt` takes a JPEG through the accessibility service (`takeScreenshot`, Android 11+), about 1 per second, only when the picture changed. Sent as `realtimeInput.video` |
| Acts in parallel instead of screenshot → wait → click | `gemini-3.8-live` asynchronous tool calls: every call answers on its own, with `scheduling` `WHEN_IDLE` (normal) or `INTERRUPT` (blocked / needs you) |
| Click, type, scroll | Action Mode tools (unchanged). `tap_at` also takes `normalized:true` so the model can point at what it *sees* (0–1000 across the picture) |
| Draws annotations on top of apps | `AnnotationOverlay.kt`, `annotate_screen` / `clear_annotations`. Uses `TYPE_ACCESSIBILITY_OVERLAY`: no overlay permission, never blocks touches |
| Shows where it taps | A ring is drawn at the point of every `tap_at` |
| You can stop it any time | Voice ("ruko", "stop" → `stop_automation`), the notification Stop button, the Stop in Action Mode |
| Asks before consequential actions | Same rules as Action Mode (payments / purchases / personal photos) |

## Safety (enforced in Kotlin)

- No frame is ever taken on: a screen with a password field, a system/permission
  screen, a banking or payment app, or screen text that matches the Action Mode
  sensitive-screen rules.
- AmitAI's own screen is never captured.
- Android itself refuses `FLAG_SECURE` windows (so AmitAI's own "Block screenshots"
  and most banking apps return no picture).
- Frames go only to Google's Gemini Live, only while a Live session is open, and are not stored by AmitAI.

## Honest limits compared with Skydive

- **Speed.** OpenAI's "17–26× faster" is its own model plus its own video
  pipeline; it cannot be copied. Here the speed comes from async tool calls,
  1 fps frames and a lighter text tree for exact targets. Expect each step to
  take about a second or two, not instant.
- **1 fps.** Gemini Live accepts at most one frame per second; fast games and
  animations will look choppy to the model.
- **Android 11+** for screen vision. Older phones keep voice + Action Mode tools.
- **Frame cost.** Video adds tokens, data and a little battery while the Live
  session is open. Switch Skydive off for plain voice chat.
- **Session length.** Audio + video sessions end after ~2 minutes unless the
  context window is compressed; the setup turns on a sliding window for that. If
  Google still closes the socket, the app reconnects and continues from its notes.
- **Model.** `gemini-3.8-live` must be available to your Gemini key. If it
  is not, Live shows an error: switch Skydive off to go back to
  `gemini-3.1-flash-live-preview`.
- **No physical-mouse takeover.** A phone has no mouse; take over by speaking,
  or tap Stop.

## After updating the app

The screenshot capability is part of the accessibility service's configuration.
Android applies it when the service is (re)started, so **turn "AmitAI Action
Mode" off and on once** in Settings › Accessibility. The Skydive card shows
"Android has not granted the screenshot permission yet" until you do.

## Files

| Piece | File |
|---|---|
| Frame capture + privacy gate | `android/.../automation/ScreenVision.kt` |
| Drawing on screen | `android/.../automation/AnnotationOverlay.kt` |
| Bridge methods | `AmitAutomationModule.kt` (`captureScreen`, `screenVisionInfo`, `annotate`, `clearAnnotations`) |
| Frame streamer, tools, prompt | `src/lib/screenVision.ts` |
| Live wiring (model, async calls, per-turn Action Mode budget) | `src/lib/geminiLiveAudioController.ts` |
| Setup payload (`video` → sliding window) | `src/lib/geminiLiveSetup.ts` |
| Tests | `__tests__/Skydive.test.ts` |

## Not verified here

This build was written and unit-tested for the JavaScript side (26 tests), and
the Kotlin was syntax-checked, but it has **not been compiled or run on a phone**
(no Android SDK in the authoring environment). Build it, then check on a real
device: capture works, a password screen produces no frame, the ring and boxes
appear, and `gemini-3.8-live` connects with your key.
