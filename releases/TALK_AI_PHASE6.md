# Talk AI Phase 6 — ChatGPT conversation fixes + autopilot (v75)

## Why Talk AI with ChatGPT was failing
1. **Step budget.** Android Action Mode allows 100 actions per session. Waiting for a reply
   (one screen read every 1.4 s) and scrolling through it used them all, after which every call
   was refused. The controller now counts its calls and starts a fresh session before the limit.
2. **Focusing the message box.** It "tapped" the text box, but the native tap tool only succeeds
   after a verified screen change and a tap on a text box changes nothing, so it always looked
   like a failure. The prompt is now written with `fill_fields` (focus + set text in one call,
   by index).
3. **Typed text looked unconfirmed.** `type_text` / `fill_fields` read the field from a stale
   node snapshot (still the old placeholder) and could report `text_not_confirmed`. The node is
   now refreshed first and the comparison is whitespace-insensitive.
4. **Replies were cut at 100 characters per line.** The normal screen reader clips and redacts
   every label. A new native action `get_screen_text` returns full text in reading order. It is
   restricted to the ChatGPT package and skips editable and password fields.
5. **Streaming detection.** "Stable screen" used a digest built from the clipped labels, so growth
   inside a long paragraph was invisible, and the icon-only Stop button ("Stop") was not
   recognised. It now hashes the full text, recognises Stop, and waits 4 stable polls.
6. **Send button** is matched by exact label ("Send prompt", "Send message", "Send") or an
   unlabeled `send` resource id; if the tap is not verified the controller checks that the
   prompt really appeared in the chat instead of failing.
7. **Capture** keeps the last occurrence of the prompt, drops duplicated container text, removes
   header/footer controls that repeat at the same position on every page, and strips ChatGPT
   chrome (Copy, Share, Good response, ...).

## Autopilot
Running a task now holds the whole conversation: the task is sent with a one-line status rule,
ChatGPT's reply is captured, and AmitAI sends "Step N: continue ..." until ChatGPT ends a reply
with `TALKAI_STATUS_DONE` (max 8 rounds). A reply with no status line gets one nudge. The task is
marked **Completed** only on DONE; otherwise it is saved as **Paused** for review. A
**Stop ChatGPT run** button ends the run at the next screen read.

## File-working ChatGPT (v77)
The first message tells ChatGPT to edit the project files itself and end each reply with a short report (files changed, what was tested, what is left). The director judges progress from those reports and asks for verification before declaring done. Reply wait raised to 20 min; "Working…/Running…" banners count as still generating.

## Director (v76)
After every reply the app's own model reads the whole reply and returns JSON: `send` (the next, specific instruction), `done`, or `ask_user` (a question only the owner can answer; the task is paused with that question). If no model/key is available or it fails twice, the status-line fallback is used. Every follow-up is prefixed `Step N:` so the reply can be anchored.

## Verification
- `TalkAiGptResponse.test.ts`: 16 tests pass across TalkAiGptResponse + TalkAiDirector.
- Strict `tsc` passes for talkAiGpt / talkAiResponse / talkAi / automation; dashboard syntax OK.
- Kotlin changes were reviewed but **not compiled here**; build the APK and test on a phone.
