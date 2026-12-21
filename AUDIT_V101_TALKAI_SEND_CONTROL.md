# AmitAI v101 — Talk AI icon-only Send control audit

## Source defect found
`pickSendControl()` previously converted an unlabeled accessibility node resource ID (for example `send_button`) into its `text` field. `tapSend()` then passed that ID to `tapElement()`, but the Android implementation of `tapElement()` searches visible text and content descriptions, not resource IDs. The selector could therefore identify the Send node yet be unable to activate it.

## Minimal fix
- `src/lib/talkAiResponse.ts`: return actual visible text/content-description separately from the node bounds; do not pretend the resource ID is a visible label.
- `src/lib/talkAiGpt.ts`: for a label-less Send node, validate its accessibility bounds and tap its center with `tapAt()`. If bounds are absent/invalid, stop without submitting. Labeled controls continue to use exact-label `tapElement()`.
- `__tests__/TalkAiGptResponse.test.ts`: assert that icon-only Send selection preserves bounds and does not misreport the resource ID as text.

## Existing build-log finding
GitHub Actions run #98 (`50104406227`, 2026-12-17) failed at `ShizukuController.kt:42:33`: the pre-v100 source passed `ShizukuShellUserService::class.java` where the `ComponentName(String, String)` overload requires a String. v100 already changes this to `.class.java.name`; the AIDL remains in the v97 corrected form. No workflow file was changed.

## Checks
- ZIP integrity: run after packaging.
- Focused Jest / full TypeScript: not run because `node_modules` is absent in the supplied ZIP/runtime.
- Android Gradle: not run because the wrapper exists but Gradle 9.4.1 is not cached locally; this environment has no confirmed dependency availability.
- Physical Android UI test: not run; icon-only Send tap and full Talk AI multi-round behavior still require a device.
