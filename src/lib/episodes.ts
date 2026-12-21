/**
 * Sovereign · Module 6 — episodic mission memory (pure TypeScript + one small JSON value, offline).
 *
 * One compact record per finished mission: goal, target, files (name, path, SHA-256), outcome, errors and a short
 * "what was in it" digest. Lets the user ask "pichli PDF mein kya tha?" with no network and no model call.
 * Only compact facts are kept (never page HTML, never whole PDFs); the newest 200 records are stored.
 */
import type { Checkpoint } from './missionDag';

export const EPISODES_KEY = 'amitai:episodes:v1';
export const MAX_EPISODES = 200;
const DIGEST_CHARS = 700;

export interface EpisodeFile { name: string; path?: string; sha256?: string; sizeBytes?: number }
export interface Episode {
  id: string; ts: number; goal: string; target: string; source: string; route?: string;
  files: EpisodeFile[]; outcome: 'success' | 'failed' | 'cancelled' | 'paused' | 'duplicate'; errors: string[]; digest: string;
}

const clip = (s: unknown, n: number) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

/** Pure: a finished checkpoint -> one compact record. Returns null for a mission still running. */
export function episodeFromCheckpoint(cp: Checkpoint): Episode | null {
  if (cp.status === 'running') return null;
  const o = cp.completedOutputs ?? {};
  const route = o.intentRoute;
  const gate = o.integrityGate;
  const files: EpisodeFile[] = [];
  if (route?.name || gate?.name) {
    files.push({
      name: String(gate?.name || route?.name), path: gate?.path || route?.path,
      sha256: gate?.checked ? gate.sha256 : undefined, sizeBytes: gate?.checked ? gate.sizeBytes : undefined,
    });
  }
  const parts: string[] = [];
  if (o.invoiceOrNotice) {
    const n = o.invoiceOrNotice;
    parts.push(`Notice/invoice: deadline ${n.deadline ?? 'none'}; dates ${(n.dates ?? []).join(', ') || 'none'}; amounts ${(n.amounts ?? []).join(', ') || 'none'}; IDs ${(n.ids ?? []).join(', ') || 'none'}`);
  }
  if (o.studyPdf?.note) parts.push(String(o.studyPdf.note));
  if (o.fullReadBook?.note) parts.push(String(o.fullReadBook.note));
  if (o.apkGate) parts.push(`APK waiting for confirmation: ${o.apkGate.fileName} (${o.apkGate.sizeText}) from ${o.apkGate.sourceUrl}`);
  // the page text is stored once (fetchUrl / shizukuFallback); intentRoute no longer repeats it
  const rawText = route?.text ?? o.fetchUrl?.text ?? o.shizukuFallback?.text;
  if (rawText) parts.push(String(rawText));
  const errors = [cp.error, ...Object.entries(cp.stepErrors ?? {}).map(([k, v]) => `${k}: ${v}`)].filter(Boolean).map(e => clip(e, 200)) as string[];
  const outcome: Episode['outcome'] = cp.status === 'done' ? (gate?.verdict === 'duplicate' ? 'duplicate' : 'success') : cp.status === 'paused' ? 'paused' : cp.status === 'cancelled' ? 'cancelled' : 'failed';
  return {
    id: cp.missionId, ts: cp.timestamp, goal: clip(cp.goal, 200),
    target: clip(cp.input?.url ?? cp.input?.fileName ?? '', 300), source: cp.source, route: route?.route,
    files, outcome, errors: [...new Set(errors)].slice(0, 4), digest: clip(parts.join(' | '), DIGEST_CHARS),
  };
}

/** Pure: adds / replaces (same mission id) and keeps the newest MAX_EPISODES. Newest first. */
export function addEpisode(list: Episode[], e: Episode): Episode[] {
  return [e, ...list.filter(x => x.id !== e.id)].sort((a, b) => b.ts - a.ts).slice(0, MAX_EPISODES);
}

/** Pure: drops exact repeats (same target + same file hash + same outcome), keeping the newest. Used by the nightly tidy-up. */
export function dedupeEpisodes(list: Episode[]): { list: Episode[]; removed: number } {
  const seen = new Set<string>();
  const out: Episode[] = [];
  for (const e of [...list].sort((a, b) => b.ts - a.ts)) {
    const k = `${e.target}|${e.files.map(f => f.sha256 || f.name).join(',')}|${e.outcome}|${e.goal}`;
    if (seen.has(k)) continue;
    seen.add(k); out.push(e);
  }
  return { list: out, removed: list.length - out.length };
}

