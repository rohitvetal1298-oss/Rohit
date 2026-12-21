# v107 — create PDFs and get them back in the chat (step 2 of 2)

- Native module `AmitPdfModule.kt` (registered in AmitVoicePackage): draws the PDF with Android's StaticLayout,
  so Hindi/Devanagari joins and wraps correctly. Supports # headings, - bullets, 1. lists, **bold**, `code`, ``` blocks,
  | tables |, --- rules, hanging indents, page numbers, automatic page breaks.
  Files are written to filesDir/pdfs (covered by the existing "talkfile" FileProvider).
- AI tool `create_pdf(title, content, file_name?)`: "iska PDF bana do" → the model writes the full text, the PDF
  appears under its answer as a file card (Open / Share).
- "PDF" button under every finished answer: turns that answer into a PDF without asking the model again.
- New JS: pdfCore.ts (pure helpers), pdfMake.ts (native bridge), pdfTools.ts (tool). ExecuteResult.files + onFiles in runAgent.
- Needs a fresh native build (new Kotlin file). Kotlin was not compiled here — build and tell me any error.
- Tests: __tests__/PdfMake.test.ts. 8 older suites (16 tests) already failed in v105 and still do, unchanged.
