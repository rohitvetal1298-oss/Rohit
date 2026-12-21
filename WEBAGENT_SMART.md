# Web agent · Smarter task completion (v146)

Problems found in the code: the agent could only CLICK links/buttons (no search box, no forms), saw 1500 chars and 60 elements picked by a fixed
word list, had 10 steps, remembered only 5 actions and no plan, and gave up with ASK_USER / a plain failure when a path was a dead end.

## What changed
- **New actions**: `TYPE` (search box / form field / dropdown, optional submit; never a password field, max 300 chars), `SCROLL` (one screen; repeated scrolling is allowed), `BACK`.
- **Better page view** (`DomDistiller`): form fields are listed with label + `inputType`; links/fields whose text or href contain the GOAL's key words are ranked first
  (`goalWords`); nav/header links get a bonus; 80 elements, 3500 chars of text, and the text window follows the scroll position, plus `scroll` ("40% - more below").
- **Plan memory**: the Brain writes a short `memo` every step and gets it back as `yourNotes`; history window 5 -> 12.
- **Steps**: default 20, hard max 30 (was 10). At the limit the failure message includes the Brain's notes.
- **Prompt** (`WebAgentPrompt`): work like a person - decide which page type holds the answer, use menus / site search, pick the best matching list item, try something else after a dead end,
  close cookie banners, check the page really matches the goal (year, document) before DONE, finish with partial findings instead of asking the user near the step limit.
- **Fewer interruptions**: ASK_USER only for CAPTCHA, OTP/2FA, payment, login without a saved login, or a form needing personal data that the goal does not contain.
- A run that used TYPE is not saved as a domain playbook (its clicks depend on typed text).

## Kept on purpose (not loosened)
Password fields are never typed by the Brain; the Brain never sees saved passwords; page text cannot give orders (SECURITY rule); APK confirmation before download;
file verifier; saved logins only on the exact https host.

## Logs
`adb logcat -s JarvisWebAgent | grep -E "Type \||Action:"` -> `Type | element 5 <- 20 chars, submit=true -> OK`. Mission log shows every step and the final notes.

## Tests
Kotlin: `SmartAgentTest` (new), `WebAgentRunnerTest` (hard-limit constant). Jest: `WebAgentTools.test.ts` (30 / 20).
Checked in real Chromium: field listing, goal ranking, password exclusion, type + submit, select, scroll window (see session notes).
By hand: `/webagent https://<a big site> DATA find the latest <notice> and give its details` and read Settings -> Mission log to see the path it took.
