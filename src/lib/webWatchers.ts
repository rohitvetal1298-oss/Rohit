import { readKey, writeKey, uid } from '../storage/store';
import type { Settings } from '../types';
import { sha256 } from './sha256';
import { safePublicHttpUrl } from './researchDownloadTools';
import { addSchedule, loadSchedules, parseWhen, removeSchedule } from './schedules';

/**
 * Website change watchers (no Room / WorkManager): entries live in one JSON value (AsyncStorage via readKey/writeKey)
 * and are checked by the app's existing scheduler (one hourly "watchers" schedule, see scheduleTask.ts).
 * A check fetches the page, builds a SHA-256 fingerprint of the CLEAN VISIBLE TEXT + the document/media links, and alerts
 * (notification + Telegram) when the fingerprint differs from the last one. The first check only records a baseline.
 * Page HTML is never stored: only the hash and the list of document links.
 */
export const WATCHERS_KEY = 'amitai:webwatchers:v1';
export const MIN_INTERVAL_MIN = 30;
export const DEFAULT_INTERVAL_MIN = 360;
const MAX_WATCHERS = 15;
const MAX_LINKS = 200;
const MAX_HTML_CHARS = 1_500_000;

export interface Watcher {
  id: string; url: string; label: string;
  /** SHA-256 of visible text + document links; '' until the first (baseline) check. */
  lastHash: string;
  intervalMin: number;
  lastCheckedAt: number; lastChangeAt: number;
  /** Document / media links seen last time, so a NEW pdf can be named in the alert. */
  lastLinks: string[];
  /** Module 5: ETag / size / last-modified signature per document link, to catch a PDF replaced IN PLACE (same URL). */
  lastLinkMeta?: Record<string, string>;
  lastError?: string;
  /** Optional: re-run the web agent on a change (for expiring keys). Only honoured for URLs approved in Settings. */
  refreshGoal?: string; refreshTarget?: string;
  createdAt: number;
}

/* ------------------------------ pure helpers ------------------------------ */

const ENTITIES: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&nbsp;': ' ' };

/** Visible text only: scripts, styles, comments, hidden/nav-less noise tags removed, entities decoded, whitespace collapsed. */
export function cleanVisibleText(html: string): string {
  return String(html ?? '')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|template|iframe)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<(br|p|div|li|tr|h[1-6]|section|article)\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(?:amp|lt|gt|quot|#39|nbsp);/g, m => ENTITIES[m] ?? ' ')
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/ ?\n ?/g, '\n').replace(/\n{2,}/g, '\n')
    .trim();
}

