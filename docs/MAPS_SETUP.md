# Google Maps — setup (3 min, no sign-in)

Maps has no per-user login, so there is no token: it uses an **API key** from your own Google Cloud project.

1. Same project → **APIs & Services › Library** → Enable **Places API (New)**, **Routes API**, **Geocoding API**.
2. **Credentials › Create credentials › API key**. Under *API restrictions* pick those three APIs only.
   (Leave *Application restrictions* = None; an Android-app restriction would block the calls.)
3. AmitAI › Settings › Google Maps → paste the key → **Save key**.

The key is stored in the phone's private store (like the Google tokens), not in Settings, so it is never in a backup export.
Maps tools are read-only. Billing must be enabled on the project for these APIs (Google gives a monthly free credit).
