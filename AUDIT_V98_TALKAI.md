# AmitAI Talk AI Audit — v99

## Changes
- Follow-up micro-audit found that a reply longer than the 48,000-character cap could be clipped but still marked complete. v99 marks such captures incomplete and records an explicit truncation warning; added a boundary test.
- ChatGPT composer discovery now considers accessibility `text`, `hint`, and `contentDescription`, including hint-only composer controls.
- When the composer is not initially exposed as an editable field, Talk AI focuses the identified control using its screen bounds and re-queries the accessibility tree before typing.
- Failure diagnostics now include the visible ChatGPT labels so the next device log is actionable.
- Saving a project task starts the bounded ChatGPT autopilot automatically when Talk AI is already enabled and not paused.
- Removed the second blocking “Run task?” confirmation after the user selects/saves a project task.
- ChatGPT remains foregrounded between autopilot rounds instead of switching back to AmitAI after every reply.
- Each autopilot round writes a progress event and updates the task's progress/last-message record.
- The independent director is now considered available when a provider key exists in the extra-key pool, not only when the primary key field is populated.
- Added unit tests for hint-only composer discovery and exclusion of disabled/password fields.

## Preserved
- Existing Shizuku/AIDL v97 correction is retained.
- No workflow files changed.
- No existing tests were deleted or weakened.
- No unrelated app features or database schemas changed.
- Autopilot remains bounded by the existing round limit and stop control.

## Validation
- v99 follow-up: TypeScript syntax transpilation and pure selector/capture-boundary runtime checks were rerun. Full Jest/tsc remain blocked by incomplete dependencies.
- TypeScript transpilation/syntax checks passed for all four changed TypeScript files.
- Composer helper runtime checks passed.
- Full `tsc --noEmit` and Jest were not run: dependency installation timed out before `typescript`, Jest, and React Native packages were installed.
- No Android Gradle build or physical-device Accessibility test was run.

## Remaining device/runtime requirements
- ChatGPT must be signed in, and AmitAI Action Mode plus its Accessibility service must be enabled.
- Android UI automation needs ChatGPT's composer to be exposed by the active Accessibility tree. This build improves hint-only focus, but only a device run can confirm the exact ChatGPT app version.
- The current Talk AI file path shares the project file to ChatGPT and captures reply text; it does not yet automatically download and replace the returned generated ZIP/file. Therefore end-to-end source-file application is not verified.
- Android lock-screen/Doze behavior can interrupt foreground UI automation. Do not treat the hourly ChatGPT audit as a substitute for an active device session.
