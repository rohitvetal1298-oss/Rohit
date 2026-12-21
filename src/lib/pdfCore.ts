/** Pure helpers for PDFs the app creates (no native modules, safe in tests). */

/** A file produced by the app and shown under a chat message. */
export interface ChatFile {
  name: string;
  /** file:// uri inside the app's private storage */
  uri: string;
  mime: string;
  pages?: number;
  size?: number;
}

export const PDF_MIME = 'application/pdf';

/** Safe file name for Android: keeps Hindi letters, drops separators and symbols. */
export function safePdfName(title: string, fallback = 'document'): string {
  const base = String(title ?? '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
    .replace(/[#*_`~>\[\]()]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60)
    .trim()
    .replace(/[. ]+$/g, '');
  return `${base || fallback}.pdf`;
}

/** A title for an answer: its first heading, else its first line, cut to a sensible length. */
export function titleFromText(text: string): string {
  for (const raw of String(text ?? '').split('\n')) {
    const line = raw.replace(/^\s*(#{1,6}|>|[-*•]|\d+[.)])\s*/, '').replace(/[*_`]/g, '').trim();
    if (line && !/^[-=_]{3,}$/.test(line)) return line.length > 70 ? `${line.slice(0, 67).trimEnd()}…` : line;
  }
  return 'Document';
}

/** The first heading line is already the title, so the PDF should not print it twice. */
export function stripLeadingTitle(text: string, title: string): string {
  const lines = String(text ?? '').split('\n');
  let i = 0;
  while (i < lines.length && !lines[i].trim()) i++;
  if (i < lines.length && /^#{1,6}\s+/.test(lines[i].trim())) {
    const h = lines[i].replace(/^\s*#{1,6}\s+/, '').replace(/[*_`]/g, '').trim();
    if (h === title || title.startsWith(h.slice(0, 60))) return lines.slice(i + 1).join('\n').replace(/^\n+/, '');
  }
  return text;
}
