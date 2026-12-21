# Gemini multi-key rotation

Copy these files over the same paths in your project:

- src/lib/keyPool.ts        (NEW)  rotation + per-key cooldown
- src/api/openai.ts                retries a 429/401/403 with the next key
- src/types.ts                     new setting `extraKeys`
- src/screens/SettingsScreen.tsx   "Extra keys" box (one key per line)
- src/lib/backup.ts                extraKeys treated as a secret
- src/lib/scheduleTask.ts, App.tsx pass the key list to runAgent

Only the Authorization header changes between attempts. Chat history, memory,
schedules and tools are untouched.
