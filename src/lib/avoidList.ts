/**
 * Sovereign · Module 6 — Negative memory (dead-end cache), pure TypeScript + one small JSON value.
 *
 * Remembers what already failed so the agent does not try it again:
 *   - ad-trap / spam-popup URLs and hosts        (kind 'url',      scope 'domain:<host>')
 *   - selectors / labels that led nowhere        (kind 'selector' | 'label', scope 'domain:<host>' or 'app:<pkg>')
 *   - Shizuku coordinates that did nothing       (kind 'coord',    scope 'app:<pkg>', value 'x,y@<screenSig>')
 *
 * One failure is a fluke; a dead end is only *avoided* after it repeated (`THRESHOLD`). Ad-trap URLs count at once
 * (a spam redirect is never what the user asked for). Entries expire (30 days idle, 90 days when they kept
 * repeating) so a fixed site is never blocked forever. Nothing here touches the network or a screen.
 */

export type AvoidKind = 'url' | 'selector' | 'label' | 'coord';

export interface AvoidEntry {
  scope: string; kind: AvoidKind; value: string; reason: string;
  hits: number; firstAt: number; lastAt: number;
}

export const AVOID_KEY = 'amitai:avoidlist:v1';
export const MAX_ENTRIES = 300;
const DAY = 86_400_000;
export const TTL_MS = 30 * DAY;
export const HARD_TTL_MS = 90 * DAY;
/** hits needed before the agent skips it (a spam redirect is skipped after one sighting). */
export const THRESHOLD: Record<AvoidKind, number> = { url: 1, selector: 2, label: 2, coord: 2 };
/** an entry that failed this many times lives for HARD_TTL_MS */
export const HARD_HITS = 4;

export const domainScope = (urlOrHost: string) => `domain:${hostOf(urlOrHost)}`;
export const appScope = (pkg: string) => `app:${String(pkg || '').trim().toLowerCase()}`;

