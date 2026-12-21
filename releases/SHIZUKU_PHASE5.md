# Shizuku Phase 5 — On-demand Accessibility Screen Reader

## Included
- Added a dedicated `ScreenReaderAccessibilityService`; the existing Action Mode service remains unchanged.
- The temporary service has no-op accessibility event handling and only exposes the active window root on explicit pull requests.
- Added `ReadScreen` and `FindText` React Native methods to `AmitShizuku`.
- Added a single-pending-task gate, bounded root-window retries, a 500-node traversal cap, and a 30-level traversal depth cap.
- The service is enabled only for the request and disabled again before the JS promise is resolved/rejected. If it was already enabled before the request, its prior state is preserved.
- The enabled-services list is edited through the Phase 4 policy, preserving every other service. The global Accessibility switch is turned off only when no services remain.
- Added TypeScript helpers `readScreenOnDemand()` and `findScreenText(query)`.
- Added JVM unit tests for single-task gating and stale-task cleanup.

## Verification
- AndroidManifest.xml, service XML, and strings.xml parse successfully.
- Manifest inspection confirms both the existing Action Mode service and the new temporary reader are declared.
- Gradle Kotlin compilation could not run because the Gradle distribution host was unreachable (`UnknownHostException: services.gradle.org`).
- Device-level Shizuku/accessibility verification remains required.
