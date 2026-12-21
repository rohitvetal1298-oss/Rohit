# Google Drive — setup (2 min, after Gmail works)

1. Same Google Cloud project → **APIs & Services › Library › Google Drive API › Enable**.
2. Same Android Client ID as Gmail.
3. AmitAI › Settings › Google Drive → **Connect Drive** → same account → Allow.

Drive has its own sign-in and its own token; Gmail, Calendar and Drive never overwrite or revoke each other.
Scope: `drive` (full). Overwriting text and trashing always ask on screen first. Nothing is deleted permanently (trash keeps files 30 days).
