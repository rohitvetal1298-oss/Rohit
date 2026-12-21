/**
 * Sovereign · Module 5 — SHA-256 integrity + duplicate gate (pure rules + one small JSON store).
 *
 * Every file a mission fetches goes through here before anything is done with it:
 *   1. the phone streams the file once (native `inspectFile`: size, SHA-256, signature / HTML-in-disguise check),
 *   2. a file that is missing, empty, truncated, or an HTML page wearing a .pdf / .apk name is REJECTED,
 *   3. a file whose SHA-256 is already on record (and still on disk) is a DUPLICATE: it is not processed twice,
 *   4. a new good file is recorded as { sha256, size, sourceUrl, name, path, ts } in AsyncStorage (one JSON value).
 * No React Native imports here, so the rules are unit-tested without a phone.
 */

export const FILEHASH_KEY = 'amitai:filehash:v1';
const MAX_RECORDS = 300;

export interface HashRecord { sha256: string; size: number; sourceUrl: string; name: string; path: string; ts: number }

/** What the native side reports about a file on disk (see AmitWebAgent.inspectFile). */
export interface FileFacts {
  exists: boolean; ok: boolean; reason: string;
  sha256: string; sizeBytes: number; name: string; isApk?: boolean;
  /** The phone has no native hasher (old build / tests): nothing can be said, so the gate passes the file through. */
  unchecked?: boolean;
}

export interface KVLike { get(k: string): Promise<string | null>; set(k: string, v: string): Promise<void> }

export type GateVerdict = 'new' | 'duplicate' | 'rejected' | 'unchecked';
export interface GateDecision {
  verdict: GateVerdict;
  reason: string;
  facts?: FileFacts;
  duplicateOf?: HashRecord;
}

/** Same normalisation as the native DownloadIndex: lower-case host, no fragment / default port / trailing slash, sorted query. */
export function normalizeUrl(url: string): string {
  try {
    const u = new URL(String(url).trim());
    const scheme = u.protocol.replace(':', '').toLowerCase();
    const host = u.hostname.toLowerCase();
    const port = !u.port || (scheme === 'http' && u.port === '80') || (scheme === 'https' && u.port === '443') ? '' : `:${u.port}`;
    const path = u.pathname.length > 1 ? u.pathname.replace(/\/+$/, '') : '';
    const query = u.search.replace(/^\?/, '').split('&').filter(Boolean).sort().join('&');
    return `${scheme}://${host}${port}${path}${query ? `?${query}` : ''}`;
  } catch { return String(url ?? '').trim(); }
}

export const isSha256 = (s: unknown): s is string => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);

export function parseRecords(raw: string | null): HashRecord[] {
  try {
    const a = JSON.parse(raw || '[]');
    return Array.isArray(a)
      ? a.filter((r: any) => r && isSha256(r.sha256) && typeof r.path === 'string' && r.path)
        .map((r: any) => ({ sha256: r.sha256, size: Number(r.size) || 0, sourceUrl: String(r.sourceUrl ?? ''), name: String(r.name ?? ''), path: r.path, ts: Number(r.ts) || 0 }))
      : [];
  } catch { return []; }
}

export const findBySha = (list: HashRecord[], sha: string, exceptPath?: string) =>
  list.find(r => r.sha256 === sha && r.path !== exceptPath);

export const findByUrl = (list: HashRecord[], url: string) => {
  const n = normalizeUrl(url);
  return list.find(r => r.sourceUrl && normalizeUrl(r.sourceUrl) === n);
};

/** Newest first, one row per file path and per SHA-256, capped. */
export function addRecord(list: HashRecord[], rec: HashRecord, max = MAX_RECORDS): HashRecord[] {
  return [rec, ...list.filter(r => r.path !== rec.path && r.sha256 !== rec.sha256)].slice(0, max);
}

const BINARY_EXT = /\.(pdf|apk|zip|docx?|xlsx?|pptx?|rar|7z|png|jpe?g|gif)$/i;

/**
 * Pure verdict: native facts + what the pre-flight header probe promised.
 * Rejects: missing / empty file, native verifier says no (HTML error page as .pdf/.apk, wrong signature, not a real APK ...),
 * and a file that is SHORTER than the server's Content-Length (truncated / interrupted download).
 */
export function judgeFile(facts: FileFacts, promisedBytes = 0): { ok: boolean; reason: string } {
  if (!facts.exists) return { ok: false, reason: 'the saved file is missing' };
  if (facts.sizeBytes <= 0) return { ok: false, reason: 'the file is empty (0 bytes)' };
  if (!facts.ok) return { ok: false, reason: facts.reason || 'the file failed the integrity check' };
  if (!isSha256(facts.sha256)) return { ok: false, reason: 'the SHA-256 of the file could not be computed' };
  if (promisedBytes > 0 && facts.sizeBytes < promisedBytes) {
    return { ok: false, reason: `the download is truncated: ${facts.sizeBytes} bytes saved, server promised ${promisedBytes}` };
  }
  return { ok: true, reason: 'ok' };
}

