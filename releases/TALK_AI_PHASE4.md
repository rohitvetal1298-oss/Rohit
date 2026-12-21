# Talk AI Phase 4 — Scheduled Work

## Delivered
- Talk AI scheduled tasks are mirrored into the existing Android AlarmManager scheduler as one-shot alarms.
- The existing scheduler remains the single source of native alarms; Talk AI alarms are merged with existing app schedules instead of replacing or bypassing them.
- At the scheduled time, the registered Headless JS task marks the Talk AI task as `due`, persists progress and activity, and posts a notification.
- The dashboard shows the due state and offers `Resume task with ChatGPT`.
- Tasks missed while the phone was powered off are recovered on the next app launch and marked due.
- App launch, Talk AI enable/pause changes, task creation and task completion/failure reconcile the native alarm set.
- Android notification permission is requested before creating a scheduled task. Exact-alarm access is requested where Android requires it; if not granted, Android's inexact idle alarm fallback may run late.

## Important execution boundary
ChatGPT Android app automation requires a foreground, visible UI and Android Accessibility. Android does not allow this UI-driven workflow to reliably run invisibly from a Headless JS task. Therefore the alarm/background phase marks the task due and notifies the user; the actual ChatGPT prompt is sent only after the user opens AmitAI and taps Resume. This avoids claiming that a background ChatGPT run occurred when it did not.

## Persistence and recovery
- Task state is persisted in AsyncStorage before notification delivery.
- The native scheduler persists alarm entries and restores them after reboot/app update.
- Missed one-shot tasks are recovered as due on the next app launch.
- A due task is not automatically marked completed. It must be explicitly resumed and successfully captured by Phase 2/3.

## Verification
- Added unit tests for alarm projection and due-state transition.
- ZIP integrity and targeted TypeScript checks are run for this package.
- Full Jest, Android Gradle/APK build, and real-device alarm/notification verification are not claimed unless separately run.
