# Web agent · Website logins (auto sign-in)

## What changed
The background web agent used to stop at any login wall and ask you to sign in yourself (handoff overlay). Now you can save a
website's login once, and the agent signs in by itself. CAPTCHA / OTP still go to the existing handoff (you finish them).

## How it works
1. **Settings -> Web access -> Website logins**: website + username + password -> `AmitWebAgent.saveLogin` -> `CredentialVault`.
   The password is encrypted with AES-256-GCM, key in the Android Keystore (not exportable), stored in `webagent_vault.json` (private storage).
   JS only ever gets host + username back (`listLogins`), never the password.
2. `DomDistiller` now reports `loginFormVisible` (visible password field, or a lone e-mail/username field on a "sign in" page).
3. `WebAgentRunner`: when a login form is visible and `CredentialSource.forUrl(page)` has a login -> the LOOP itself fills it
   (no Gemini call, a login does not use up a step). The Brain only learns `savedLoginAvailable: true` (it clicks "Sign in" to reach the form).
   The Brain cannot choose LOGIN and cannot type text.
4. `HeadlessWebEngine.fillLogin` -> `LoginScript.fillScript` (types username + password, tags the submit button) -> 400 ms -> `SUBMIT_SCRIPT`.
   Works for one-step, two-step (username, then password page), forms without `<form>` and `<div role=button>` buttons.

## Safety rules (all enforced in code + tests)
- Only an **https** page whose host is **exactly** the saved host (leading `www.` ignored). `example.com.evil.test`, `http://`, and other
  subdomains get nothing. Save `accounts.example.com` separately if the sign-in lives there.
- The script refuses (UNSAFE_FORM, nothing typed) if the form's `action` points to another website; the task stops with a message.
- A password rejected by the site is **never retried** in the same task (no lock-outs): the user takes over (handoff). Max 3 fills per task.
- Password never goes to Gemini, the mission log, logcat or the notification (`LoginCredentials.toString()` is masked, user shown as `a***@x.com`).
- **Stay logged in**: cookies of websites that have a saved login survive the wipe (`SessionKeeper` + `EphemeralSession.keepHostsProvider`): snapshot -> removeAllCookies -> restore, 30-day max-age, only for saved hosts. Every other site is still wiped. So the next task usually skips the login (and the OTP). Removing a saved login drops its session at the next wipe. Limit: localStorage / sessionStorage is still wiped, so a site that keeps its token only there logs in again with the saved password.

## Files
New: `LoginPolicy.kt` (rules + scripts), `CredentialVault.kt` (Keystore vault), `src/lib/webLogins.ts`, `src/components/WebLoginsSection.tsx`,
tests `LoginPolicyTest.kt`, `CredentialVaultTest.kt`, `LoginRunnerTest.kt`, `__tests__/WebLogins.test.ts`.
Changed: `WebAgentModels.kt` (LOGIN action, 2 state flags), `WebAgentPrompt.kt` (rule 1a, LOGIN not in Gemini schema), `WebAgentRunner.kt`
(`fillLogin` hands method, `credentials` parameter, login step), `DomDistiller.kt` (`loginFormVisible`, "sign in" is a hot word),
`HeadlessWebEngine.kt`, `AutonomousWebAgent.kt`, `AmitWebAgentModule.kt` (saveLogin / removeLogin / listLogins), `SettingsScreen.tsx`, `webAgentTools.ts` (texts).

## Logs
`adb logcat -s JarvisWebAgent | grep Login` -> `Login | example.com as a***@x.com -> PASSWORD_SUBMITTED (password never logged)`, `Login | refused: page is not https on ...`.

## Test by hand
1. Settings -> Website logins -> save a site you own. 2. `/webagent https://that-site/login DATA read my dashboard` -> logs `Login | ...`, result has the dashboard text.
3. Save a wrong password -> exactly one attempt, then the handoff overlay opens. 4. Site with CAPTCHA/OTP after the password -> handoff as before.
Unit tests: `./gradlew testDebugUnitTest --tests "*LoginPolicyTest" --tests "*CredentialVaultTest" --tests "*LoginRunnerTest"`.
