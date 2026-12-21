# Gmail tool — one-time setup (≈5 min, free)

1. console.cloud.google.com → new project → **APIs & Services › Library › Gmail API › Enable**.
2. **OAuth consent screen** (External). Add your Gmail as a *Test user*.
   Then press **Publish app** (In production). Unverified is fine for personal use;
   in "Testing" mode Google logs you out every 7 days.
3. **Credentials › Create credentials › OAuth client ID › Android**
   - Package name: `com.amit.ai`
   - SHA-1: `5E:8F:16:06:2E:A3:CD:2C:4A:0D:54:78:76:BA:A6:F3:8C:AB:F6:25`
     (the debug.keystore this repo builds with; if you switch keystore, use its SHA-1)
4. Copy the Client ID → AmitAI › Settings › Gmail → paste → **Connect Gmail**.
   Choose your account, press "Advanced › Go to AmitAI (unsafe)" (appears because the app is unverified), Allow.

Scopes: gmail.readonly + gmail.compose. No delete, no label changes.
"Allow sending" is OFF by default (drafts only); when ON, every send shows the full message for approval.
