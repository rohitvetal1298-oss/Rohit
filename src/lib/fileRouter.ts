/**
 * Sovereign · Module 2 — intent-based universal file router (pure TypeScript, unit-tested).
 *
 * A fetched file is NOT always UPSC material. The route comes from (1) what the user asked for, then
 * (2) what the file looks like (name, mime, size, page count, a text sample).
 *
 *   apk     -> safe storage + mandatory confirmation (never installed, never run)
 *   study   -> docsum pipeline + UPSC template + revision store
 *   book    -> long-PDF / clean reader mode + voice bookmark
 *   notice  -> notice / invoice / ticket: extract date, amount, deadline, ID -> calendar / tasks
 *   other   -> keep the file and report it
 */

export type FileRoute = 'apk' | 'study' | 'book' | 'notice' | 'other';

export interface FileFacts {
  name?: string;
  mime?: string;
  sizeBytes?: number;
  pageCount?: number;
  textSample?: string;
  url?: string;
  /** The user's own words for what they want ("is PDF se notes banao", "poora padh ke sunao"). */
  intent?: string;
}

export interface RouteDecision { route: FileRoute; reason: string; confidence: 'intent' | 'content' | 'default' }

const has = (s: string, re: RegExp) => re.test(s);

const STUDY_INTENT = /\b(notes?|upsc|ias|mpsc|ssc|prelims?|mains|syllabus|mcq|pyq|revision|revise|study|summar(?:y|ise|ize)|current affairs|gs\s?[1-4]|ncert|padh(?:na|ai)|नोट्स|पढ़ाई|सारांश)\b/i;
const BOOK_INTENT = /\b(novel|book|ebook|e-book|kitab|kitaab|story|chapter|poora|pura|full(?:y)?\s*(?:read|padh)|read (?:it )?(?:all|fully|aloud)|audiobook|bookmark|उपन्यास|किताब|पूरी)\b/i;
const NOTICE_INTENT = /\b(notice|invoice|bill|receipt|ticket|admit card|hall ticket|challan|booking|pnr|deadline|last date|due date|form|notification|सूचना|अंतिम तिथि)\b/i;

const STUDY_TEXT = /\b(upsc|civil services|ias|prelims|mains|syllabus|mcq|previous year|gs\s?paper|general studies|ncert|polity|economy|geography)\b/i;
const NOTICE_TEXT = /\b(invoice|tax invoice|receipt|bill of supply|admit card|hall ticket|pnr|booking id|ticket no|last date|due date|payable|amount due|application (?:no|number)|notification no|advertisement no|corrigendum|challan)\b/i;
const CHAPTER_TEXT = /(?:^|\n)\s*(?:chapter|part|अध्याय)\s+(?:\d+|[ivxlc]+|one|two|three)\b/gi;

export function isApkLike(f: FileFacts): boolean {
  const n = (f.name ?? f.url ?? '').toLowerCase().split(/[?#]/)[0];
  const m = (f.mime ?? '').toLowerCase();
  return /\.(apk|xapk|apks|aab|exe|msi|bat|cmd|scr|jar|dex|sh|bin|so)$/.test(n) ||
    m.includes('vnd.android.package-archive') || m.includes('x-msdownload') || m.includes('x-dosexec') || m.includes('x-executable');
}

export function routeFile(f: FileFacts): RouteDecision {
  if (isApkLike(f)) return { route: 'apk', reason: 'installable / binary file: stored safely, needs your confirmation', confidence: 'content' };

  const intent = f.intent ?? '';
  const text = f.textSample ?? '';
  const name = f.name ?? '';

  // 1) explicit user intent wins (a notice intent beats a study word inside the same sentence only if no study verb)
  const iStudy = has(intent, STUDY_INTENT), iBook = has(intent, BOOK_INTENT), iNotice = has(intent, NOTICE_INTENT);
  if (iNotice && !iStudy && !iBook) return { route: 'notice', reason: 'you asked for notice / invoice / deadline details', confidence: 'intent' };
  if (iBook && !iStudy) return { route: 'book', reason: 'you asked to read the whole book', confidence: 'intent' };
  if (iStudy && !iBook) return { route: 'study', reason: 'you asked for study notes', confidence: 'intent' };
  if (iStudy && iBook) return { route: 'study', reason: 'study words and book words together: treated as study material', confidence: 'intent' };

  // 2) content signals
  const chapters = (text.match(CHAPTER_TEXT) ?? []).length;
  const pages = f.pageCount ?? 0;
  const hay = (text + ' ' + name).replace(/[_\-.]+/g, ' ');        // file names use _ and - as spaces
  const nStudy = has(hay, STUDY_TEXT);
  const nNotice = has(hay, NOTICE_TEXT);
  if (nNotice && pages <= 30 && !nStudy) return { route: 'notice', reason: 'looks like a notice / invoice / ticket', confidence: 'content' };
  if (nStudy) return { route: 'study', reason: 'looks like exam / study material', confidence: 'content' };
  if (chapters >= 3 || pages >= 150) return { route: 'book', reason: 'long document with chapters: read as a book', confidence: 'content' };
  if (nNotice) return { route: 'notice', reason: 'looks like a notice / invoice / ticket', confidence: 'content' };
  return { route: 'other', reason: 'no clear type: file kept, nothing forced on it', confidence: 'default' };
}

/* ---------------------------------------------------------------- notice fields */

export interface NoticeFields {
  dates: string[];          // ISO YYYY-MM-DD
  deadline?: string;        // ISO, the date next to "last date / deadline / due"
  amounts: string[];        // e.g. "INR 1,250.00"
  ids: string[];            // application / invoice / PNR numbers
}

const MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6, jul: 7, july: 7,
  aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
};
const pad = (n: number) => String(n).padStart(2, '0');
function iso(y: number, m: number, d: number): string | null {
  if (y < 100) y += 2000;
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 2000 || y > 2100) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCMonth() !== m - 1) return null;   // 31 Feb etc.
  return `${y}-${pad(m)}-${pad(d)}`;
}

