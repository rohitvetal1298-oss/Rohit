# Shizuku Phase 4 — Safe Accessibility Toggle

This phase adds explicit React Native methods on `NativeModules.AmitShizuku`:

- `getAmitAccessibilityState()` — read-only inspection.
- `enableAmitAccessibility()` — adds only `com.amit.ai/com.amit.ai.automation.AmitAccessibilityService` to `enabled_accessibility_services`, then enables the global switch if needed.
- `disableAmitAccessibility()` — removes only AmitAI's component. It sets `accessibility_enabled=0` only when the resulting enabled-service list is empty.

All settings access is performed through the existing Shizuku shell UserService on the module's IO coroutine scope. The commands use argv arrays (`settings get/put/delete secure`) and do not invoke a shell interpreter. Other services, including TalkBack, are retained in their original order. The service is never toggled automatically at app startup; callers must explicitly invoke enable/disable.

The policy is isolated in `AmitAccessibilityTogglePolicy` and has unit tests for preservation, deduplication, last-service behavior, null values, and short component notation.

## Verification limits

The Gradle unit-test task could not start in this environment because the Gradle 9.4.1 distribution could not be downloaded (`UnknownHostException: services.gradle.org`). Physical-device verification is still required. The code does not claim a successful Android build or phone test.
