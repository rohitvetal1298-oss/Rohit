# Google Calendar — setup (2 min, after Gmail works)

1. Same Google Cloud project as Gmail → **APIs & Services › Library › Google Calendar API › Enable**.
2. Same Android Client ID as Gmail (nothing new to create).
3. AmitAI › Settings › Google Calendar → **Connect Calendar** → same account → Allow.

Calendar has its own sign-in and its own token. Gmail and Calendar never overwrite or revoke each other.
Scope: `calendar` (full: view, add, edit, delete). Deleting always asks on screen first.
