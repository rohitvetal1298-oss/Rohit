# AmitAI Shizuku Hybrid Audit — v94 review / v95 corrections

## Findings

### High severity — private screen contents could be returned

The v94 `collectVisibleNodes()` copied raw `node.text` / `contentDescription` into the React Native result. It did not reject editable or password nodes and did not apply the existing `VisualTreePolicy` PII redaction. This could expose password-field contents, OTP-like values, email addresses, phone numbers, or long numeric identifiers to the JS layer.

**v95 correction:** visible text now passes through `VisualTreePolicy.safeVisibleText()` with the node's `isEditable` and `isPassword` flags. The shared policy removes editable/password contents and redacts PII/sensitive labels.

### Functional reliability — labels often belong to non-clickable child nodes

In v94, `FindTextAndTap` only treated the text-bearing node itself as clickable. Android UI commonly places a label in a non-clickable TextView inside a clickable button or row, so valid targets could be missed.

**v95 correction:** the reader now walks up to eight parent nodes and uses the nearest enabled clickable ancestor's bounds for the Shizuku tap.

### Lifecycle reliability — request gate could remain occupied

If the React Native module was invalidated and its coroutine was cancelled before its body started, the coroutine's `finally` block might never run, leaving the process-wide request gate occupied.

**v95 correction:** completion handlers now clear the request gate even when a task is cancelled before its body starts. Existing `finally` cleanup remains in place.

## Preserved behavior

- Shizuku remains the execution engine for tap/swipe/key input.
- The dedicated Screen Reader remains separate from the pre-existing AmitAccessibilityService.
- The flow still restores the temporary Screen Reader before the Shizuku tap.
- The original Accessibility services are not intentionally removed by the hybrid flow.
- Shell commands remain argv-based and subject to the executable allowlist.

## Checks performed

- ZIP integrity: checked after packaging.
- AndroidManifest and Screen Reader XML: parsed successfully.
- Kotlin compilation: pure policy/gate/visual-policy source files compiled with local `kotlinc`.
- Static audit checks: privacy-policy use, editable/password filtering, clickable-ancestor resolution, completion cleanup, and Shizuku tap path all passed.

## Not verified

- Full Android Gradle/Kotlin compilation was not possible because the Gradle wrapper could not download Gradle 9.4.1 (`UnknownHostException: services.gradle.org`).
- React Native TypeScript compilation was not run because project `node_modules` are not present in this environment.
- No physical-device tests were run. Shizuku binder binding, secure settings writes, service activation timing, and real UI tap coordinates still require testing on the target Android phone.
