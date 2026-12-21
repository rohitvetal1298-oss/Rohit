/**
 * Turns any file into a list of chunks that can be summarised independently.
 *
 *   PDF            → page ranges, each cut out as a small PDF and sent to Gemini
 *                    as-is (so scans, tables and charts are read, not guessed)
 *   DOCX/PPTX/XLSX → text pulled straight out of the zip
 *   EPUB / HTML    → readable text, in reading order
 *   TXT/MD/CSV/…   → text, split at paragraph borders
 *   Images / audio / video → one chunk, sent inline (size-limited)
 *
 * Chunks are produced lazily: only the chunk a worker is about to send is
 * built, so a 1000-page PDF never sits in memory as 50 sub-documents.
 *
 * Pure TypeScript (pdf-lib + fflate are pure JS), so it runs in the same
 * Hermes runtime as the rest of the app and in Node for tests.
 */
import { Buffer } from 'buffer';
import { strFromU8, unzipSync } from 'fflate';
import type { Part } from './geminiNative';
import type { ChunkPlan, Tier } from './tiers';
import { pagesOf } from './tiers';

export type DocKind =
  | 'pdf'
  | 'docx'
  | 'pptx'
  | 'xlsx'
  | 'epub'
  | 'html'
  | 'text'
  | 'image'
  | 'audio'
  | 'video';

export type UnitName = 'page' | 'slide' | 'part' | 'sheet';

export interface DocChunk {
  index: number;
  /** first and last unit (1-based, inclusive) */
  start: number;
  end: number;
  /** "pages 21-40", "slides 1-12", "part 3 of 9" */
  label: string;
  estTokens: number;
}

export interface DocSource {
  kind: DocKind;
  name: string;
  unit: UnitName;
  totalUnits: number;
  chunks: DocChunk[];
  /** speed tier picked by OpenOptions.plan, when one was given */
  tier?: Tier;
  /** build the Gemini parts for one chunk (content only; the prompt is added later) */
  payload(chunk: DocChunk): Promise<Part[]>;
}

export interface OpenOptions {
  /** upper bound for PDF pages per chunk (smaller when the pages are heavy) */
  pagesPerChunk?: number;
  /** text chunk size in characters (Latin script; halved for Devanagari etc.) */
  charsPerChunk?: number;
  mime?: string;
  /**
   * Called once the file's real size is known; its answer sets the chunk size.
   * This is how the fast / medium / deep tiers pick part sizes.
   */
  plan?: (info: { kind: DocKind; pages: number }) => ChunkPlan | undefined;
}

const MAX_INLINE_BYTES = 14 * 1024 * 1024; // Gemini: 20 MB request, base64 adds a third
const PDF_TARGET_BYTES = 6 * 1024 * 1024;
const TOKENS_PER_PDF_PAGE = 900; // ~258 image tokens + text layer

/* --------------------------------- helpers -------------------------------- */

export const b64 = (u8: Uint8Array) => Buffer.from(u8).toString('base64');

/** Rough token estimate: Latin ≈ 4 chars/token, Devanagari and other scripts ≈ 1.8. */
export function estimateTextTokens(s: string): number {
  if (!s) return 0;
  const sample = s.length > 4000 ? s.slice(0, 4000) : s;
  let ascii = 0;
  for (let i = 0; i < sample.length; i++) if (sample.charCodeAt(i) < 128) ascii++;
  const ratio = ascii / sample.length;
  return Math.ceil(s.length / (ratio * 4 + (1 - ratio) * 1.8));
}

const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, g: string) => {
    if (g[0] === '#') {
      const code = g[1].toLowerCase() === 'x' ? parseInt(g.slice(2), 16) : parseInt(g.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
    }
    return ENT[g.toLowerCase()] ?? m;
  });
}

