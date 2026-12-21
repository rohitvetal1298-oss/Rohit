# Shizuku Phase 7 — maximum power, PIN only where the device is at risk

## More power
New model tools (chat, Standard Voice and Gemini Live share them):
`get_cpu_usage`, `get_memory_usage`, `get_device_health` (battery, temperature, storage),
`get_recent_crashes`, `force_stop_app`, `manage_app` (uninstall / clear data / disable / enable),
`shizuku_shell` (any allowed command as an argv list), `shizuku_status`.

Native allowlist widened (ShizukuShellUserService.kt): svc, appops, content, logcat, top, ps, df, du,
uptime, ls, cat, id, ip, screencap, rm, mv, cp, reboot. Still never: sh, su, find, xargs, env, busybox.

## Three tiers (src/lib/shizukuPolicy.ts)
- **safe**: runs at once. Reading info, opening apps, Wi-Fi/Bluetooth/data toggles, brightness, stopping a normal app.
- **guarded**: needs the owner's PIN on the phone screen. Uninstall, clear data, disable apps, delete/move files,
  reboot/shutdown, change secure/global settings, screen size/density, content writes, am broadcast.
- **blocked**: never, even with the PIN. Touching AmitAI, SystemUI, Settings, Play services, Shizuku, phone;
  accessibility / ADB / provisioning settings; reboot to recovery/bootloader; deleting a whole storage root or
  anything outside /sdcard, /storage/emulated/0, /data/local/tmp; unknown programs and shells.
Unknown sub-commands of a powerful program are guarded (fail closed).

## The PIN (src/lib/systemGate.ts, src/components/SystemPinDialog.tsx)
- Reuses the app-lock PIN (Settings > App lock). No PIN set = guarded actions refused.
- Typed on the phone screen and checked in code. Never spoken to Gemini, never given to the model.
- The box shows the real command, not the model's description of it.
- Wrong PIN: box stays, 3 tries. Third wrong try stops the task and locks guarded actions for 5 minutes.
- Cancel or timeout (60 s): task stopped, 20 s cool-down so the model cannot loop dialogs.
- If AmitAI is in the background, it is brought to the front first.
- Prompt rule: on any refusal the model must stop and not reach the same effect another way.

## Known limits
- The PIN protects Shizuku tools. If the model tried the same harm by tapping through Settings screens in
  Action Mode, only the prompt rule stops it (taps are not command-classified).
- Jest and the Gradle build were not run here; policy, gate and parsers were run with Node (20 tests pass).
