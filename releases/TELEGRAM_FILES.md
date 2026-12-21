# Telegram public PDF finder

Four new Telegram tools. Login, session code and the existing tools (`telegram_chats`, `telegram_read`, `telegram_send`) are unchanged.

## What changed

| File | Change |
|---|---|
| `src/lib/telegramCore.ts` | Pure helpers: `isPdfDocument`, `clampLimits`, `parseFloodWait`, `dedupeFiles`, `safeFileName`, plus `scanForPdfs` (paging loop) and `forwardInBatches`, both testable with a fake client. |
| `src/lib/telegram.ts` | `searchPublic`, `findFiles` (paged, resumable), `prepareForward` + `forwardFiles`. Every call uses the existing client and `withClientTimeout`. |
| `src/lib/telegramJobs.ts` (new) | Background scan job: job id, progress, resume, one scan at a time, keep-alive service while running, snapshot saved to AsyncStorage. |
| `src/lib/telegramTools.ts` | `telegram_search_public`, `telegram_find_files`, `telegram_forward_files`, `telegram_job_status`, labels, confirmation dialog, `TELEGRAM_FILES_PROMPT`. |
| `App.tsx`, `geminiLiveAudioController.ts` | Prompt block added when Telegram tools are on. |
| `__tests__/TelegramFiles.test.ts` | 26 tests. |

`agentTools.ts` needed no edit: it already registers every tool in `TELEGRAM_TOOL_DEFS`, labels them through `telegramLabel`, and routes them through `executeTelegramTool`.

## Limits (enforced in code)

- 50 files per run (clamped 1–50).
- 100 messages per page, 1 s between pages, newest to oldest, server-side document filter, PDFs only (mime `application/pdf` or name ending `.pdf`).
- Forward in batches of 10, 2 s apart, at most 50 per run.
- FLOOD_WAIT up to 60 s is waited out (3 tries per page); longer stops the scan and reports the time.
- Forwarding is always confirmed on screen, built from the real chat name and the real file names/sizes looked up by message id. "Ask me less" mode does not skip it. It needs the app in the foreground and `telegramAllowSend` on.
- Protected chats (`noforwards`) and protected messages are skipped and reported.
- Never joins a group, never touches people or private chats (`User` entities are refused), no "download everything" mode, no shell path.
- Captions are cut to 200 characters and all output is wrapped in the untrusted-text fence.
- Duplicates removed by file id, or by name + size.
- If the document filter fails in a chat, the scan falls back to plain history, capped at 300 messages, and says so.

## Not done

- `destination: "drive"` is in the schema but returns a clear refusal. Saving Telegram bytes to Drive needs a bytes-upload helper in `drive.ts` that does not exist yet.

## Not verified

Unit tests (26) and the type-check of the new files pass on a computer. **None of this has been run on a phone.** Specifically unverified:

- GramJS behaviour inside React Native (`contacts.Search`, `getMessages` with `InputMessagesFilterDocument`, `forwardMessages`).
- Reading a public group's history without joining. Some supergroups refuse it; the scan then ends with `history_unavailable` and does not join.
- Real FLOOD_WAIT numbers. GramJS also waits by itself for short floods. Start with a small scan.
- The foreground service keeping a long scan alive, and resume after the app is killed.
- The real forward result and the confirmation dialog.
- An empty first filtered page triggers one capped plain-history pass, so a chat with truly no documents costs up to 3 extra pages.

Full suite: 16 tests in 8 suites fail, exactly the same 16 that fail on the untouched v104 zip (AutomationTools, GeminiLiveSessionManager, Puter, SettingsProviders, TalkAi, TalkAiGptResponse, VoiceLoop, geminiLiveSetup). No new failures; 26 new tests pass.
