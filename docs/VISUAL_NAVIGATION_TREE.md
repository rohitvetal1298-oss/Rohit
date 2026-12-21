# Visual Navigation Tree (Teach Mode)

## Purpose

Teach Mode learns an app-specific navigation graph, not just isolated button coordinates. Each app profile contains named screen nodes. A child screen is connected to its parent with `parent_screen_id` and `entered_by` (the visible button/action used to navigate there).

## Workflow

1. `start_visual_teach_mode`
2. User opens the app's root screen and names it; call `capture_visual_screen` with `screen_name` only.
3. User manually opens a child screen. Capture it with the returned parent `screen_id` and the exact `entered_by` label.
4. Repeat for every screen/branch the user wants taught.
5. `get_visual_navigation_tree` reads one app or all app profiles.
6. `stop_visual_teach_mode` ends capture without deleting saved trees.

The capture call never clicks or navigates. The user manually navigates while teaching.

## Stored data

- App package and display label
- Screen name, screen digest, window title
- Parent screen ID and transition label
- Screen resolution
- Visible, enabled, clickable controls: sanitized label, view ID, class, normalized bounds
- Capture timestamp

Coordinates are advisory hints only. They are never sufficient authorization to tap. Future action code must reacquire a live Accessibility node, match its label/context and enabled/clickable state, and verify the intended outcome.

## Privacy and limits

- Password-containing screens are not captured.
- Editable controls and their contents are never stored.
- Email-like strings, phone-like strings and long numeric identifiers in labels are redacted.
- Maximum 30 app profiles, 120 screens per app and 160 controls per screen.
- Screen content is limited to Accessibility data; custom-drawn controls that expose no Accessibility metadata are not learned by this first implementation.
- App trees are local SharedPreferences data. No screenshot, cloud upload, Gemini call or OCR is added to the capture path.

## Current scope

This implements explicit screen capture and parent-child linking for Android apps, including Android Desktop Mode apps where Accessibility exposes the controls. Automatic discovery of every screen, visual OCR for unlabeled controls, and replaying learned coordinates are intentionally not implemented yet.
