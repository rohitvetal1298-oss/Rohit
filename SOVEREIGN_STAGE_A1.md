# Sovereign · Stage A · Part 1 — shared (key, model) cooldown matrix

## What changed
`src/lib/keyMatrix.ts` (new, pure TypeScript) is now the ONE place that knows which API key may serve which model.
`src/lib/keyPool.ts` keeps every old export and signature (chat, Gemini Live, long PDF, lecture notes, web agent keep working) but delegates to it.
`src/lib/docsum/keyScheduler.ts` (long-job scheduler) now uses the same 503 / 429 rest times and reports 503 into the shared matrix through its existing `Health` bridge.

| HTTP | what happens |
|---|---|
| 429 | only that (key, model) rests: Google's own "retry in ..." hint if the text has one, else **45 s**; same model continues at once on the next healthy key |
| 503 / overloaded | that (key, model) rests **20 s**; when 2 different keys were busy on one model inside 60 s, `reportKeyOutcome(...).switchModel` is true and `nextLadderModel(ladder, model, keys)` gives the next model with a ready key |
| 401 / 403 / "API key not valid" | the key is flagged invalid for **all** models (1 h, then looked at again); nothing throws, running missions just skip it |

Round-robin is kept: each pick starts one key after the last key that served that model. Persistence keeps the old `amitai:keypool:v1` shape (old files still load).
The model ladder is the existing Settings -> Web access list (`webAgentModels`, `modelLadder.ts`); no UI file was touched.
Log tag: `[JarvisSovereign] KeyMatrix | ...` (key fingerprints only, never a key).

## Behaviour differences to know
- A 429 without a hint now rests 45 s (was 65 s), as in the spec. A hint from Google still wins (the existing LiveKeyPool test keeps passing by design).
- `isRotatable` now also returns true for 503 / overloaded, so chat and Live rotate to the next key on a busy model.
- A 401/403 key used to rest per model; now it rests for every model.

## Files
New: `src/lib/keyMatrix.ts`, `__tests__/KeyMatrix.test.ts`. Changed: `src/lib/keyPool.ts`, `src/lib/docsum/keyScheduler.ts`. No UI files.

## Test
`npm test -- KeyMatrix LiveKeyPool DocSum`. (The pure matrix logic was also run directly under Node here; Jest itself is not installed in this sandbox.)