export function htmlToText(html: string): string {
  let s = html
    .replace(/<(script|style|noscript|head)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<h([1-6])[^>]*>/gi, (_m, n) => `\n\n${'#'.repeat(Number(n))} `)
    .replace(/<\/(p|div|h[1-6]|li|tr|section|article|blockquote)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/t[dh]>/gi, ' | ')
    .replace(/<[^>]+>/g, '');
  s = decodeEntities(s);
  return s
    .split('\n')
    .map(l => l.replace(/[ \t ]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const EXT_MIME: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  heic: 'image/heic',
  heif: 'image/heif',
  gif: 'image/gif',
  mp3: 'audio/mp3',
  wav: 'audio/wav',
  m4a: 'audio/aac',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
  flac: 'audio/flac',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  mkv: 'video/x-matroska',
  '3gp': 'video/3gpp',
};

const extOf = (name: string) => (name.split('.').pop() ?? '').toLowerCase();

export function detectKind(bytes: Uint8Array, name: string): DocKind {
  const ext = extOf(name);
  const head = String.fromCharCode(...Array.from(bytes.subarray(0, 5)));
  if (head.startsWith('%PDF')) return 'pdf';
  if (ext === 'pdf') return 'pdf';
  if (head.startsWith('PK')) {
    if (ext === 'docx' || ext === 'dotx') return 'docx';
    if (ext === 'pptx' || ext === 'ppsx') return 'pptx';
    if (ext === 'xlsx' || ext === 'xlsm') return 'xlsx';
    if (ext === 'epub') return 'epub';
    // unknown extension: look inside
    try {
      const names = Object.keys(unzipSync(bytes, { filter: f => f.name.length < 40 && !/\.(png|jpe?g|gif|bin|ttf|wmf|emf)$/i.test(f.name) && f.originalSize < 200_000 }));
      if (names.some(n => n.startsWith('word/'))) return 'docx';
      if (names.some(n => n.startsWith('ppt/'))) return 'pptx';
      if (names.some(n => n.startsWith('xl/'))) return 'xlsx';
      if (names.some(n => n === 'META-INF/container.xml')) return 'epub';
    } catch {}
    throw new Error('This ZIP-based file type is not supported.');
  }
  const m = EXT_MIME[ext];
  if (m?.startsWith('image/')) return 'image';
  if (m?.startsWith('audio/')) return 'audio';
  if (m?.startsWith('video/')) return 'video';
  if (ext === 'html' || ext === 'htm' || ext === 'xhtml') return 'html';
  if (['doc', 'ppt', 'xls', 'odt', 'rtf'].includes(ext)) {
    throw new Error(`.${ext} (old binary format) is not supported. Save it as .docx / .pptx / .xlsx or PDF first.`);
  }
  return 'text';
}

/* ------------------------------ text splitting ----------------------------- */

/**
 * Split at paragraph borders into pieces of at most `max` characters. A
 * paragraph longer than `max` is cut at sentence ends, then at the limit.
 */
export function splitText(text: string, max: number): string[] {
  const clean = text.replace(/\r\n?/g, '\n').trim();
  if (!clean) return [];
  if (clean.length <= max) return [clean];

  const atoms: { t: string; sep: string }[] = [];
  const paras = clean.split(/\n{2,}/);
  for (const p of paras) {
    if (p.length <= max) {
      atoms.push({ t: p, sep: '\n\n' });
      continue;
    }
    // sentence-ish pieces, keeping the terminator
    const raw = p.split(/([.!?।\n]+\s+)/);
    const pieces: string[] = [];
    for (let k = 0; k < raw.length; k += 2) pieces.push((raw[k] ?? '') + (raw[k + 1] ?? '').trimEnd());
    let first = true;
    for (let piece of pieces) {
      while (piece.length > max) {
        atoms.push({ t: piece.slice(0, max), sep: first ? '\n\n' : ' ' });
        piece = piece.slice(max);
        first = false;
      }
      if (piece) atoms.push({ t: piece, sep: first ? '\n\n' : ' ' });
      first = false;
    }
  }

  const out: string[] = [];
  let cur = '';
  for (const a of atoms) {
    const add = cur ? a.sep + a.t : a.t;
    if (cur && cur.length + add.length > max) {
      out.push(cur);
      cur = a.t;
    } else {
      cur += add;
    }
  }
  if (cur) out.push(cur);
  return out;
}

function textSource(kind: DocKind, name: string, text: string, opts: OpenOptions): DocSource {
  const sample = text.slice(0, 4000);
  let ascii = 0;
  for (let i = 0; i < sample.length; i++) if (sample.charCodeAt(i) < 128) ascii++;
  const dense = sample.length ? ascii / sample.length < 0.7 : false;
  const plan = opts.plan?.({ kind, pages: pagesOf({ kind, units: 0, chars: text.length, dense }) });
  const max = Math.max(4000, Math.round((plan?.charsPerChunk ?? opts.charsPerChunk ?? 48_000) * (dense ? 0.45 : 1)));
  const pieces = splitText(text, max);
  if (!pieces.length) throw new Error('No readable text found in this file.');
  const n = pieces.length;
  const chunks: DocChunk[] = pieces.map((p, i) => ({
    index: i,
    start: i + 1,
    end: i + 1,
    label: n === 1 ? 'whole document' : `part ${i + 1} of ${n}`,
    estTokens: estimateTextTokens(p) + 400,
  }));
  return {
    kind,
    name,
    unit: 'part',
    totalUnits: n,
    chunks,
    tier: plan?.tier,
    payload: async c => [{ text: pieces[c.index] }],
  };
}

/* ---------------------------------- PDF ----------------------------------- */

async function pdfSource(bytes: Uint8Array, name: string, opts: OpenOptions): Promise<DocSource> {
  // lazy: pdf-lib is only loaded when a PDF is actually opened
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { PDFDocument } = require('pdf-lib');
  let src: any;
  try {
    src = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false, throwOnInvalidObject: false });
  } catch (e: any) {
    throw new Error(`The PDF could not be opened (damaged or password-protected): ${e?.message ?? e}`);
  }
  const total: number = src.getPageCount();
  if (!total) throw new Error('The PDF has no pages.');

  const avg = bytes.length / total;
  const plan = opts.plan?.({ kind: 'pdf', pages: total });
  const targetBytes = plan?.pdfTargetBytes ?? PDF_TARGET_BYTES;
  const per = Math.max(3, Math.min(plan?.pagesPerChunk ?? opts.pagesPerChunk ?? 20, Math.floor(targetBytes / Math.max(avg, 1))));
  const chunks: DocChunk[] = [];
  for (let s = 0, i = 0; s < total; s += per, i++) {
    const e = Math.min(total, s + per);
    chunks.push({
      index: i,
      start: s + 1,
      end: e,
      label: s + 1 === e ? `page ${e}` : `pages ${s + 1}-${e}`,
      estTokens: (e - s) * TOKENS_PER_PDF_PAGE,
    });
  }

  // pdf-lib copies are cheap but not re-entrant on one source: one at a time
  let lock: Promise<unknown> = Promise.resolve();
  const build = async (c: DocChunk): Promise<Part[]> => {
    const out = await PDFDocument.create();
    const idx: number[] = [];
    for (let p = c.start - 1; p < c.end; p++) idx.push(p);
    const pages = await out.copyPages(src, idx);
    pages.forEach((p: any) => out.addPage(p));
    const data: Uint8Array = await out.save({ useObjectStreams: true });
    if (data.length > MAX_INLINE_BYTES) {
      throw new Error(`${c.label} is ${(data.length / 1048576).toFixed(0)} MB, too large to send in one request.`);
    }
    return [{ inline_data: { mime_type: 'application/pdf', data: b64(data) } }];
  };
  return {
    kind: 'pdf',
    name,
    unit: 'page',
    totalUnits: total,
    chunks,
    tier: plan?.tier,
    payload: c => {
      const run = lock.then(() => build(c));
      lock = run.catch(() => undefined);
      return run;
    },
  };
}

