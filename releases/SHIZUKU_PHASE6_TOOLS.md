# Shizuku Phase 6 — Shizuku is now actually used by the tools

## Problem
Phases 1–5 built the Shizuku native module and `src/lib/shizuku.ts`, but only the
Settings screen imported it. Every tool the AI could call (`tap_at`, `tap_element`,
`tap_index`, `scroll_screen`, `press_back`, `system_button`) still went through the
Accessibility service, and Gemini Live had no tool at all for CPU / RAM / background apps.

## Roles after this change
- **Accessibility = eyes only** (reads text, elements, bounds, digest).
- **Shizuku = hands** (`input tap/swipe/keyevent`, `cmd statusbar`) and **system info** (`dumpsys`).

## New files
- `src/lib/shizukuCore.ts` – pure parsers/helpers (`dumpsys cpuinfo`, `dumpsys meminfo -s`, swipe path, bounds).
- `src/lib/shizukuInput.ts` – Shizuku-first tap / element tap / numbered tap / scroll / back / home / recents / notifications.
  Returns `null` when Shizuku is not ready so the old accessibility path runs (nothing breaks with Shizuku off).
- `src/lib/shizukuTools.ts` – model tools: `get_cpu_usage`, `get_memory_usage`, `force_stop_app`, `shizuku_status`,
  plus `SHIZUKU_SYSTEM_PROMPT`.

## Changed files
- `automationTools.ts` – the tap/scroll/back/system cases try Shizuku first; rule 17 added to the prompt.
- `agentTools.ts` – advertises/executes the Shizuku tools (chat, Standard Voice and Gemini Live share this registry).
- `geminiLiveAudioController.ts` – adds `SHIZUKU_SYSTEM_PROMPT` to the live system instruction.

## Safety kept
- Before every Shizuku tap the screen is read once; a sensitive screen (password / payment) is still refused (`blocked`).
- `tap_index` re-finds the control by label + class + distance when the screen changed; otherwise returns `mark_stale` with the fresh list. No blind coordinate taps.
- `force_stop_app` refuses AmitAI, SystemUI, Settings, Play services, Shizuku and the phone app.
- No Kotlin change: the existing allowlist already contains `input`, `cmd`, `am`, `dumpsys`.

## Not changed on purpose
- `type_text` / `fill_fields` still use accessibility (Shizuku `input text` cannot type Hindi/Unicode).
- Horizontal scroll (left/right) still uses accessibility.

## Verification
- Parsers and helpers run with Node on sample `dumpsys` text; new files type-check (with React Native stubbed).
- Jest and the Gradle/APK build were NOT run here (no node_modules / no network). Device test needed.
