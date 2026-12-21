# Verified Visual Learning

## Scope

The first learning release is intentionally limited to the YouTube-style Skip Ad
workflow. Generic taps are not learned because a generic screen transition does
not prove the intended business outcome.

## Save gate

A Skip Ad pattern is saved only when all of these conditions are true:

1. The target label is in the supported Skip Ad label set and is an exact, unique visible match.
2. The screen contains independent advertisement context (for example, Advertisement, Ad 1 of 2, or Sponsored); a bare Skip label is not sufficient.
3. The foreground package is unchanged.
4. The accessibility-tree digest changed after the tap.
5. The exact target label is no longer present.
6. No known ad UI marker remains in the post-action tree.
7. The captured element is clickable, enabled, non-password, and has valid on-screen bounds.

If any condition is missing, no verified pattern is saved and Skip Ad is not
reported as successful. A visible target after the tap or an unproven ad-state
transition is recorded as a failed observation. An unreadable post-action screen
is an unknown result, not success.

## Intent-to-action safety

- The dedicated `skip_ad` action reads the current screen, requires independent ad context, locates exactly one enabled Skip control, then re-reads the live tree before tapping.
- Skip Ad requires an exact, unique Skip control plus independent ad context.
- A bare Skip control is ambiguous (for example, it could mean Skip intro) and is
  not tapped without independent ad context.
- The Back action is blocked while ad context or a Skip-like control is visible.
  Back is never a substitute for Skip Ad.
- AutoTapWatcher also requires independent ad context before dispatching a tap.
- Disabled or invisible targets are never tapped; a disabled clickable parent
  cannot fall through to a coordinate gesture.

## Memory states

- `verified`: eligible for lookup only when confidence is at least 0.85 and the
  failure count is zero.
- `unverified`: a failed attempt has no successful verified record.
- `needs_reverification`: a previously verified record failed once; it is no
  longer returned as a hint.
- `quarantined`: two failures or explicit invalidation; never returned as a hint.

A subsequent fully verified Skip Ad action can refresh the record. Explicit
invalidation is stored as quarantine until a new verified action replaces it.

## Performance

- The store is local and bounded to 120 records.
- `SharedPreferences.apply()` schedules persistence asynchronously.
- Memory lookup is a bounded in-process JSON scan; no Gemini/API request is made.
- AutoTapWatcher takes a pre-action accessibility fingerprint only after a rule
  actually finds a matching target, not on every accessibility event.
- No screenshot/OCR or additional Gemini call is added to the fast path.

## Important limitation

Coordinates are advisory metadata only. They must never be used by themselves to
dispatch a gesture. Each action must locate a fresh, visible, enabled accessibility
target first. If the UI cannot be verified, automation must stop or ask the user.
