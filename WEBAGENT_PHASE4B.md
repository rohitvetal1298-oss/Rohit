# Web agent · Phase 4 · Part 2 (Visual Eye fallback — canvas / image buttons)

## What it does
Only when the DOM distiller finds **no actionable element and no media link**, the page has a `canvas / img / svg`, and it is not a CAPTCHA page
(`VisualEye.needed`), the loop takes ONE low-res screenshot and asks Gemini Vision (same key + model ladder) for a TAP or TEXT.
- **TAP** (pixel x,y in the screenshot) -> kept as fractions -> engine-owned script clicks `elementFromPoint` (pointer/mouse events + click) -> page is distilled again and the normal loop continues
  (download, verifier, APK gate, duplicate check all still apply).
- **TEXT** -> treated as EXTRACT_DATA (KEY/DATA verifier applies); ignored for FILE / IMAGE tasks.
- **NONE** / no frame / no answer -> the Brain continues as before. Max 2 Visual Eye runs per task.

## RAM / images
Images stay OFF (`loadsImagesAutomatically = false`) unless `targetType == IMAGE`. For the capture they are switched on for ~1.5 s, then switched back.
Frame: <= 720 px wide, RGB_565, JPEG q70, base64; the Bitmap is recycled in a `finally` before anything is sent. Blank frames are discarded.
A tap inside the page can only run the app's own click script; Gemini's reply is never executed as code.

## Files
New: `VisualEye.kt` (VisualFrame, VisualFinding, VisualEye), `VisualEyeTest.kt`, `VisualEyeRunnerTest.kt`.
Changed: `WebAgentModels.kt` (`visualHint`, default false), `DomDistiller.kt` (computes it), `WebAgentRunner.kt` (`captureVisualFrame`, `tapAtFraction`, `askVision` with defaults + the fallback step),
`WebAgentBrain.kt` (`askVision`), `HeadlessWebEngine.kt` (capture, tap, `loadImages` flag), `AutonomousWebAgent.kt` (passes `loadImages` for IMAGE tasks).

## Logs / test
`adb logcat -s JarvisWebAgent | grep VisualEye` -> `no actionable element ... fallback 1/2` · `screenshot 720x1466 sent ...; bitmap recycled` · `tap 'Download' at 50% x 80%` · `tap result: OK:CANVAS` · `blank frame` · `nothing usable`.
Unit tests: `./gradlew testDebugUnitTest --tests "*VisualEyeTest" --tests "*VisualEyeRunnerTest"`.
By hand: open a page whose only button is drawn in a `<canvas>` or is an `<img>` inside a `<div>` without link/click handler markup.

## Must be checked on the Moto G45
An unattached WebView can draw a blank frame on some devices/Chromium versions (`blank frame` in the log). If you see it on every try,
tell me and I will attach the view to a 1x1 off-screen window for the capture instead.
