/**
 * PDF attachments in chat (v106).
 *
 * The chat talks to Gemini through the OpenAI-compatible endpoint, which cannot
 * take a PDF. So a PDF is read once by Gemini's native endpoint (text, tables,
 * scans), and the text travels with the message. Every later turn of the chat
 * can then answer from it without re-uploading the file.
 */
import { Buffer } from 'buffer';
import type { ChatDoc, Settings } from '../types';
import { keysFor } from './keyPool';
import { generate, nativeBaseFrom, GeminiError } from './docsum/geminiNative';
import { readFileBytes } from './docsum/runtime';
export { docsToPrompt } from './chatDocsCore';

export interface PickedPdf {
  uri: string;
  name: string;
  size?: number;
}

/** Largest PDF sent in one request (base64 adds a third; Gemini allows ~20 MB inline). */
export const MAX_CHAT_PDF_BYTES = 14 * 1024 * 1024;
/** Stored text per document, so a big PDF cannot bloat the saved chats. */
export const MAX_DOC_CHARS = 60_000;
export const MAX_CHAT_PDFS = 3;

export const isGeminiChat = (s: Settings) => /generativelanguage\.googleapis\.com/i.test(s.baseUrl);

export const isPdfName = (name: string, mime?: string) =>
  /pdf/i.test(mime ?? '') || /\.pdf$/i.test(name);

/** Opens Android's file chooser for PDFs. Returns [] when cancelled. */
export async function pickChatPdfs(limit = MAX_CHAT_PDFS): Promise<PickedPdf[]> {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const P = require('@react-native-documents/picker');
  let res: any[];
  try {
    res = await P.pick({ type: [P.types.pdf], allowMultiSelection: limit > 1 });
  } catch (e: any) {
    if (P.isErrorWithCode?.(e) && e.code === P.errorCodes.OPERATION_CANCELED) return [];
    throw e;
  }
  const out: PickedPdf[] = [];
  for (const f of (res ?? []).slice(0, limit)) {
    if (!f?.uri) continue;
    const name: string = f.name || 'document.pdf';
    let uri: string = f.uri;
    // a content:// grant can disappear before Send is pressed; keep a private copy
    try {
      const copy = await P.keepLocalCopy({
        files: [{ uri: f.uri, fileName: `${Date.now()}-${name}` }],
        destination: 'cachesDirectory',
      });
      if (copy?.[0]?.status === 'success' && copy[0].localUri) uri = copy[0].localUri;
    } catch {}
    out.push({ uri, name, size: f.size ?? undefined });
  }
  return out;
}

const EXTRACT_PROMPT =
  'Extract the complete text of this PDF exactly as written, in reading order. ' +
  'Keep headings and lists. Write tables as markdown tables. ' +
  'For a picture, chart or diagram, add one short line in [square brackets] saying what it shows. ' +
  'If a page is a scan, read it. Do not summarise, translate or comment: output only the document text.';

/** Read one PDF with Gemini's native API and return its text. */
export async function extractPdfText(
  settings: Settings,
  pdf: PickedPdf,
  fetchImpl?: typeof fetch,
): Promise<ChatDoc> {
  if (!isGeminiChat(settings)) {
    throw new Error('PDF भेजने के लिए Settings में Gemini provider और उसकी API key चाहिए।');
  }
  const keys = keysFor(settings);
  if (!keys.length) throw new Error('पहले Gemini API key जोड़िए।');

  const bytes = await readFileBytes(pdf.uri);
  if (bytes.length > MAX_CHAT_PDF_BYTES) {
    throw new Error(
      `${pdf.name} बहुत बड़ी है (${(bytes.length / 1048576).toFixed(1)} MB). ` +
        `चैट में ${MAX_CHAT_PDF_BYTES / 1048576} MB तक की PDF जा सकती है; बड़ी फाइल के लिए Document Summary इस्तेमाल करें।`,
    );
  }
  const data = Buffer.from(bytes).toString('base64');
  const model = /^(models\/)?gemini/i.test(settings.model) ? settings.model : 'gemini-2.5-flash';

  let lastErr: any = null;
  for (const key of keys) {
    try {
      const out = await generate({
        key,
        model,
        parts: [{ inline_data: { mime_type: 'application/pdf', data } }, { text: EXTRACT_PROMPT }],
        maxOutputTokens: 60_000,
        temperature: 0,
        baseUrl: nativeBaseFrom(settings.baseUrl),
        timeoutMs: 300_000,
        fetchImpl,
      });
      if (out.blocked) throw new Error(`Gemini ने यह PDF पढ़ने से मना किया (${out.blocked}).`);
      const text = out.text.trim();
      if (!text) throw new Error('PDF में पढ़ने लायक टेक्स्ट नहीं मिला।');
      const truncated = text.length > MAX_DOC_CHARS;
      return {
        name: pdf.name,
        text: truncated ? text.slice(0, MAX_DOC_CHARS) : text,
        truncated: truncated || out.finishReason === 'MAX_TOKENS' || undefined,
      };
    } catch (e: any) {
      lastErr = e;
      // quota / overloaded / bad key → try the next key; anything else is final
      const st = e instanceof GeminiError ? e.status : 0;
      if (![0, 401, 403, 429, 500, 503].includes(st)) break;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('PDF पढ़ी नहीं जा सकी।');
}