/** Does this URL / name look like a binary file that must never be an HTML page? */
export const expectsBinary = (nameOrUrl: string) => BINARY_EXT.test(String(nameOrUrl ?? '').split(/[?#]/)[0]);

export interface GateDeps {
  kv: KVLike;
  /** Native file facts. `withHash=false` is a cheap existence check. */
  inspect(path: string, withHash: boolean): Promise<FileFacts>;
  now?: () => number;
  log?: (line: string) => void;
}

export class FileGate {
  constructor(private d: GateDeps) {}
  private log(s: string) { try { this.d.log?.(`[JarvisSovereign] Integrity | ${s}`); } catch { /* ignore */ } }
  private async load() { return parseRecords(await this.d.kv.get(FILEHASH_KEY).catch(() => null)); }
  private async save(l: HashRecord[]) { try { await this.d.kv.set(FILEHASH_KEY, JSON.stringify(l)); } catch { /* best effort */ } }

  /** Earlier download of the same normalised URL whose file is still on disk (used by the pre-flight recon). */
  async knownUrl(url: string): Promise<HashRecord | null> {
    const r = findByUrl(await this.load(), url);
    if (!r) return null;
    const f = await this.d.inspect(r.path, false).catch(() => null);
    return f?.exists ? r : null;
  }

  /** Hash + verdict for one fetched file. Does NOT record it; call [commit] once the mission accepts the file. */
  async check(a: { path: string; sourceUrl: string; promisedBytes?: number }): Promise<GateDecision> {
    const facts = await this.d.inspect(a.path, true);
    if (facts.unchecked) return { verdict: 'unchecked', reason: facts.reason, facts };
    const j = judgeFile(facts, a.promisedBytes ?? 0);
    if (!j.ok) { this.log(`REJECTED | ${facts.name || a.path} | ${j.reason}`); return { verdict: 'rejected', reason: j.reason, facts }; }
    const prev = findBySha(await this.load(), facts.sha256, a.path);
    if (prev) {
      const alive = await this.d.inspect(prev.path, false).catch(() => null);
      if (alive?.exists) {
        this.log(`DUPLICATE | ${facts.name} sha256=${facts.sha256.slice(0, 12)}… same as ${prev.path}`);
        return { verdict: 'duplicate', reason: 'the same file (identical SHA-256) is already saved', facts, duplicateOf: prev };
      }
    }
    this.log(`NEW | ${facts.name} ${facts.sizeBytes}B sha256=${facts.sha256.slice(0, 12)}…`);
    return { verdict: 'new', reason: 'ok', facts };
  }

  async commit(a: { path: string; sourceUrl: string; facts: FileFacts }): Promise<void> {
    const rec: HashRecord = { sha256: a.facts.sha256, size: a.facts.sizeBytes, sourceUrl: a.sourceUrl, name: a.facts.name, path: a.path, ts: (this.d.now ?? Date.now)() };
    await this.save(addRecord(await this.load(), rec));
  }

  async list(): Promise<HashRecord[]> { return this.load(); }
}

export function parseFacts(raw: string): FileFacts {
  try {
    const o = JSON.parse(raw);
    return {
      exists: !!o.exists, ok: !!o.ok, reason: String(o.reason ?? ''), sha256: String(o.sha256 ?? ''),
      sizeBytes: Number(o.sizeBytes) || 0, name: String(o.name ?? ''), isApk: !!o.isApk,
    };
  } catch { return { exists: false, ok: false, reason: 'unreadable inspection result', sha256: '', sizeBytes: 0, name: '' }; }
}

export const sizeText = (b: number) => (b > 0 ? `${b.toLocaleString('en-US')} bytes (${(b / 1048576).toFixed(2)} MB)` : 'unknown');

/** The text the model must read out after an approved APK was saved: all four facts, and a clear "NOT installed". */
export function describeSavedApk(a: { facts: FileFacts; path: string; sourceUrl: string }): string {
  const f = a.facts;
  if (!f.exists || !f.ok) {
    return `APK REJECTED: ${f.reason || 'the file failed the integrity check'}. It was not installed. Tell the user the download looks fake or corrupted.`;
  }
  return [
    'APK saved in the phone\'s safe storage and verified. It has NOT been installed and Jarvis will never install it by itself.',
    `File name: ${f.name}`,
    `Exact size: ${sizeText(f.sizeBytes)}`,
    `Source URL: ${a.sourceUrl}`,
    `SHA-256: ${f.sha256}`,
    `Saved at: ${a.path}`,
    'Read all four facts (file name, exact size, source URL, SHA-256) to the user and suggest comparing the SHA-256 with the one the publisher shows. Installing is only possible by the user, by hand, after their own explicit yes.',
  ].join('\n');
}
