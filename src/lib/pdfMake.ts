/**
 * Creating, opening and sharing PDFs (v107). The PDF itself is drawn by the
 * Kotlin module AmitPdf with Android's text engine, so Hindi renders correctly.
 */
import { NativeModules } from 'react-native';
import { ChatFile, PDF_MIME, safePdfName, stripLeadingTitle, titleFromText } from './pdfCore';
import { normalizeUpscNotes, renderUpscHtml, type UpscNotes, type UpscSection } from './upscPdfTemplate';

const Mod: any = NativeModules.AmitPdf;
export const hasPdfMaker = !!Mod?.createPdf;
/** v109: native HTML -> PDF (WebView). Older builds only have createPdf. */
export const hasHtmlPdfMaker = !!Mod?.createHtmlPdf;

/** Where the Kotlin build bundles the Devanagari fonts (android/app/src/main/assets/fonts). */
export const ANDROID_FONT_BASE = 'file:///android_asset/fonts';

export async function createPdfFromText(
  content: string,
  opts: { title?: string; fileName?: string } = {},
): Promise<ChatFile> {
  if (!Mod?.createPdf) throw new Error('PDF बनाने के लिए ऐप का नया build चाहिए।');
  const text = String(content ?? '').trim();
  if (!text) throw new Error('PDF के लिए कोई टेक्स्ट नहीं है।');
  const title = (opts.title || titleFromText(text)).trim();
  const r = await Mod.createPdf(title, stripLeadingTitle(text, title), opts.fileName || safePdfName(title));
  return {
    name: String(r.name),
    uri: String(r.uri),
    mime: PDF_MIME,
    pages: typeof r.pages === 'number' ? r.pages : undefined,
    size: typeof r.size === 'number' ? r.size : undefined,
  };
}

function toChatFile(r: any): ChatFile {
  return {
    name: String(r.name),
    uri: String(r.uri),
    mime: PDF_MIME,
    pages: typeof r.pages === 'number' ? r.pages : undefined,
    size: typeof r.size === 'number' ? r.size : undefined,
  };
}

/** Print-ready HTML (see upscPdfTemplate.ts) -> PDF on the phone, offline. */
export async function createPdfFromHtml(html: string, opts: { fileName: string }): Promise<ChatFile> {
  if (!Mod?.createHtmlPdf) throw new Error('HTML से PDF बनाने के लिए ऐप का नया build चाहिए।');
  if (!String(html ?? '').trim()) throw new Error('PDF के लिए कोई HTML नहीं है।');
  return toChatFile(await Mod.createHtmlPdf(html, opts.fileName));
}

/** The same notes as plain markdown, for the old text-only PDF maker (fallback). */
export function upscNotesToMarkdown(n: UpscNotes): string {
  const L: string[] = [`# ${n.title}`, ''];
  const meta = [n.gsPaper, n.syllabusTopic].filter(Boolean).join(' | ');
  if (meta) L.push(`**${meta}**`, '');
  if (n.summary) L.push(n.summary, '');
  const list = (h: string, a: string[]) => a.length && L.push(`## ${h}`, ...a.map(x => `- ${x}`), '');
  list('प्रीलिम्स तथ्य', n.prelimsFacts);
  list('महत्वपूर्ण अनुच्छेद / तथ्य', n.importantArticlesOrFacts);
  list('मेन्स दृष्टिकोण', n.mainsAngles);
  n.sections.forEach((s: UpscSection) => {
    L.push(`## ${s.heading}`);
    (s.paragraphs ?? []).forEach(p => L.push(p, ''));
    (s.bullets ?? []).forEach(b => L.push(`- ${b}`));
    (s.keyFacts ?? []).forEach(k => L.push(`- **${k.label}:** ${k.value}`));
    if (s.table) {
      if (s.table.headers.length) L.push(`| ${s.table.headers.join(' | ')} |`, `|${s.table.headers.map(() => '---').join('|')}|`);
      s.table.rows.forEach(r => L.push(`| ${r.join(' | ')} |`));
    }
    if (s.prelimsBox) L.push('', `> प्रीलिम्स: ${s.prelimsBox}`);
    if (s.mainsBox) L.push('', `> मेन्स: ${s.mainsBox}`);
    L.push('');
  });
  n.practiceQuestions.prelimsMcqs.forEach((q, i) => L.push(`${i + 1}. ${q.question}`, ...q.options.map((o, j) => `- ${'ABCDEF'[j]}. ${o}`), ''));
  n.practiceQuestions.mainsQuestions.forEach((q, i) => L.push(`${i + 1}. ${q.question}`, ''));
  return L.join('\n');
}

/**
 * UPSC notes JSON -> designed PDF. Uses the WebView renderer; if the native side is old or the
 * WebView fails, the notes still come out as a plain text PDF instead of an error.
 */
export async function createUpscNotesPdf(
  notes: unknown,
  opts: { fileName?: string } = {},
): Promise<{ file: ChatFile; designed: boolean }> {
  const n = normalizeUpscNotes(notes);
  const fileName = opts.fileName || safePdfName(n.title, 'upsc-notes');
  if (Mod?.createHtmlPdf) {
    try {
      const file = await createPdfFromHtml(renderUpscHtml(n, { fontBaseUrl: ANDROID_FONT_BASE }), { fileName });
      return { file, designed: true };
    } catch {
      /* fall through to the plain maker */
    }
  }
  const file = await createPdfFromText(upscNotesToMarkdown(n), { title: n.title, fileName });
  return { file, designed: false };
}

export async function openChatFile(f: ChatFile): Promise<void> {
  if (!Mod?.openFile) throw new Error('यह फाइल खोलने के लिए नया build चाहिए।');
  await Mod.openFile(f.uri, f.mime);
}

export async function shareChatFile(f: ChatFile): Promise<void> {
  if (!Mod?.shareFile) throw new Error('Share के लिए नया build चाहिए।');
  await Mod.shareFile(f.uri, f.mime);
}