const DOC_EXT = /\.(pdf|docx?|xlsx?|pptx?|zip|rar|7z|apk|csv|mp3|mp4|jpg|jpeg|png)(?:$|[?#])/i;

/** Absolute, de-duplicated links to documents / media (PDF, DOC, ZIP, APK, images ...). Sorted so order changes do not matter. */
export function extractDocLinks(html: string, baseUrl: string): string[] {
  const out = new Set<string>();
  const re = /(?:href|src)\s*=\s*["']([^"'#][^"']*)["']/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(String(html ?? ''))) && out.size < MAX_LINKS) {
    const href = m[1].trim().replace(/&amp;/g, '&');
    if (!DOC_EXT.test(href)) continue;
    try { out.add(new URL(href, baseUrl).toString()); } catch { /* skip malformed */ }
  }
  return [...out].sort();
}

export interface Fingerprint { hash: string; links: string[]; textLength: number }

/** Visitor / hit counters change on every load and must not look like an update. Dates and times are NEVER stripped (a moved deadline is real). */
export function stripVolatile(text: string): string {
  return text.replace(/\b(visitors?|visits?|hits?|page ?views?|views?|counter|online now|users online)\b[^\n\d]{0,12}\d[\d,. ]*/gi, '$1 #');
}

export function fingerprint(html: string, baseUrl: string): Fingerprint {
  const text = stripVolatile(cleanVisibleText(html));
  const links = extractDocLinks(html, baseUrl);
  return { hash: sha256(`${text}\n--links--\n${links.join('\n')}`), links, textLength: text.length };
}

export interface CheckOutcome {
  baseline: boolean; changed: boolean; newLinks: string[]; hash: string; links: string[];
  /** Document links replaced in place (same URL, new content). */
  updatedLinks?: string[];
}

/** Compares a fresh fingerprint with the watcher's last one. The first run is a baseline and never alerts. */
export function compareFingerprint(w: Pick<Watcher, 'lastHash' | 'lastLinks'>, fp: Fingerprint): CheckOutcome {
  const baseline = !w.lastHash;
  const seen = new Set(w.lastLinks);
  return { baseline, changed: !baseline && w.lastHash !== fp.hash, newLinks: baseline ? [] : fp.links.filter(l => !seen.has(l)), hash: fp.hash, links: fp.links };
}

export const fileNameOf = (url: string) => decodeURIComponent(url.split(/[?#]/)[0].split('/').pop() || url);

/** Message for the notification / Telegram. */
export function changeMessage(w: Watcher, o: CheckOutcome): string {
  const files = o.newLinks.slice(0, 8).map(l => `• ${fileNameOf(l)}\n  ${l}`).join('\n');
  return `${w.label}: new update on the page\n${w.url}` +
    (o.newLinks.length ? `\n\nNew document${o.newLinks.length > 1 ? 's' : ''}:\n${files}${o.newLinks.length > 8 ? `\n…and ${o.newLinks.length - 8} more` : ''}` : '') +
    (o.updatedLinks?.length ? `\n\nUpdated in place (same link, new file):\n${o.updatedLinks.slice(0, 6).map(l => `• ${fileNameOf(l)}\n  ${l}`).join('\n')}` : '') +
    (!o.newLinks.length && !o.updatedLinks?.length ? '\n\nThe page text changed.' : '');
}

/** Auto-refresh is allowed only for URLs the user listed in Settings (one per line: full URL prefix or just a domain). */
export function isApprovedRefreshUrl(settings: Pick<Settings, 'webAgentApprovedUrls'>, url: string): boolean {
  let host = '';
  try { host = new URL(url).hostname.toLowerCase().replace(/^www\./, ''); } catch { return false; }
  const lines = String(settings.webAgentApprovedUrls ?? '').split(/\r?\n/).map(l => l.trim().toLowerCase()).filter(Boolean);
  return lines.some(l => {
    if (/^https?:\/\//.test(l)) return url.toLowerCase().startsWith(l);
    return host === l.replace(/^www\./, '');
  });
}

export const isDue = (w: Watcher, now: number, factor = 1) => !w.lastCheckedAt || now - w.lastCheckedAt >= w.intervalMin * 60_000 * factor;

/* -------------------------------- storage -------------------------------- */

export async function loadWatchers(): Promise<Watcher[]> {
  try {
    const a = JSON.parse((await readKey(WATCHERS_KEY)) || '[]');
    return Array.isArray(a) ? a.filter((w: any) => w && typeof w.url === 'string' && typeof w.id === 'string') : [];
  } catch { return []; }
}
export const saveWatchers = (list: Watcher[]) => writeKey(WATCHERS_KEY, JSON.stringify(list));

export async function addWatcher(f: { url: string; label?: string; intervalMin?: number; refreshGoal?: string; refreshTarget?: string }, now = Date.now()): Promise<Watcher> {
  const url = String(f.url ?? '').trim();
  if (!safePublicHttpUrl(url)) throw new Error('Please give a full public http(s) website address.');
  const list = await loadWatchers();
  const existing = list.find(w => w.url === url);
  if (existing) return existing;
  if (list.length >= MAX_WATCHERS) throw new Error(`You can watch at most ${MAX_WATCHERS} websites. Remove one first.`);
  const w: Watcher = {
    id: uid(), url, label: (f.label || new URL(url).hostname.replace(/^www\./, '')).slice(0, 60), lastHash: '',
    intervalMin: Math.max(MIN_INTERVAL_MIN, Math.floor(Number(f.intervalMin) || DEFAULT_INTERVAL_MIN)),
    lastCheckedAt: 0, lastChangeAt: 0, lastLinks: [], createdAt: now,
    refreshGoal: f.refreshGoal?.trim() || undefined, refreshTarget: f.refreshTarget?.trim().toUpperCase() || undefined,
  };
  await saveWatchers([w, ...list]);
  return w;
}

export async function removeWatcher(idOrUrlOrLabel: string): Promise<Watcher | null> {
  const q = idOrUrlOrLabel.trim().toLowerCase();
  const list = await loadWatchers();
  const hit = list.find(w => w.id === idOrUrlOrLabel || w.url.toLowerCase() === q || w.label.toLowerCase() === q);
  if (!hit) return null;
  await saveWatchers(list.filter(w => w.id !== hit.id));
  return hit;
}

/* -------------------------------- checking -------------------------------- */

export interface WatcherDeps {
  fetchHtml(url: string): Promise<string>;
  notify(title: string, body: string, id: string): Promise<unknown>;
  telegram(settings: Settings, text: string): Promise<boolean>;
  /** Runs the web agent for an approved auto-refresh; returns text for the alert. */
  refresh(settings: Settings, w: Watcher): Promise<string>;
  /** Light HEAD of one document link -> "etag|length|last-modified" ('' when unknown). */
  headMeta?(url: string): Promise<string>;
  now(): number;
  log(line: string): void;
}

async function defaultFetchHtml(url: string): Promise<string> {
  const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), 20_000) : null;
  try {
    const r = await fetch(url, { signal: ctl?.signal as any, headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/124.0 Mobile Safari/537.36', Accept: 'text/html,application/xhtml+xml' } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return (await r.text()).slice(0, MAX_HTML_CHARS);
  } finally { if (timer) clearTimeout(timer); }
}

const META_LINK = /\.(pdf|docx?|xlsx?|zip)(?:$|[?#])/i;
const MAX_META_LINKS = 6;

async function defaultHeadMeta(url: string): Promise<string> {
  const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), 8_000) : null;
  try {
    const r = await fetch(url, { method: 'HEAD', signal: ctl?.signal as any });
    if (!r.ok) return '';
    const h = (n: string) => r.headers.get(n) || '';
    const sig = `${h('etag')}|${h('content-length')}|${h('last-modified')}`;
    return sig === '||' ? '' : sig;
  } catch { return ''; } finally { if (timer) clearTimeout(timer); }
}

/** Pure: links whose signature differs from the last one (both known) = the file was replaced without a new URL. */
export function changedInPlace(prev: Record<string, string> | undefined, now: Record<string, string>): string[] {
  if (!prev) return [];
  return Object.keys(now).filter(l => now[l] && prev[l] && now[l] !== prev[l]);
}

function defaultDeps(): WatcherDeps {
  return {
    fetchHtml: defaultFetchHtml,
    notify: (t, b, id) => require('./native').notify(t, b, id),
    telegram: (s, text) => require('./webAgentTools').defaultWebAgentHooks.notifyTelegram(s, text),
    refresh: async (s, w) => {
      const { executeWebAgentTool } = require('./webAgentTools');
      const r = await executeWebAgentTool({ start_url: w.url, goal: w.refreshGoal, target_type: w.refreshTarget || 'AUTO' }, s);
      return String(r?.content ?? '');
    },
    now: () => Date.now(),
    log: l => { try { console.log(l); } catch { /* ignore */ } },
  };
}

export interface RunSummary { checked: number; changed: number; errors: number; summary: string }

/** Checks every watcher that is due (or all of them with [force]) one after another. Never throws. */
export async function runDueWatchers(
  settings: Settings,
  /** `dueFactor` < 1 lets a watcher run early (Module 6: charging + idle); `onlyUrls` checks just those pages (pre-fetch). */
  opts: { force?: boolean; deps?: Partial<WatcherDeps>; dueFactor?: number; onlyUrls?: string[] } = {},
): Promise<RunSummary> {
  const d = { ...defaultDeps(), ...opts.deps };
  const list = await loadWatchers();
  let checked = 0, changed = 0, errors = 0;
  const lines: string[] = [];
  for (const w of list) {
    const now = d.now();
    if (opts.onlyUrls && !opts.onlyUrls.includes(w.url)) continue;
    if (!opts.force && !isDue(w, now, opts.dueFactor ?? 1)) continue;
    checked++;
    try {
      const fp = fingerprint(await d.fetchHtml(w.url), w.url);
      const o = compareFingerprint(w, fp);
      // Module 5: a PDF replaced under the same URL is a change too. Only a few HEADs, and only where a real network layer is wired.
      const headMeta = d.headMeta ?? (opts.deps?.fetchHtml ? undefined : defaultHeadMeta);
      let meta: Record<string, string> = {};
      if (headMeta) {
        for (const l of fp.links.filter(x => META_LINK.test(x)).slice(0, MAX_META_LINKS)) meta[l] = await headMeta(l).catch(() => '');
      }
      o.updatedLinks = changedInPlace(w.lastLinkMeta, meta);
      if (!o.baseline && o.updatedLinks.length) o.changed = true;
      w.lastHash = fp.hash; w.lastLinks = fp.links; w.lastLinkMeta = Object.keys(meta).length ? meta : w.lastLinkMeta; w.lastCheckedAt = now; w.lastError = undefined;
      if (o.baseline) { d.log(`[JarvisWebAgent] Watcher | baseline saved | ${w.url}`); lines.push(`${w.label}: watching (baseline saved)`); continue; }
      if (!o.changed) { d.log(`[JarvisWebAgent] Watcher | no change | ${w.url}`); continue; }
      changed++; w.lastChangeAt = now;
      let msg = changeMessage(w, o);
      d.log(`[JarvisWebAgent] Watcher | CHANGED | ${w.url} | ${o.newLinks.length} new link(s)`);
      d.log(`[JarvisSovereign] Watcher | CHANGED ${w.url} new=${o.newLinks.length} updated=${o.updatedLinks?.length ?? 0} hash=${o.hash.slice(0, 12)}…`);
      if (w.refreshGoal && isApprovedRefreshUrl(settings, w.url)) {
        try { msg += `\n\nAuto-refresh result:\n${(await d.refresh(settings, w)).slice(0, 1500)}`; }
        catch (e: any) { msg += `\n\nAuto-refresh failed: ${e?.message ?? e}`; }
      } else if (w.refreshGoal) msg += '\n\n(Auto-refresh skipped: this URL is not in Settings → approved auto-refresh URLs.)';
      await d.notify(`🔔 ${w.label}`, msg.slice(0, 600), `watch-${w.id}`).catch(() => {});
      await d.telegram(settings, msg).catch(() => false);
      lines.push(`${w.label}: CHANGED${o.newLinks.length ? ` (${o.newLinks.length} new file${o.newLinks.length > 1 ? 's' : ''})` : ''}`);
    } catch (e: any) {
      errors++; w.lastCheckedAt = now; w.lastError = String(e?.message ?? e).slice(0, 200);
      d.log(`[JarvisWebAgent] Watcher | check failed | ${w.url} | ${w.lastError}`);
      lines.push(`${w.label}: check failed (${w.lastError})`);
    }
  }
  if (checked) await saveWatchers(list).catch(() => {});
  return { checked, changed, errors, summary: checked ? lines.join('\n') || 'No changes.' : 'No watcher was due.' };
}

/**
 * Nightly consolidation: refreshes hashes/links as a silent baseline only.
 * It deliberately never notifies, sends Telegram, or runs an auto-refresh mission.
 *
 * A page that has ALREADY changed since the last real check is never adopted as the new baseline: that would swallow
 * the change and the user would never be alerted. Such a watcher is left exactly as it was (`held`), so the next normal
 * check (which does alert, through the usual notification / Telegram hooks) still sees the change.
 */
export async function refreshWatcherBaselines(opts: { fetchHtml?: (url: string) => Promise<string>; now?: () => number; log?: (line: string) => void } = {}): Promise<{ refreshed: number; errors: number; held: number }> {
  const fetchPage = opts.fetchHtml ?? defaultFetchHtml;
  const now = opts.now ?? (() => Date.now());
  const log = opts.log ?? (() => {});
  const list = await loadWatchers();
  let refreshed = 0, errors = 0, held = 0, touched = false;
  for (const w of list.slice(0, MAX_WATCHERS)) {
    try {
      const fp = fingerprint(await fetchPage(w.url), w.url);
      const cmp = compareFingerprint(w, fp);
      if (!cmp.baseline && (cmp.changed || cmp.newLinks.length)) {
        held++;
        log(`[JarvisSovereign] Nightly | watcher changed, baseline NOT refreshed (next check will alert) ${w.url}`);
        continue;
      }
      w.lastHash = fp.hash;
      w.lastLinks = fp.links;
      w.lastCheckedAt = now();
      w.lastError = undefined;
      refreshed++; touched = true;
      log(`[JarvisSovereign] Nightly | watcher baseline refreshed ${w.url}`);
    } catch (e: any) {
      errors++; touched = true;
      w.lastError = String(e?.message ?? e).slice(0, 200);
      log(`[JarvisSovereign] Nightly | watcher baseline failed ${w.url}: ${w.lastError}`);
    }
  }
  if (touched) await saveWatchers(list);
  return { refreshed, errors, held };
}

/** Human-readable list for the model / Settings. */
export function describeWatchers(list: Watcher[]): string {
  if (!list.length) return 'No websites are being watched.';
  return list.map(w => `• ${w.label} — ${w.url} (every ${w.intervalMin >= 60 ? `${Math.round(w.intervalMin / 60)} h` : `${w.intervalMin} min`}; ` +
    `${w.lastCheckedAt ? `last checked ${new Date(w.lastCheckedAt).toLocaleString()}` : 'not checked yet'}${w.lastChangeAt ? `; last change ${new Date(w.lastChangeAt).toLocaleString()}` : ''}${w.lastError ? `; last error: ${w.lastError}` : ''})`).join('\n');
}

/* ------------------------- the one hourly scheduler job ------------------------- */

/** Makes sure the app's existing scheduler has ONE hourly "watchers" job (it checks every watcher that is due). */
export async function ensureWatcherSchedule(): Promise<void> {
  const list = await loadSchedules();
  if (list.some(s => s.kind === 'watchers')) return;
  const parsed = parseWhen('hourly');
  if (!parsed.ok) return;
  await addSchedule({ title: 'Website watchers', prompt: 'Check the watched websites for new updates', when: 'hourly', parsed, kind: 'watchers' });
}

export async function dropWatcherScheduleIfEmpty(): Promise<void> {
  if ((await loadWatchers()).length) return;
  for (const s of (await loadSchedules()).filter(x => x.kind === 'watchers')) await removeSchedule(s.id);
}
