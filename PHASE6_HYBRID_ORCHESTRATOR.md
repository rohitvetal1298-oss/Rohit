# Phase 6 — Hybrid Orchestrator

## Public API

React Native:

```ts
import { hybridFindAndTap } from './src/lib/shizuku';

const result = await hybridFindAndTap('Add to Cart');
```

Native bridge method: `AmitShizuku.findAndTap(query)`.

## Execution sequence

1. Verify Shizuku binder and permission.
2. Acquire the single pending screen-reader task gate.
3. Read the currently enabled Accessibility services.
4. Enable only `ScreenReaderAccessibilityService` if it was not already enabled.
5. Retry for the active window and locate a matching visible clickable node.
6. Restore the temporary service state before performing the action.
7. Re-check Shizuku permission and execute `input tap x y` through the Shizuku UserService.
8. In `finally`, best-effort restore the temporary service and clear the task gate.

The original `AmitAccessibilityService` and other enabled services are not intentionally removed by this flow. If the dedicated reader was already enabled before the request, it is left enabled.

## Limitations / safety

- This API selects the first visible matching node marked clickable; duplicate labels can therefore be ambiguous. Use a more specific query.
- Coordinates are the center of the node's screen bounds. Scroll containers and overlays can change between reading and tapping; this is not a transactional UI operation.
- Shizuku permission, active-window availability, and actual device behavior must be tested on a physical device.
- No Gradle build could be run in this environment because the Gradle distribution was not cached and network access to `services.gradle.org` failed.
