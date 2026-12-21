# Talk AI Phase 3 — User-confirmed task execution

## Delivered
- Added a task runner to the Talk AI task queue.
- Each eligible queued, paused, or failed task can be reviewed and explicitly approved before it is sent to ChatGPT.
- Future scheduled tasks are blocked until their scheduled time; the app does not claim to run scheduled tasks in the background.
- Task status is persisted through running → completed or failed, with progress and a bounded reply/error excerpt in the task card.
- Successful execution requires the Phase 2 ChatGPT accessibility capture to verify a complete reply. Partial or timed-out captures are not marked completed.
- Existing task records remain readable; no Room schema, Android accessibility service, CI workflow, or sensitive-data redactor changes are needed.

## Safety boundary
This phase sends one saved task prompt to the ChatGPT app and captures its reply. It does not interpret the reply as executable instructions, click arbitrary UI controls, install apps, purchase items, send messages to third parties, or execute a multi-step plan without review. The user must confirm each task run.

## Device requirements
- ChatGPT Android app installed and signed in.
- AmitAI Talk AI Mode enabled and not paused.
- AmitAI Action Mode and its Android Accessibility service enabled.
- ChatGPT composer, Send control, and reply text exposed to Accessibility.

## Verification status
- Source-level change review and ZIP integrity check are performed for this package.
- Full Jest, full TypeScript project check, Android Gradle/APK build, and real-device automation are not claimed unless separately run and reported.