/* ------------------------------------------------------------ recall */

const STOP = new Set(['the', 'a', 'an', 'of', 'in', 'on', 'to', 'is', 'was', 'what', 'kya', 'tha', 'thi', 'the', 'mein', 'me', 'mai', 'ka', 'ki', 'ke', 'ko', 'se', 'hai', 'tha', 'wala', 'wali', 'bata', 'batao', 'mujhe', 'ye', 'woh', 'vo', 'aur', 'ek']);
const LAST = /\b(pichli|pichla|pichle|pehle wali|last|previous|latest|recent|abhi wali|ab tak ki|aakhri|आखिरी|पिछली|पिछला)\b/i;
const FILEWORD = /\b(pdf|file|document|kitab|book|notice|invoice|ticket|apk)\b|पीडीएफ|फाइल/i;

const tokens = (s: string) => (s.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? []).filter(t => !STOP.has(t));

/** Pure: best matching episodes for a question, newest preferred. "pichli PDF" with no other word = the latest one with a file. */
export function recall(list: Episode[], query: string, max = 3): Episode[] {
  const q = String(query || '');
  const qt = tokens(q).filter(t => !FILEWORD.test(t) && !LAST.test(t));
  const wantsLast = LAST.test(q) || !qt.length;
  const wantsFile = FILEWORD.test(q);
  const pool = [...list].sort((a, b) => b.ts - a.ts).filter(e => (wantsFile ? e.files.length > 0 : true));
  if (!qt.length) return pool.slice(0, wantsLast ? 1 : max);
  const scored = pool.map((e, i) => {
    const hay = `${e.goal} ${e.target} ${e.digest} ${e.files.map(f => f.name).join(' ')} ${e.route ?? ''}`.toLowerCase();
    const hit = qt.filter(t => hay.includes(t)).length;
    return { e, score: hit / qt.length + (wantsLast ? Math.max(0, 0.2 - i * 0.02) : 0) };
  }).filter(x => x.score >= 0.34).sort((a, b) => b.score - a.score || b.e.ts - a.e.ts);
  return scored.slice(0, max).map(x => x.e);
}

export function formatEpisode(e: Episode): string {
  const when = new Date(e.ts).toISOString().replace('T', ' ').slice(0, 16);
  const f = e.files.map(x => `${x.name}${x.sha256 ? ` (SHA-256 ${x.sha256}${x.sizeBytes ? `, ${x.sizeBytes} bytes` : ''})` : ''}${x.path ? ` at ${x.path}` : ''}`).join('; ');
  return [
    `${when} · ${e.outcome.toUpperCase()} · goal: ${e.goal || '—'}`,
    e.target ? `Source: ${e.target}` : '',
    f ? `File: ${f}` : '',
    e.digest ? `What it had: ${e.digest}` : '',
    e.errors.length ? `Problems: ${e.errors.join('; ')}` : '',
  ].filter(Boolean).join('\n');
}

export function formatRecall(hits: Episode[]): string {
  return hits.length
    ? `From the mission memory (offline, nothing was fetched again):\n\n${hits.map(formatEpisode).join('\n\n')}`
    : 'No earlier mission matches that. Nothing is stored for it yet.';
}

/* ------------------------------------------------------------ storage */

export interface EpisodeStore { get(k: string): Promise<string | null>; set(k: string, v: string): Promise<void> }

export async function loadEpisodes(store: EpisodeStore): Promise<Episode[]> {
  try { const v = JSON.parse((await store.get(EPISODES_KEY)) || '[]'); return Array.isArray(v) ? v.filter(e => e && typeof e.id === 'string' && Array.isArray(e.files)) : []; }
  catch { return []; }
}

export async function logEpisode(store: EpisodeStore, cp: Checkpoint, log?: (l: string) => void): Promise<void> {
  try {
    const e = episodeFromCheckpoint(cp);
    if (!e) return;
    await store.set(EPISODES_KEY, JSON.stringify(addEpisode(await loadEpisodes(store), e)));
    log?.(`[JarvisSovereign] Episode | ${e.id} ${e.outcome} files=${e.files.length} errors=${e.errors.length}`);
  } catch { /* the log is a convenience, never a reason to fail a mission */ }
}
