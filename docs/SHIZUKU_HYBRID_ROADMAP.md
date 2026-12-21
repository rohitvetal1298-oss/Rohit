# Shizuku-First Hybrid Automation Roadmap

## Completed source phases

### Phase 1 — Shizuku bootstrap
- Shizuku API and provider dependencies at 13.1.5.
- Android package visibility for `moe.shizuku.privileged.api`.
- `ShizukuProvider` registered with `${applicationId}.shizuku`.

### Phase 2 — Binder and permission controller
- Lifecycle-safe binder received/dead and permission-result listeners.
- Shizuku availability and runtime permission bridge exposed as `NativeModules.AmitShizuku`.
- Permission is checked before privileged execution.

### Phase 3 — Shizuku shell execution engine
- Uses the documented Shizuku `UserService` approach rather than depending on the deprecated/private `newProcess` API.
- Executes argument arrays directly with `ProcessBuilder`; it does not interpolate dynamic values into `sh -c`.
- Captures stdout and stderr concurrently, waits for exit status, enforces a timeout, and caps retained output.
- Exposes tap, swipe, key event, app launch, force-stop, and text input helpers to TypeScript.
- Command executable allowlist: `input`, `am`, `monkey`, `settings`, `pm`, `wm`, `cmd`, `getprop`, and `dumpsys`. Shell interpreters are rejected.
- Shizuku runs with its granted shell identity (normally UID 2000), not root.

## Remaining phases

4. Add safe read-modify-write Accessibility toggle that preserves every other enabled service.
5. Refactor the existing Accessibility service into one-shot FindText/ReadScreen tasks with zero idle event work.
6. Add hybrid orchestration with strict timeout and `finally` cleanup; perform Shizuku taps only after Accessibility is disabled.
7. Add JVM/unit tests and run CI build; validate on a physical Android device with Shizuku started.

## Safety constraints

- Do not change Accessibility settings in Phase 3. The existing Accessibility service and Action Mode remain unchanged.
- Never overwrite the complete `enabled_accessibility_services` value without preserving other component IDs.
- Do not execute shell interpreters or build shell command strings from user-provided text.
- A physical device test is required before treating Shizuku execution as verified.
