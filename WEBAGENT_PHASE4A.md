# Web agent · Phase 4 · Part 1 (Sandboxed dynamic JS helper — last resort)

## What it does
Only when standard DOM clicking / extraction **fails twice on a page** (a click that changes nothing, or a KEY/DATA answer the verifier rejects),
the loop asks the Brain (same Gemini key + model ladder, so `(key, model)` cooldowns/switches still apply) for ONE small pure JS IIFE.
The script only **locates**: it returns JSON `{kind: element|link|data|none}`; the app itself does the click / navigation / download / extraction,
so every normal check (verifier, APK gate, duplicate check) still applies. Max 2 helper runs per task; never on a CAPTCHA page; the helper step replaces
the Brain call of that step (no extra step). Playbooks never learn helper steps.

## Sandbox (JsSandbox.kt)
1. Static check before it reaches the WebView (also repeated inside the engine): single IIFE, <= 2500 chars, blocks `document.cookie`,
   localStorage / sessionStorage / indexedDB, `eval`, `new Function` / `constructor`, fetch / XMLHttpRequest / WebSocket / beacon,
   timers, async / Promise, bracket access on window/document, location changes, `.click()/.submit()`, DOM writes, infinite loops, `\u00xx` identifier tricks.
2. Wrapper: parameters shadow fetch / XMLHttpRequest / eval / Function / storage / timers with `undefined`, try/catch, result capped at 4000 chars.
3. `evaluateJavascript` with a **5 s** timeout.
Gemini gets 2 tries to write a script that passes the check; if it fails, the loop just continues normally.

## Files
New: `JsSandbox.kt` (JsFinding, JsSandbox, JsHelperPrompt), `JsSandboxTest.kt`, `SandboxHelperRunnerTest.kt`.
Changed: `WebAgentRunner.kt` (failure counter, helper step, `WebHands.runSandboxedHelper`, `WebBrain.proposeScript` — both with defaults, so fakes still compile),
`WebAgentBrain.kt` (`proposeScript`, `callGeminiBody`), `HeadlessWebEngine.kt` (`runSandboxedHelper`, `evalJs` timeout parameter), `DomDistiller.kt` (`tagScript`).

## Logs / test
`adb logcat -s JarvisWebAgent | grep Sandbox` -> `Sandbox | DOM clicking/extraction failed 2x` · `script rejected before running: <why>` · `running helper script` · `result: element|link|data|nothing` ·
`helper script gave no answer within 5s`. The same lines appear in the Mission Log screen.
Unit tests: `./gradlew testDebugUnitTest --tests "*JsSandboxTest" --tests "*SandboxHelperRunnerTest"`.
By hand: a page whose "Download" is a `<div onclick>` the distiller cannot see (so clicks change nothing) -> after 2 steps the log shows the Sandbox lines and the file is fetched.

## Known limit
A script that spins forever inside the page cannot be killed from outside: the 5 s timeout returns control to the agent, but that page's JS stays busy.
The static check blocks the obvious infinite loops; if the page stays hung the task fails normally and the WebView is destroyed at the end.
