# Fast taps: numbered elements, batch, smart wait

Idea borrowed from OpenPhoneUse (MIT, https://github.com/joungminsung/OpenPhoneUse).
The code here is written for this app; the old tools were not changed.

## New tools (model side)

| Tool | What it does |
|---|---|
| `get_screen_marks` | Numbers every tappable element 1..N (reading order) and lists plain texts. |
| `tap_index` | Taps element N. The phone re-finds it on the LIVE screen first (`MarkPolicy.matchLive`). Gone or app changed -> nothing is tapped, `mark_stale` + the fresh list come back. When the screen changes, `data.screen` already holds the new numbered list. |
| `batch_actions` | Up to 8 steps in one model call (`open_app`, `open_url`, `tap_index` as first step only, `tap_element`, `tap_at`, `type_text`, `scroll_screen`, `press_back`, `system_button`, `wait`). Stops at the first non-success. |
| `look_at_screen {marked:true}` (Live mode) | Screenshot with numbered boxes drawn on it; `data.marks` has the same list. |

## Fallbacks (the old behaviour stays)

1. `tap_element`, `tap_at`, `get_clickable_elements`, `get_screen_content`, `waitForIdle` are untouched.
2. `tap_index` uses a real touch at the live centre; if Android refuses the touch it tries `ACTION_CLICK` on the node.
3. If the screen did not change after the smart wait, it waits once more with the OLD `waitForIdle(300, 1500)` before calling it `no_visible_change`.
4. `AutomationState.smartSettle = false` (bridge: `AmitAutomation.setSmartSettle(false)`) makes the new tools use the old wait only.
5. An older native build without these methods: `get_screen_marks` returns the plain clickable list, `tap_index` says "use tap_element or tap_at", `look_at_screen {marked}` sends a plain picture.
6. The system prompt (rule 16) tells the model to use the old tools exactly as in rule 3 when numbering fails.

## Safety kept

`tap_index` applies the same guards as `tap_element`: sensitive screens blocked, password boxes never numbered, destructive labels need `request_user_confirmation`, Skip needs ad context. Marks are plain values, never accessibility nodes.

## Check on the phone (not run in CI)

1. Turn the accessibility service off and on once (screenshot capability).
2. Action Mode on. Ask: "YouTube kholo aur search pe tap karo".
3. Expect `get_screen_marks` then `tap_index`; the result must carry `data.screen`.
4. Scroll a list, then `tap_index` an old number: expect `mark_stale` and no tap.
5. Compare time per step with the old tools (the result has `duration_ms`).
