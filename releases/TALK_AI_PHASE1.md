# Talk AI Mode — Phase 1

## Included

- Persistent Talk AI mode state (`amitai:talk-ai:v1`) using AsyncStorage.
- Local command parsing for explicit Talk AI enable/disable, pause/resume, and dashboard commands.
- Talk AI Dashboard available from the navigation drawer and from the Standard/Gemini Voice screen.
- The dashboard is presented as a React Native modal while VoiceMode remains mounted, so opening it does not intentionally tear down the active Gemini Live controller.
- Project and scheduled task records, optional scheduled timestamp, progress field, task status, and a bounded activity history.
- Task and mode state survives an app restart.

## Phase 1 boundaries

This phase is a persistent control/dashboard foundation. It does **not** yet automate typing into the ChatGPT Android app, capture complete GPT responses, execute queued project tasks, or fire scheduled tasks. Those are later phases. The UI explicitly labels queued tasks as saved, not as running or completed.

## Voice commands

- `Talk AI mode on` / `Talk AI mode chalu kar`
- `Talk AI mode off`
- `Talk AI pause`
- `Talk AI resume`
- `Talk AI dashboard kholo`

Gemini Live command handling occurs when its turn exchange is committed; Standard Voice handles the command locally before making a model request.
