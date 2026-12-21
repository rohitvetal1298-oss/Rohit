# v108 — long PDFs (3000+ words) and equal work on ALL API keys

Problem: a whole 3000-word document in one reply / one tool call is cut off (maxTokens default 2048; a cut tool call is lost).

- New tool `write_pdf_report(topic, words?, language?, title?, instructions?, file_name?)`.
  The APP writes it: outline (1 call) -> every section as its own small call (~450 words each) -> one PDF.
  400-8000 words; 3000 words = 7 sections.
- Sections run in parallel (up to 6 at once) through the existing KeyScheduler: least-loaded key first,
  per-key rpm/tpm/day pacing, 429 -> that key is benched and another key takes the section, bad key -> dropped.
  10 keys behave like one key with 10x the limits. Cooldowns are shared with chat (keyPool).
- Works with Gemini (native API) and any OpenAI-compatible provider.
- `create_pdf` is now for short documents only (<~800 words); the model is told to use write_pdf_report for long ones.
- Chat key choice is now round-robin (keyPool.pickKey): every request starts one key after the last, so all keys are used
  equally instead of one key being drained first. Skips keys on cooldown as before. (Also affects Gemini Live key choice.)
- App: tool rounds raised to 3 when the PDF tool exists; if the model says nothing after the PDF is made, the bubble shows
  "PDF तैयार है 👇" instead of staying empty.
- Tests: __tests__/LongPdf.test.ts (equal spread over 10 keys, key failover, outline parsing, round-robin).
