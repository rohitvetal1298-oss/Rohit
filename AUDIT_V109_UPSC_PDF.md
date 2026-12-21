# v109 — UPSC Hindi notes PDF (HTML/CSS template) — Parts 1-3 (complete)

Part 1: `src/lib/upscPdfTemplate.ts` — UpscNotes schema, normalizeUpscNotes(), renderUpscHtml() (A4, navy/amber/slate,
@page header + "Page X of Y" via counter(page)/counter(pages), page-break rules, SVG sanitiser). Tests: __tests__/UpscPdfTemplate.test.ts.

Part 2 (native wiring):
- Kotlin `AmitPdfModule.createHtmlPdf(html, fileName)`: system WebView (JS off, network blocked) + `android.print.AmitHtmlPdfPrinter`
  (PrintDocumentAdapter -> file, margins = CSS @page margins). Old `createPdf` untouched.
- Fonts bundled in android/app/src/main/assets/fonts: NotoSansDevanagari-VF.ttf, Hind-Regular/Bold.ttf (SIL OFL; licence texts included).
- `pdfMake.ts`: createPdfFromHtml(), createUpscNotesPdf() (falls back to the old text PDF if the WebView path is missing/fails).
- Same HTML also renders with `weasyprint notes.html notes.pdf` (checked: fonts embedded, header, "Page 2 of 4", notes margin).

NOT verified here: Kotlin was not compiled; WebView margin boxes (@page header/footer) need a current Android System WebView
(Chrome 131+). If header/footer are missing on a phone, update "Android System WebView" and tell me.

Part 3 (agent wiring):
- `pdfTools.ts`: new tool `create_upsc_notes_pdf` (flat Gemini-safe schema = UPSC_NOTES_JSON_SCHEMA + file_name). Accepts the fields
  directly, wrapped in {notes}, or as a JSON string. Returns the saved file as a chat file card; says so when it fell back to plain layout.
- `agentTools.ts`: label only. `upscCore.ts`: one persona rule (Devanagari only, no tool name) telling the model when to ask for the PDF.
- Tests: PdfMake.test.ts (+8 across Part 2/3), UpscPdfTemplate.test.ts (8). PDF+UPSC suites: 31/31 pass.
- Full suite: 8 old suites / 16 tests fail exactly as before (same files as the untouched v108 zip); `tsc` shows the same 18 old errors
  (one is in __tests__/LongPdf.test.ts line 34). No new failures.
- Still unverified: Kotlin compile, WebView header/footer on a real phone (needs Android System WebView 131+).