/* --------------------------------- Office --------------------------------- */

const xmlText = (u8: Uint8Array | undefined) => (u8 ? strFromU8(u8) : '');

function unzipText(bytes: Uint8Array): Record<string, Uint8Array> {
  return unzipSync(bytes, {
    filter: f => /\.(xml|rels|xhtml|html|htm|opf|ncx)$/i.test(f.name) && f.originalSize < 40_000_000,
  });
}

function docxToText(files: Record<string, Uint8Array>): string {
  const paraText = (xml: string) => {
    const paras = xml.match(/<w:p[ >][\s\S]*?<\/w:p>/g) ?? [];
    const lines: string[] = [];
    for (const p of paras) {
      const style = p.match(/<w:pStyle w:val="([^"]+)"/)?.[1] ?? '';
      const h = style.match(/^Heading(\d)/i);
      const body = p
        .replace(/<w:tab\s*\/>/g, '<w:t>\t</w:t>')
        .replace(/<w:br[^>]*\/>/g, '<w:t>\n</w:t>');
      const parts = [...body.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)].map(m => m[1]);
      const t = decodeEntities(parts.join('')).trim();
      if (!t) continue;
      lines.push(h ? `${'#'.repeat(Math.min(6, Number(h[1])))} ${t}` : /^Title$/i.test(style) ? `# ${t}` : t);
    }
    return lines.join('\n\n');
  };
  const main = paraText(xmlText(files['word/document.xml']));
  const foot = paraText(xmlText(files['word/footnotes.xml']));
  return foot ? `${main}\n\n## Footnotes\n\n${foot}` : main;
}

