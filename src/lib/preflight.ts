/**
 * Sovereign · Module 5 — fast pre-flight header recon.
 * One light HEAD (or a 1-byte ranged GET when a server refuses HEAD) BEFORE any WebView is created:
 * final URL after redirects, content-type, content-length, file name, dead link, direct file download, a page that
 * pretends to be a file, and a URL that was already downloaded. No body is read, so it costs almost no RAM.
 */
import { expectsBinary, HashRecord } from './fileGate';

export interface ProbeResult {
  finalUrl: string; contentType: string; contentLength: number; status: number; isFile: boolean; dead: boolean;
  /** File name from Content-Disposition or the URL path (only when it looks like a file). */
  fileName?: string;
  /** The URL ends in .pdf / .apk / ... but the server answers with an HTML page. The web agent must look at it, not download it. */
  suspect?: string;
  /** An earlier download of this very URL whose file is still on disk. */
  duplicateOf?: HashRecord;
  redirected?: boolean;
  serverError?: boolean;
  viaGet?: boolean;
}

const FILE_CT = /pdf|octet-stream|zip|android|msword|officedocument|vnd\.ms-|x-rar|x-7z|image\/(?!svg)/i;
const FILE_EXT = /\.(pdf|apk|zip|rar|7z|docx?|xlsx?|pptx?|csv)(?:$|[?#])/i;

const hdr = (h: any, name: string): string => { try { return String(h?.get?.(name) ?? ''); } catch { return ''; } };

export function fileNameFromDisposition(cd: string): string {
  const star = /filename\*\s*=\s*(?:UTF-8'')?([^;]+)/i.exec(cd);
  const plain = /filename\s*=\s*"?([^";]+)"?/i.exec(cd);
  const raw = (star?.[1] ?? plain?.[1] ?? '').trim();
  if (!raw) return '';
  try { return decodeURIComponent(raw).replace(/[\\/]/g, '_'); } catch { return raw.replace(/[\\/]/g, '_'); }
}

/** Pure: turns one response into a ProbeResult. */
export function interpretResponse(requestedUrl: string, res: { status: number; url?: string; headers: any }, viaGet = false): ProbeResult {
  const finalUrl = res.url || requestedUrl;
  const ct = hdr(res.headers, 'content-type').split(';')[0].trim().toLowerCase();
  const cd = hdr(res.headers, 'content-disposition');
  // a ranged GET reports the TOTAL size in Content-Range ("bytes 0-0/12345"); Content-Length is then 1
  const range = /\/(\d+)\s*$/.exec(hdr(res.headers, 'content-range'));
  const contentLength = range ? Number(range[1]) : Number(hdr(res.headers, 'content-length')) || 0;
  const status = res.status;
  const isHtml = /html/.test(ct);
  const attach = /attachment/i.test(cd);
  const urlFileish = FILE_EXT.test(finalUrl);
  let suspect: string | undefined;
  if (isHtml && !attach && (expectsBinary(finalUrl) || FILE_EXT.test(requestedUrl))) {
    suspect = 'the link ends like a file but the server sent an HTML page (error page, ad redirect or interstitial)';
  }
  const isFile = status < 400 && !suspect && (attach || FILE_CT.test(ct) || (urlFileish && !isHtml));
  const fileName = fileNameFromDisposition(cd) || (isFile ? decodeURIComponent((finalUrl.split(/[?#]/)[0].split('/').pop() || '')) : '');
  return {
    finalUrl, contentType: ct, contentLength, status, isFile, dead: status === 404 || status === 410,
    fileName: fileName || undefined, suspect,
    redirected: !!res.url && res.url !== requestedUrl, serverError: status >= 500,
    viaGet,
  };
}

export interface ProbeDeps {
  fetchImpl?: (url: string, init: any) => Promise<any>;
  /** Earlier download of this URL (from the SHA-256 store), if its file still exists. */
  knownUrl?: (url: string) => Promise<HashRecord | null>;
  timeoutMs?: number;
  log?: (line: string) => void;
}

async function request(f: NonNullable<ProbeDeps['fetchImpl']>, url: string, init: any, timeoutMs: number) {
  const ctl: any = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const t = setTimeout(() => ctl?.abort(), timeoutMs);
  try { return await f(url, { ...init, signal: ctl?.signal }); } finally { clearTimeout(t); }
}

/** Never throws: a refused / offline probe is not proof of a dead link, so the web agent still gets its turn. */
export async function probeUrl(url: string, deps: ProbeDeps = {}): Promise<ProbeResult> {
  const f = deps.fetchImpl ?? ((u: string, i: any) => fetch(u, i));
  const timeoutMs = deps.timeoutMs ?? 8000;
  const log = (s: string) => { try { deps.log?.(`[JarvisSovereign] Recon | ${s}`); } catch { /* ignore */ } };
  const blank: ProbeResult = { finalUrl: url, contentType: '', contentLength: 0, status: 0, isFile: false, dead: false };
  let out: ProbeResult = blank;
  try {
    let res = await request(f, url, { method: 'HEAD', redirect: 'follow' }, timeoutMs);
    let viaGet = false;
    // some servers refuse HEAD or hide the type: one byte of the body settles it
    if ([400, 403, 405, 501].includes(res.status) || (res.status === 200 && !hdr(res.headers, 'content-type'))) {
      try {
        const g = await request(f, url, { method: 'GET', redirect: 'follow', headers: { Range: 'bytes=0-0' } }, timeoutMs);
        if (g.status < 500) { res = g; viaGet = true; }
      } catch { /* keep the HEAD answer */ }
    }
    out = interpretResponse(url, res, viaGet);
  } catch (e: any) {
    log(`probe failed (${String(e?.message ?? e).slice(0, 80)}) | ${url} | letting the web agent decide`);
    return blank;
  }
  if (deps.knownUrl) {
    try {
      const dup = (await deps.knownUrl(out.finalUrl)) ?? (out.finalUrl !== url ? await deps.knownUrl(url) : null);
      if (dup) out = { ...out, duplicateOf: dup };
    } catch { /* the duplicate check is a bonus */ }
  }
  log(`${out.status} ${out.contentType || '-'} ${out.contentLength}B file=${out.isFile}${out.dead ? ' DEAD' : ''}${out.suspect ? ' SUSPECT' : ''}${out.duplicateOf ? ' DUPLICATE-URL' : ''}${out.redirected ? ` -> ${out.finalUrl}` : ''}`);
  return out;
}
