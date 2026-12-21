# Verified Visual Memory (v1)

## Safety contract
- A dispatched click is not, by itself, a learning signal.
- `tap_element` is learned only when the same package remains foregrounded, the screen fingerprint changes, and the exact target label is absent from the fresh post-action accessibility tree.
- `AutoTapWatcher` uses the same strict post-click check asynchronously (700 ms later). It never blocks the accessibility event callback for learning.
- Failed, blocked, ambiguous, unchanged, unreadable, or unverified actions are not stored.
- Password fields and sensitive screens remain excluded by the existing automation policy.

## Stored data
Local `SharedPreferences` stores at most 120 compact entries: package, label, normalized target bounds/center, view ID, class, timestamp, and verification reason. No screenshots, screen text dumps, account data, or credentials are stored.

## Runtime/performance
- Lookup is an in-memory-sized JSON scan over at most 120 entries and runs only while returning clickable elements or a find result.
- Writes use `SharedPreferences.apply()` (asynchronous disk persistence).
- AutoTapWatcher verification runs on its existing HandlerThread after the action; it does not delay Gemini Live audio or the UI thread.
- Coordinates are advisory hints only. They never trigger a tap. Every future action must resolve a fresh live Accessibility target; the existing `ACTION_CLICK` path remains preferred over coordinate gestures.

## Current limitation
The verifier uses disappearance of the exact label plus a same-app screen transition as a conservative proxy for success. This is strong for controls such as “Skip Ad” that disappear after activation, but it intentionally will not learn controls whose label remains visible or whose outcome cannot be confirmed.