export function hostOf(urlOrHost: string): string {
  const s = String(urlOrHost || '').trim();
  const m = /^[a-z][a-z0-9+.-]*:\/\/([^/?#:]+)/i.exec(s);
  return (m ? m[1] : s.split(/[/?#:]/)[0]).toLowerCase().replace(/^www\./, '');
}

/** Stable form of a value so the same dead end always lands on the same entry. */
export function normalizeValue(kind: AvoidKind, value: string): string {
  const v = String(value || '').trim();
  if (kind === 'url') {
    try { const u = new URL(v); return `${u.hostname.replace(/^www\./, '').toLowerCase()}${u.pathname.replace(/\/+$/, '')}`; }
    catch { return v.toLowerCase().replace(/^https?:\/\/(www\.)?/, '').replace(/[?#].*$/, '').replace(/\/+$/, ''); }
  }
  if (kind === 'coord') return v;
  return v.toLowerCase().replace(/\s+/g, ' ').slice(0, 160);
}

/** x,y snapped to a 24 px grid (a finger / retry is never pixel exact) + a short screen signature. */
export function coordValue(x: number, y: number, screenSig = ''): string {
  const g = (n: number) => Math.round(n / 24) * 24;
  return `${g(x)},${g(y)}@${screenSig || '*'}`;
}

export function pruneEntries(list: AvoidEntry[], now: number): AvoidEntry[] {
  return list
    .filter(e => now - e.lastAt <= (e.hits >= HARD_HITS ? HARD_TTL_MS : TTL_MS))
    .sort((a, b) => b.lastAt - a.lastAt)
    .slice(0, MAX_ENTRIES);
}

/** Pure: returns the new list. */
export function addDeadEnd(list: AvoidEntry[], scope: string, kind: AvoidKind, value: string, reason: string, now: number): AvoidEntry[] {
  const v = normalizeValue(kind, value);
  if (!scope || !v) return list;
  const next = list.map(e => ({ ...e }));
  const hit = next.find(e => e.scope === scope && e.kind === kind && e.value === v);
  if (hit) { hit.hits++; hit.lastAt = now; hit.reason = reason.slice(0, 120) || hit.reason; }
  else next.push({ scope, kind, value: v, reason: reason.slice(0, 120), hits: 1, firstAt: now, lastAt: now });
  return pruneEntries(next, now);
}

/** Pure: a dead end that worked after all is forgotten at once. */
export function clearDeadEnd(list: AvoidEntry[], scope: string, kind: AvoidKind, value: string): AvoidEntry[] {
  const v = normalizeValue(kind, value);
  return list.filter(e => !(e.scope === scope && e.kind === kind && e.value === v));
}

export function isAvoided(list: AvoidEntry[], scope: string, kind: AvoidKind, value: string, now: number): AvoidEntry | null {
  const v = normalizeValue(kind, value);
  const e = list.find(x => x.scope === scope && x.kind === kind && x.value === v);
  if (!e) return null;
  if (now - e.lastAt > (e.hits >= HARD_HITS ? HARD_TTL_MS : TTL_MS)) return null;
  return e.hits >= THRESHOLD[kind] ? e : null;
}

/** A URL is a known dead end when the exact page, or its whole host (as an ad host), was recorded. */
export function urlAvoided(list: AvoidEntry[], url: string, now: number): AvoidEntry | null {
  const host = hostOf(url);
  const scopes = [domainScope(host), ...list.filter(e => e.kind === 'url').map(e => e.scope)];
  for (const s of new Set(scopes)) {
    const e = isAvoided(list, s, 'url', url, now) ?? isAvoided(list, s, 'url', host, now);
    if (e) return e;
  }
  return null;
}

/** Plain-text hint for the web agent / model: what NOT to open or press on this site or app. Empty = nothing known. */
export function avoidHints(list: AvoidEntry[], scope: string, now: number, max = 12): string {
  const rows = list
    .filter(e => e.scope === scope && e.hits >= THRESHOLD[e.kind] && now - e.lastAt <= (e.hits >= HARD_HITS ? HARD_TTL_MS : TTL_MS))
    .sort((a, b) => b.hits - a.hits || b.lastAt - a.lastAt)
    .slice(0, max);
  if (!rows.length) return '';
  const label: Record<AvoidKind, string> = { url: 'ad/spam link', selector: 'dead selector', label: 'button that led nowhere', coord: 'tap spot that did nothing' };
  return `Known dead ends here (skip them): ${rows.map(e => `${label[e.kind]} "${e.value}"${e.reason ? ` (${e.reason})` : ''}`).join('; ')}.`;
}

/* ------------------------------------------------------------ storage */

export interface AvoidStore { get(k: string): Promise<string | null>; set(k: string, v: string): Promise<void> }

export async function loadAvoid(store: AvoidStore): Promise<AvoidEntry[]> {
  try {
    const v = JSON.parse((await store.get(AVOID_KEY)) || '[]');
    return Array.isArray(v) ? v.filter(e => e && typeof e.scope === 'string' && typeof e.value === 'string' && e.kind in THRESHOLD) : [];
  } catch { return []; }
}

export async function recordDeadEnd(store: AvoidStore, scope: string, kind: AvoidKind, value: string, reason: string, now = Date.now(), log?: (l: string) => void): Promise<void> {
  try {
    const next = addDeadEnd(await loadAvoid(store), scope, kind, value, reason, now);
    await store.set(AVOID_KEY, JSON.stringify(next));
    log?.(`[JarvisSovereign] AvoidList | + ${scope} ${kind} "${normalizeValue(kind, value)}" (${reason})`);
  } catch { /* negative memory is best effort */ }
}

export async function forgetDeadEnd(store: AvoidStore, scope: string, kind: AvoidKind, value: string): Promise<void> {
  try { await store.set(AVOID_KEY, JSON.stringify(clearDeadEnd(await loadAvoid(store), scope, kind, value))); } catch { /* ignore */ }
}

/** Nightly tidy-up: drops expired entries; returns how many went. */
export async function pruneAvoid(store: AvoidStore, now = Date.now()): Promise<number> {
  const before = await loadAvoid(store);
  const after = pruneEntries(before, now);
  if (after.length !== before.length) await store.set(AVOID_KEY, JSON.stringify(after));
  return before.length - after.length;
}

/** Popup log lines of the native engine ("Popup drop | <why> | <url>") -> URLs worth remembering as ad traps. */
export function adTrapUrlsFromEvents(events: Array<{ kind: string; text: string }>): string[] {
  const out = new Set<string>();
  for (const e of events) {
    if (e.kind !== 'popup' || !/^Popup(?:\/redirect)? drop/i.test(e.text)) continue;
    const m = /(https?:\/\/[^\s|]+)/i.exec(e.text);
    if (m) out.add(m[1]);
  }
  return [...out];
}