function pptxToText(files: Record<string, Uint8Array>): { slides: string[] } {
  const num = (n: string) => Number(n.match(/(\d+)\.xml$/)?.[1] ?? 0);
  const slideNames = Object.keys(files)
    .filter(n => /^ppt\/slides\/slide\d+\.xml$/.test(n))
    .sort((a, b) => num(a) - num(b));
  const textOf = (xml: string) =>
    (xml.match(/<a:p[ >][\s\S]*?<\/a:p>/g) ?? [])
      .map(p => decodeEntities([...p.matchAll(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/g)].map(m => m[1]).join('')).trim())
      .filter(Boolean)
      .join('\n');
  const slides = slideNames.map(n => {
    const body = textOf(xmlText(files[n]));
    const notes = textOf(xmlText(files[`ppt/notesSlides/notesSlide${num(n)}.xml`]));
    return notes ? `${body}\n[Speaker notes] ${notes}` : body;
  });
  return { slides };
}

const colIndex = (ref: string) => {
  const m = ref.match(/^([A-Z]+)/i);
  if (!m) return 0;
  let n = 0;
  for (const ch of m[1].toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
};

function xlsxToText(files: Record<string, Uint8Array>): string {
  const shared: string[] = [];
  const sst = xmlText(files['xl/sharedStrings.xml']);
  for (const si of sst.match(/<si>[\s\S]*?<\/si>/g) ?? []) {
    shared.push(decodeEntities([...si.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map(m => m[1]).join('')));
  }
  // sheet name → file, through workbook.xml + its rels
  const wb = xmlText(files['xl/workbook.xml']);
  const rels = xmlText(files['xl/_rels/workbook.xml.rels']);
  const relTarget: Record<string, string> = {};
  for (const r of rels.match(/<Relationship\b[^>]*>/g) ?? []) {
    const id = r.match(/\bId="([^"]+)"/)?.[1];
    const tg = r.match(/\bTarget="([^"]+)"/)?.[1];
    if (id && tg) relTarget[id] = tg.replace(/^\/?(xl\/)?/, 'xl/');
  }
  const sheets: { name: string; file: string }[] = [];
  for (const s of wb.match(/<sheet\b[^>]*>/g) ?? []) {
    const name = decodeEntities(s.match(/\bname="([^"]*)"/)?.[1] ?? 'Sheet');
    const rid = s.match(/\br:id="([^"]+)"/)?.[1];
    const file = rid ? relTarget[rid] : undefined;
    if (file && files[file]) sheets.push({ name, file });
  }
  if (!sheets.length) {
    Object.keys(files)
      .filter(n => /^xl\/worksheets\/sheet\d+\.xml$/.test(n))
      .sort()
      .forEach((file, i) => sheets.push({ name: `Sheet${i + 1}`, file }));
  }

  const out: string[] = [];
  for (const sh of sheets) {
    const xml = xmlText(files[sh.file]);
    const lines: string[] = [];
    for (const row of xml.match(/<row\b[\s\S]*?<\/row>/g) ?? []) {
      const cells: string[] = [];
      for (const c of row.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const attrs = c[1];
        const inner = c[2] ?? '';
        const ref = attrs.match(/\br="([A-Z]+\d+)"/i)?.[1] ?? '';
        const t = attrs.match(/\bt="([^"]+)"/)?.[1];
        let val = '';
        if (t === 'inlineStr') {
          val = decodeEntities([...inner.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map(m => m[1]).join(''));
        } else {
          const v = inner.match(/<v>([\s\S]*?)<\/v>/)?.[1] ?? '';
          val = t === 's' ? shared[Number(v)] ?? '' : decodeEntities(v);
        }
        if (val === '') continue;
        const ci = ref ? colIndex(ref) : cells.length;
        while (cells.length < ci) cells.push('');
        cells[ci] = val.replace(/[\t\n]/g, ' ');
      }
      if (cells.some(Boolean)) lines.push(cells.join('\t'));
    }
    if (lines.length) out.push(`## Sheet: ${sh.name}\n${lines.join('\n')}`);
  }
  return out.join('\n\n');
}