interface DateHit { iso: string; index: number }
export function findDates(text: string): DateHit[] {
  const hits: DateHit[] = [];
  const push = (v: string | null, index: number) => { if (v) hits.push({ iso: v, index }); };
  let m: RegExpExecArray | null;
  const num = /\b(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})\b/g;              // dd/mm/yyyy (Indian order)
  while ((m = num.exec(text))) push(iso(+m[3], +m[2], +m[1]), m.index);
  const isoRe = /\b(20\d{2})-(\d{2})-(\d{2})\b/g;
  while ((m = isoRe.exec(text))) push(iso(+m[1], +m[2], +m[3]), m.index);
  const dmy = /\b(\d{1,2})(?:st|nd|rd|th)?[\s\-]+([A-Za-z]{3,9})\.?,?[\s\-]+(\d{4})\b/g;     // 12 March 2026
  while ((m = dmy.exec(text))) { const mo = MONTHS[m[2].toLowerCase()]; if (mo) push(iso(+m[3], mo, +m[1]), m.index); }
  const mdy = /\b([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b/g;           // March 12, 2026
  while ((m = mdy.exec(text))) { const mo = MONTHS[m[1].toLowerCase()]; if (mo) push(iso(+m[3], mo, +m[2]), m.index); }
  return hits.sort((a, b) => a.index - b.index).filter((h, i, arr) => !arr.slice(0, i).some(p => p.iso === h.iso && Math.abs(p.index - h.index) < 4));
}

export function extractNoticeFields(text: string): NoticeFields {
  const t = text ?? '';
  const dateHits = findDates(t);
  const dates = [...new Set(dateHits.map(d => d.iso))];

  let deadline: string | undefined;
  const kw = /(last date|closing date|deadline|due date|due on|on or before|apply (?:by|before|till|until)|अंतिम तिथि|अंतिम दिनांक)/gi;
  let k: RegExpExecArray | null;
  const candidates: string[] = [];
  while ((k = kw.exec(t))) {
    const after = dateHits.find(d => d.index >= k!.index && d.index - k!.index <= 90);
    if (after) candidates.push(after.iso);
  }
  if (candidates.length) deadline = candidates.sort()[candidates.length - 1];   // the latest stated deadline is the binding one

  const amounts: string[] = [];
  const amt = /(?:₹|Rs\.?|INR|\$|USD)\s*([0-9][0-9,]*(?:\.\d{1,2})?)/gi;
  let a: RegExpExecArray | null;
  while ((a = amt.exec(t))) {
    const cur = /\$|USD/i.test(a[0]) ? 'USD' : 'INR';
    const v = `${cur} ${a[1]}`;
    if (!amounts.includes(v)) amounts.push(v);
  }

  const ids: string[] = [];
  const idRe = /\b(?:invoice|inv|ref(?:erence)?|application|registration|reg|roll|pnr|ticket|booking|order|advertisement|notification|challan)\s*(?:no|number|id|#)?\.?\s*[:#\-]?\s*([A-Z0-9][A-Z0-9\-\/]{4,24})\b/gi;
  let i: RegExpExecArray | null;
  while ((i = idRe.exec(t))) {
    const v = i[1];
    if (/\d/.test(v) && !ids.includes(v)) ids.push(v);
  }
  return { dates, deadline, amounts: amounts.slice(0, 10), ids: ids.slice(0, 10) };
}
