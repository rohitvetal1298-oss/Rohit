import { ToolDef, ExecuteResult } from '../api/openai';
import { findPdfs, webSearch } from '../api/tools';
import { saveUrlToDrive } from './drive';
import { beginResearch, endResearch } from './researchKeepAlive';

export const RESEARCH_DOWNLOAD_TOOL_DEFS: ToolDef[] = [{
  type: 'function',
  function: {
    name: 'research_find_and_save_files',
    description:
      'For any user request to find, download, collect, or save PDF documents from ANY public third-party website, call this tool. Search multiple engines, inspect result pages and document/download/viewer links (including URLs without .pdf extensions), follow public redirects, verify the actual downloaded bytes begin with %PDF, then upload verified PDFs to Google Drive. Supports optional year range and Drive folder. Not limited to UPSC. Return exact SAVED/FAILED results; never claim success unless Drive verification succeeds.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Document/topic and optional preferred organization or source, e.g. UPSC Civil Services question papers.' },
        start_year: { type: 'integer', description: 'Optional first year, inclusive.' },
        end_year: { type: 'integer', description: 'Optional last year, inclusive.' },
        max_files: { type: 'integer', description: 'Maximum files to save, 1–25. Default 15.' },
        folder_id: { type: 'string', description: 'Optional destination Google Drive folder ID.' },
      },
      required: ['query'],
    },
  },
}];

export const RESEARCH_DOWNLOAD_TOOL_NAMES = new Set(['research_find_and_save_files']);

export const safePublicHttpUrl = (raw: string): boolean => {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    const h = u.hostname.toLowerCase();
    if (!h || h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local')) return false;
    if (/^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(h)) return false;
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return false;
    if (u.username || u.password) return false;
    return true;
  } catch { return false; }
};

const cleanName = (s: string) =>
  s.replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 150) || 'research-document.pdf';

async function runResearchDownloadTool(args: any): Promise<ExecuteResult> {
  const query = String(args?.query ?? '').trim();
  if (!query) throw new Error('Please provide a document or research topic.');
  const maxFiles = Math.max(1, Math.min(25, Math.floor(Number(args?.max_files) || 15)));
  const start = args?.start_year == null ? undefined : Number(args.start_year);
  const end = args?.end_year == null ? undefined : Number(args.end_year);
  if ((start != null && (!Number.isInteger(start) || start < 1900 || start > 2200)) ||
      (end != null && (!Number.isInteger(end) || end < 1900 || end > 2200)) ||
      (start != null && end != null && end < start)) {
    throw new Error('Invalid year range. Use valid years and ensure end_year is not before start_year.');
  }
  const years = start == null && end == null ? [undefined] :
    Array.from({ length: Math.min(30, (end ?? start!) - (start ?? end!) + 1) }, (_, i) => (start ?? end!) + i);
  const found = new Map<string, { title: string; url: string; year?: number }>();
  const missed: number[] = [];

  for (const year of years) {
    const q = `${query}${year ? ` ${year}` : ''} filetype:pdf`;
    let links: { title: string; url: string }[] = [];
    try {
      let results = await webSearch(q, 10);
      if (results.length < 4) {
        const fallback = await webSearch(`${query}${year ? ` ${year}` : ''} PDF download official archive`, 8).catch(() => []);
        results = [...results, ...fallback.filter(x => !results.some(y => y.url === x.url))];
      }
      const direct = results.filter(r => /\.pdf(?:$|[?#])/i.test(r.url) || /\b(pdf|download|question paper|document)\b/i.test(`${r.title} ${r.snippet} ${r.url}`))
        .map(r => ({ title: r.title, url: r.url }));
      const pages = results.filter(r => !/\.pdf(?:$|[?#])/i.test(r.url)).slice(0, 7);
      const nested = await Promise.all(pages.map(p =>
        findPdfs({ url: p.url }, 20).catch(() => [] as { title: string; url: string }[])));
      links = [...direct, ...nested.flat()];
    } catch {
      // Keep searching the remaining years; report gaps below.
    }
    const unique = links.filter((l, i, all) => all.findIndex(x => x.url === l.url) === i);
    const matching = year == null ? unique : unique.filter(l =>
      new RegExp(`(?:^|\\D)${year}(?:\\D|$)`).test(`${l.title} ${l.url}`));
    if (year != null && matching.length === 0) missed.push(year);
    for (const l of matching) {
      if (!safePublicHttpUrl(l.url)) continue;
      if (found.size < maxFiles) found.set(l.url, { ...l, year });
    }
  }

  if (!found.size) {
    return { content: `No candidate PDF links could be verified for "${query}". ${missed.length ? `No matching PDFs were found for years: ${missed.join(', ')}.` : ''} No files were uploaded.` };
  }

  const saved: string[] = [];
  const failed: string[] = [];
  for (const item of [...found.values()]) {
    try {
      const base = cleanName(item.title.replace(/\.pdf$/i, ''));
      const name = `${item.year ? `${item.year} - ` : ''}${base}.pdf`;
      const result = await saveUrlToDrive(item.url, {
        name,
        folder_id: args?.folder_id ? String(args.folder_id) : undefined,
        requirePdf: true,
      });
      saved.push(`${name} (${(result.bytes / 1048576).toFixed(2)} MB) — ${result.file?.webViewLink ?? result.file?.id ?? 'uploaded'}`);
    } catch (e: any) {
      failed.push(`${item.title}: ${e?.message ?? String(e)}`);
    }
  }
  return {
    content: [
      `Research download summary for "${query}"`,
      `Saved and PDF-signature verified: ${saved.length}`,
      ...saved.map(x => `SAVED: ${x}`),
      failed.length ? `Failed: ${failed.length}\n${failed.map(x => `FAILED: ${x}`).join('\n')}` : 'Failed: 0',
      missed.length ? `Years with no matching PDF candidate: ${missed.join(', ')}` : '',
      'Coverage is not guaranteed: search engines and third-party sites may omit, move, block, or mislabel documents. Only files listed as SAVED were uploaded.',
    ].filter(Boolean).join('\n'),
  };
}


/** Keep Android's research foreground service alive while a long web/Drive task runs. */
let researchSequence = 0;
export async function executeResearchDownloadTool(args: any): Promise<ExecuteResult> {
  const taskId = `research-${Date.now()}-${++researchSequence}`;
  beginResearch(taskId);
  try {
    return await runResearchDownloadTool(args);
  } finally {
    endResearch(taskId);
  }
}