function epubToText(files: Record<string, Uint8Array>): string {
  const container = xmlText(files['META-INF/container.xml']);
  const opfPath = container.match(/full-path="([^"]+)"/)?.[1];
  let order: string[] = [];
  if (opfPath && files[opfPath]) {
    const opf = xmlText(files[opfPath]);
    const dir = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : '';
    const href: Record<string, string> = {};
    for (const it of opf.match(/<item\b[^>]*>/g) ?? []) {
      const id = it.match(/\bid="([^"]+)"/)?.[1];
      const h = it.match(/\bhref="([^"]+)"/)?.[1];
      if (id && h) href[id] = dir + decodeURIComponent(h.split('#')[0]);
    }
    order = [...(opf.match(/<itemref\b[^>]*>/g) ?? [])]
      .map(r => href[r.match(/\bidref="([^"]+)"/)?.[1] ?? ''])
      .filter(Boolean);
  }
  if (!order.length) order = Object.keys(files).filter(n => /\.(xhtml|html|htm)$/i.test(n)).sort();
  return order
    .map(n => (files[n] ? htmlToText(xmlText(files[n])) : ''))
    .filter(Boolean)
    .join('\n\n');
}

/* -------------------------------- entry point ------------------------------ */

function inlineSource(kind: 'image' | 'audio' | 'video', name: string, bytes: Uint8Array, mime: string, planned = false): DocSource {
  if (bytes.length > MAX_INLINE_BYTES) {
    throw new Error(
      `This ${kind} is ${(bytes.length / 1048576).toFixed(0)} MB. Over ${Math.round(
        MAX_INLINE_BYTES / 1048576,
      )} MB it cannot be sent in one request; trim or compress it first.`,
    );
  }
  const est = kind === 'image' ? 1500 : kind === 'audio' ? Math.ceil(bytes.length / 4000) * 32 : Math.ceil(bytes.length / 20000) * 300;
  return {
    kind,
    name,
    unit: 'part',
    totalUnits: 1,
    tier: planned ? 'fast' : undefined,
    chunks: [{ index: 0, start: 1, end: 1, label: 'whole file', estTokens: Math.max(est, 1500) }],
    payload: async () => [{ inline_data: { mime_type: mime, data: b64(bytes) } }],
  };
}

export async function openDocument(bytes: Uint8Array, name: string, opts: OpenOptions = {}): Promise<DocSource> {
  if (!bytes?.length) throw new Error('The file is empty.');
  const kind = detectKind(bytes, name);

  switch (kind) {
    case 'pdf':
      return pdfSource(bytes, name, opts);
    case 'docx': {
      const text = docxToText(unzipText(bytes));
      return textSource('docx', name, text, opts);
    }
    case 'pptx': {
      const { slides } = pptxToText(unzipText(bytes));
      if (!slides.length) throw new Error('No slides found in this presentation.');
      const plan = opts.plan?.({ kind: 'pptx', pages: slides.length });
      const per = Math.max(12, plan?.pagesPerChunk ?? 12);
      const chunks: DocChunk[] = [];
      for (let s = 0, i = 0; s < slides.length; s += per, i++) {
        const e = Math.min(slides.length, s + per);
        const body = slides.slice(s, e).join('');
        chunks.push({ index: i, start: s + 1, end: e, label: `slides ${s + 1}-${e}`, estTokens: estimateTextTokens(body) + 500 });
      }
      return {
        kind: 'pptx',
        name,
        unit: 'slide',
        totalUnits: slides.length,
        chunks,
        tier: plan?.tier,
        payload: async c =>
          [{ text: slides.slice(c.start - 1, c.end).map((t, i) => `--- Slide ${c.start + i} ---\n${t}`).join('\n\n') }],
      };
    }
    case 'xlsx':
      return textSource('xlsx', name, xlsxToText(unzipText(bytes)), opts);
    case 'epub':
      return textSource('epub', name, epubToText(unzipText(bytes)), opts);
    case 'html':
      return textSource('html', name, htmlToText(strFromU8(bytes)), opts);
    case 'image':
    case 'audio':
    case 'video': {
      const mime = opts.mime && opts.mime.startsWith(kind) ? opts.mime : EXT_MIME[extOf(name)] ?? `${kind}/*`;
      return inlineSource(kind, name, bytes, mime, !!opts.plan);
    }
    default:
      return textSource('text', name, strFromU8(bytes), opts);
  }
}
