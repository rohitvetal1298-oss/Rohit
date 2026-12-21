# v106 — PDF attach in chat (step 1 of 2)

- Composer: new document button (next to +) picks up to 3 PDFs (max 14 MB each); chips show above the input.
- On Send, Gemini's native API reads each PDF once (text, tables, scans); the text travels with the message
  (`Message.docs`, capped at 60 000 chars per file) so follow-up questions work without re-uploading.
- Needs the Gemini provider + API key. If reading fails, the draft and the PDF stay so you can retry.
- Message bubble shows the PDF name chips.
- New: src/lib/chatDocs.ts, src/lib/chatDocsCore.ts, __tests__/ChatPdf.test.ts

Step 2 (next): create a PDF from the AI's answer and send it back into the chat.
