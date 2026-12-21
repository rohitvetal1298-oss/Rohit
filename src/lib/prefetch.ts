/**
 * Sovereign · Module 6 — predictive pre-fetcher (pure core, side effects injected).
 *
 * Shortly (at most 15 min) before the user's usual access time for a page, the approved pre-flight recon
 * (one HEAD, no WebView) and the watcher check run in the background and the result is cached on the phone. When the
 * user then asks for the link, the mission's recon step reuses the cached probe and the watcher alert is already out.
 *
 * "Approved" = the URL is a website watcher the user created, is in Settings' approved URL list, or is written in one of
 * the user's own schedules. A habit alone never makes an arbitrary site get fetched.
 */
import { dueForPrefetch, habitKeyOf, type Habits } from './habitCore';
import type { ProbeResult } from './preflight';
import type { Schedule } from './schedules';
import { nextRun } from './schedules';

export const PREFETCH_KEY = 'amitai:prefetch:v1';
export const PREFETCH_TTL_MS = 6 * 3600_000;
/** a mission's recon reuses a cached probe only while it is this fresh */
export const RECON_REUSE_MS = 20 * 60_000;
const MAX_ENTRIES = 30;
const URL_RE = /https?:\/\/[^\s<>"')\]]+/i;

export interface PrefetchEntry {
  url: string; ts: number; why: string;
  recon?: ProbeResult;
  watcher?: { changed: number; summary: string };
  error?: string;
}

export interface Candidate { url: string; why: string; key: string; minute: number }

export interface HabitBook { h: Habits; u: Record<string, string>; lastRun: Record<string, number> }

/** Pure: which URLs should be pre-fetched right now. Deduplicated, approved only. */
export function collectCandidates(a: {
  book: HabitBook; schedules: Schedule[]; now: number; approved(url: string): boolean;
}): Candidate[] {
  const out: Candidate[] = [];
  const seen = new Set<string>();
  const add = (c: Candidate) => { if (c.url && !seen.has(habitKeyOf(c.url))) { seen.add(habitKeyOf(c.url)); out.push(c); } };
  for (const d of dueForPrefetch(a.book.h, a.now, a.book.lastRun)) {
    const url = a.book.u[d.key];
    if (url && a.approved(url)) add({ url, why: `usual time ${fmt(d.minuteOfDay)} (${d.days} days)`, key: `${d.key}@${d.minuteOfDay}`, minute: d.minuteOfDay });
  }
  for (const s of a.schedules) {
    const m = URL_RE.exec(s.prompt || '');
    if (!m || !s.enabled) continue;
    const at = nextRun(s, a.now);
    if (at == null || at <= a.now || at - a.now > 15 * 60_000) continue;
    const key = `sched:${s.id}@${Math.floor(at / 60_000)}`;
    if (a.book.lastRun[key]) continue;
    add({ url: m[0].replace(/[.,;:!?]+$/, ''), why: `schedule "${s.title}" runs in ${Math.round((at - a.now) / 60_000)} min`, key, minute: 0 });
  }
  return out;
}

const fmt = (min: number) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

export interface PrefetchDeps {
  kv: { get(k: string): Promise<string | null>; set(k: string, v: string): Promise<void> };
  now(): number;
  probe(url: string): Promise<ProbeResult>;
  /** Runs the user's own watcher check for this URL (alerts only on a real change). null = this URL is not a watcher. */
  checkWatcher(url: string): Promise<{ changed: number; summary: string } | null>;
  log(line: string): void;
}

export async function loadPrefetch(kv: PrefetchDeps['kv']): Promise<PrefetchEntry[]> {
  try { const v = JSON.parse((await kv.get(PREFETCH_KEY)) || '[]'); return Array.isArray(v) ? v.filter(e => e && typeof e.url === 'string') : []; }
  catch { return []; }
}

/** The cached probe of [url] if it is fresh enough to replace a new one. */
export async function cachedRecon(kv: PrefetchDeps['kv'], url: string, now: number, maxAge = RECON_REUSE_MS): Promise<ProbeResult | null> {
  const k = habitKeyOf(url);
  const e = (await loadPrefetch(kv)).find(x => habitKeyOf(x.url) === k && x.recon && now - x.ts <= maxAge);
  return e?.recon ?? null;
}

export interface PrefetchSummary { ran: number; failed: number; lines: string[] }

/** Runs every candidate one after another (one at a time: 4 GB phone). Never throws. */
export async function runPrefetch(cands: Candidate[], d: PrefetchDeps, max = 3): Promise<PrefetchSummary> {
  const sum: PrefetchSummary = { ran: 0, failed: 0, lines: [] };
  if (!cands.length) return sum;
  let list = (await loadPrefetch(d.kv)).filter(e => d.now() - e.ts <= PREFETCH_TTL_MS);
  for (const c of cands.slice(0, max)) {
    const entry: PrefetchEntry = { url: c.url, ts: d.now(), why: c.why };
    try {
      entry.recon = await d.probe(c.url);
      entry.watcher = (await d.checkWatcher(c.url).catch(() => null)) ?? undefined;
      sum.ran++;
      const w = entry.watcher ? ` watcher:${entry.watcher.changed ? 'CHANGED' : 'no change'}` : '';
      const line = `${c.url} -> ${entry.recon.status} ${entry.recon.contentType || '?'}${entry.recon.dead ? ' DEAD' : ''}${w}`;
      sum.lines.push(line);
      d.log(`[JarvisSovereign] Prefetch | ${line} (${c.why})`);
    } catch (e: any) {
      entry.error = String(e?.message ?? e).slice(0, 160); sum.failed++;
      d.log(`[JarvisSovereign] Prefetch | failed ${c.url}: ${entry.error}`);
    }
    list = [entry, ...list.filter(x => habitKeyOf(x.url) !== habitKeyOf(c.url))].slice(0, MAX_ENTRIES);
    await d.kv.set(PREFETCH_KEY, JSON.stringify(list));
    await markRun(d.kv, c.key, d.now());
  }
  return sum;
}

const BOOK_RUN_KEY = 'amitai:habits:lastrun:v1';

export async function loadLastRun(kv: PrefetchDeps['kv']): Promise<Record<string, number>> {
  try { const v = JSON.parse((await kv.get(BOOK_RUN_KEY)) || '{}'); return v && typeof v === 'object' ? v : {}; } catch { return {}; }
}
async function markRun(kv: PrefetchDeps['kv'], key: string, now: number) {
  const m = await loadLastRun(kv);
  m[key] = now;
  for (const k of Object.keys(m)) if (now - m[k] > 2 * 86_400_000) delete m[k];
  await kv.set(BOOK_RUN_KEY, JSON.stringify(m));
}
