# Notifications (WhatsApp, SMS, OTP …) — setup

No Google sign-in. Android has its own permission for this.

1. AmitAI › Settings › Notifications → **Turn on notification access** → find प्रथम → switch on.
   If Android says the setting is *restricted* (apps installed from an APK file): phone Settings › Apps › प्रथम › ⋮ › **Allow restricted settings**, then try again.
2. Keep **Let the assistant read my notifications** on.

Then ask, for example: “koi notification aaya?”, “WhatsApp pe kya aaya?”, “koi OTP aaya?”.

How it works: a notification listener (Kotlin) saves each new notification (app, title, text, time) in the app's private storage.
At most 300 notifications and nothing older than 48 hours are kept. Ongoing ones (calls, music, timers) and group headers are skipped.
The assistant only reads: it cannot reply to, open or dismiss a notification. Turning the switch off stops saving; **Clear saved notifications** erases what was kept.

Things to know:
- What you ask about (including an OTP) is sent to your AI provider like any other message.
- Android 15+ hides one-time codes from notification listeners on many phones; the assistant then says the content was hidden. Messages from WhatsApp etc. are not affected.
- The summary is made when you ask, not the moment each notification arrives.
