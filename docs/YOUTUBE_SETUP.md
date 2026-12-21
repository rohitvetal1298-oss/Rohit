# YouTube connection setup

प्रथम keeps YouTube credentials separate from Gmail, Calendar, Drive, Tasks and Keep.

## 1. Public YouTube API key

1. In Google Cloud Console, select the intended project and enable **YouTube Data API v3**.
2. Create an API key under APIs & Services → Credentials.
3. Restrict the key to **YouTube Data API v3** and configure the appropriate Android application restriction (package name and signing-certificate SHA-1) for the installed app.
4. Paste it in Settings → YouTube → Save YouTube API key.

This key is used only for public video search/metadata. It does not identify a signed-in channel or authorize private account data.

## 2. YouTube account OAuth

1. Configure the Google OAuth consent screen / Google Auth Platform for the same Google Cloud project.
2. Use the Android OAuth client ID already entered in Settings → Gmail. The app stores a separate YouTube refresh token and separate pending OAuth state.
3. Enable **YouTube Data API v3**.
4. Add the Google account as a test user while the OAuth app is in Testing.
5. In Settings → YouTube, tap **Connect YouTube account** and approve the YouTube read-only permission.

The app requests only `https://www.googleapis.com/auth/youtube.readonly`. It does not request upload, channel management, or YouTube force-SSL permissions.

## Important Google restrictions

- OAuth testing mode can limit access to listed test users and cause refresh tokens to expire after seven days. Move to production and complete Google's verification requirements before broad distribution.
- Google may show an unverified-app warning or block access depending on consent-screen status, scope classification, account policy, and project configuration. The app cannot bypass Google's review or Workspace administrator restrictions.
- If YouTube read-only scope requires verification for the intended release, submit the app through Google's OAuth verification process. Do not add broader scopes to try to avoid verification.
- API keys and OAuth tokens are independent. Removing/revoking one YouTube credential does not disconnect other Google services.
