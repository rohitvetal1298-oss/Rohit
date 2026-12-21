/**
 * Module 8 - Trend & Paradox Story Scout (Hindi Shorts: mystery, unsolved history, military mind-games, science secrets).
 *
 * Free sources only, plain fetch (8 s timeout, no key): YouTube suggest, Google Trends RSS, Wikipedia "On this day".
 * A topic passes only when (1) it looks like a Paradox Story (a feared / brilliant figure did something that looks
 * absurd), (2) it is grounded by a real Wikipedia summary (hi first for Devanagari queries, else en), and
 * (3) its SHA-256 fingerprint was never used before. The grounding extract travels on to the script writer and critic.
 * `preFlightRecon` is not a function in this codebase, so nothing here uses it.
 */
import { sha256 } from '../sha256';
import { defaultKv, pausedGuard, ytLog, type YtKV, type YtLog } from './ytGuard';

export const USED_TOPICS_KEY = 'amitai:yt:usedTopics:v1';
export const MAX_USED = 2000;
export const MAX_GROUNDING_CHARS = 1500;
const MIN_GROUNDING_CHARS = 120;
const MAX_LOOKUPS = 12;

export type TopicSource = 'suggest' | 'trends' | 'onthisday';

export interface Grounding { title: string; lang: 'hi' | 'en'; description: string; extract: string; url: string }

export interface TopicCandidate {
  title: string;          // canonical Wikipedia page title (the entity)
  query: string;          // what surfaced it
  source: TopicSource;
  coreAction: string;     // stable short description of the page, used in the fingerprint
  fingerprint: string;    // sha256 hex
  paradoxScore: number;
  grounding: Grounding;
}

export interface ScoutResult {
  paused: boolean;
  candidates: TopicCandidate[];
  considered: number;
  rejected: { notParadox: number; noGrounding: number; duplicate: number };
}

export interface ScoutDeps {
  fetchImpl?: (url: string, init?: any) => Promise<any>;
  kv?: YtKV;
  now?: () => number;
  log?: YtLog;
  timeoutMs?: number;
}

/* ------------------------------------------------------------ fingerprint + used topics (pure + storage) */

export function normalizeForFingerprint(s: string): string {
  let t = String(s ?? '');
  try { t = t.normalize('NFKC'); } catch { /* keep as is */ }
  return t.toLowerCase().replace(/[\s.,;:!?'"\u201c\u201d\u2018\u2019()\[\]{}\-_/\\|]+/g, '');
}

export const topicFingerprint = (entity: string, coreAction: string): string =>
  sha256(`${normalizeForFingerprint(entity)}|${normalizeForFingerprint(coreAction)}`);

const cleanFingerprints = (v: unknown): string[] => {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const x of v) {
    const s = String(x ?? '').toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(s) || seen.has(s)) continue;
    seen.add(s); out.push(s);
  }
  return out.slice(-MAX_USED);
};

/** Pure: union, oldest dropped past MAX_USED. Used to mirror usedTopics.json from the cloud (yt-state branch). */
export const mergeUsedFingerprints = (a: unknown, b: unknown): string[] => cleanFingerprints([...cleanFingerprints(a), ...cleanFingerprints(b)]);

export async function loadUsedFingerprints(kv?: YtKV): Promise<string[]> {
  try {
    const raw = await (kv ?? defaultKv()).get(USED_TOPICS_KEY);
    return raw ? cleanFingerprints(JSON.parse(raw)?.fingerprints) : [];
  } catch { return []; }
}

export async function saveUsedFingerprints(list: string[], kv?: YtKV, now = Date.now()): Promise<boolean> {
  try {
    await (kv ?? defaultKv()).set(USED_TOPICS_KEY, JSON.stringify({ v: 1, updatedAt: now, fingerprints: cleanFingerprints(list) }));
    return true;
  } catch { return false; }
}

/** Call after a storyboard was dispatched, so the story never repeats. */
export async function markTopicUsed(fingerprint: string, kv?: YtKV, now = Date.now()): Promise<boolean> {
  const list = await loadUsedFingerprints(kv);
  return saveUsedFingerprints(mergeUsedFingerprints(list, [fingerprint]), kv, now);
}

/* ------------------------------------------------------------ paradox heuristic (pure) */

const FIGURE_EN = /\b(king|queen|emperor|empress|general|commander|warlord|sultan|pharaoh|spy|scientist|genius|tyrant|strategist|admiral|khan|dictator|inventor|physicist|chancellor|marshal)\b/i;
const FIGURE_HI = /(\u0930\u093e\u091c\u093e|\u0938\u092e\u094d\u0930\u093e\u091f|\u0938\u0947\u0928\u093e\u092a\u0924\u093f|\u091c\u093e\u0938\u0942\u0938|\u0935\u0948\u091c\u094d\u091e\u093e\u0928\u093f\u0915|\u0936\u093e\u0938\u0915|\u092c\u093e\u0926\u0936\u093e\u0939|\u0930\u093e\u0928\u0940|\u0924\u093e\u0928\u093e\u0936\u093e\u0939)/;
const ODD_EN: RegExp[] = [
  /\bstrange\b/i, /\bbizarre\b/i, /\bwhy did\b/i, /\bopened? the gates?\b/i, /\bsurrender(?:ed)?\b/i, /\brefused\b/i,
  /\bignored\b/i, /\bmystery\b/i, /\bunsolved\b/i, /\btrick\b/i, /\bruse\b/i, /\bbluff\b/i, /\bparadox\b/i,
  /\bimpossible\b/i, /\babsurd\b/i, /\bfool(?:ish)?\b/i, /\bunexpected\b/i, /\bdecoy\b/i, /\bretreat(?:ed)?\b/i, /\bempty fort\b/i,
];
const ODD_HI: RegExp[] = [
  /\u0905\u091c\u0940\u092c/, /\u0915\u094d\u092f\u094b\u0902/, /\u0930\u0939\u0938\u094d\u092f/, /\u0905\u0928\u0938\u0941\u0932\u091d\u093e/,
  /\u091a\u093e\u0932/, /\u092a\u093e\u0917\u0932\u092a\u0928/, /\u0928\u093e\u092e\u0941\u092e\u0915\u093f\u0928/, /\u0927\u094b\u0916\u093e/, /\u092c\u0947\u0935\u0915\u0942\u092b/,
];

/** 0 = not a paradox story. 1 = hint. 2+ = a figure plus something odd, or several odd markers. */
export function paradoxScore(text: string): number {
  const t = String(text ?? '');
  if (!t.trim()) return 0;
  let score = FIGURE_EN.test(t) || FIGURE_HI.test(t) ? 1 : 0;
  let odd = 0;
  for (const re of [...ODD_EN, ...ODD_HI]) if (re.test(t)) odd++;
  return score + Math.min(odd, 2);
}

/* ------------------------------------------------------------ source parsers (pure) */

/** Google Trends RSS: titles of every <item>. */
export function parseTrendsRss(xml: string): string[] {
  const out: string[] = [];
  const re = /<item>[\s\S]*?<title>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(String(xml ?? '')))) { const t = m[1].trim(); if (t) out.push(t); }
  return out;
}

/** YouTube suggest (client=firefox) answers ["query", ["s1", "s2", ...]]. */
export function parseSuggest(json: unknown): string[] {
  const arr: any = json;
  if (!Array.isArray(arr) || !Array.isArray(arr[1])) return [];
  return arr[1].map((s: unknown) => String(s ?? '').trim()).filter(Boolean);
}

/** Wikipedia "On this day" events, each with its first page already carrying a summary. */
export function parseOnThisDay(json: any): Array<{ text: string; page: Grounding }> {
  const events: any[] = Array.isArray(json?.events) ? json.events : [];
  const out: Array<{ text: string; page: Grounding }> = [];
  for (const e of events) {
    const p = e?.pages?.[0];
    const extract = String(p?.extract ?? '').trim();
    const title = String(p?.titles?.normalized ?? p?.title ?? '').trim();
    if (!title || !extract) continue;
    out.push({
      text: String(e?.text ?? ''),
      page: { title, lang: 'en', description: String(p?.description ?? ''), extract, url: String(p?.content_urls?.desktop?.page ?? '') },
    });
  }
  return out;
}

const hasDevanagari = (s: string) => /[\u0900-\u097f]/.test(s);

/** Pure: a Wikipedia summary response becomes a Grounding, or null (disambiguation / too short / missing). */
export function groundingFromSummary(json: any, lang: 'hi' | 'en'): Grounding | null {
  if (!json || json.type === 'disambiguation') return null;
  const extract = String(json.extract ?? '').trim();
  const title = String(json.title ?? '').trim();
  if (!title || extract.length < MIN_GROUNDING_CHARS) return null;
  return {
    title, lang, description: String(json.description ?? '').trim(),
    extract: extract.slice(0, MAX_GROUNDING_CHARS),
    url: String(json.content_urls?.desktop?.page ?? ''),
  };
}

/* ------------------------------------------------------------ network (injectable) */

async function getJson(url: string, d: ScoutDeps, asText = false): Promise<any | null> {
  const f = d.fetchImpl ?? ((u: string, i?: any) => fetch(u, i));
  const ctl: any = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const t = setTimeout(() => ctl?.abort(), d.timeoutMs ?? 8000);
  try {
    const res = await f(url, { signal: ctl?.signal, headers: { Accept: asText ? 'text/xml,application/xml,*/*' : 'application/json' } });
    if (!res || !res.ok) return null;
    return asText ? await res.text() : await res.json();
  } catch { return null; } finally { clearTimeout(t); }
}

async function groundQuery(query: string, d: ScoutDeps): Promise<Grounding | null> {
  const langs: Array<'hi' | 'en'> = hasDevanagari(query) ? ['hi', 'en'] : ['en'];
  for (const lang of langs) {
    const found = await getJson(`https://${lang}.wikipedia.org/w/api.php?action=opensearch&search=${encodeURIComponent(query)}&limit=1&namespace=0&format=json`, d);
    const title = Array.isArray(found) && Array.isArray(found[1]) ? String(found[1][0] ?? '') : '';
    if (!title) continue;
    const g = groundingFromSummary(await getJson(`https://${lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title)}`, d), lang);
    if (g) return g;
  }
  return null;
}

const SEEDS: Array<{ q: string; hl: string }> = [
  { q: 'why did the general open the gates', hl: 'en' },
  { q: 'ruthless king did something strange', hl: 'en' },
  { q: 'strangest military trick in history', hl: 'en' },
  { q: 'unsolved mystery history', hl: 'en' },
  { q: 'genius commander bizarre decision', hl: 'en' },
  { q: '\u0907\u0924\u093f\u0939\u093e\u0938 \u0915\u093e \u0938\u092c\u0938\u0947 \u0905\u091c\u0940\u092c \u092b\u0948\u0938\u0932\u093e', hl: 'hi' },
  { q: '\u0938\u0947\u0928\u093e\u092a\u0924\u093f \u0915\u0940 \u0905\u091c\u0940\u092c \u091a\u093e\u0932', hl: 'hi' },
  { q: '\u0905\u0928\u0938\u0941\u0932\u091d\u093e \u0930\u0939\u0938\u094d\u092f \u0907\u0924\u093f\u0939\u093e\u0938', hl: 'hi' },
];

interface Raw { query: string; source: TopicSource; page?: Grounding; text: string }

/* ------------------------------------------------------------ main entry */

export async function scoutTopics(d: ScoutDeps = {}, maxResults = 5): Promise<ScoutResult> {
  const log = d.log ?? ytLog;
  const result: ScoutResult = { paused: false, candidates: [], considered: 0, rejected: { notParadox: 0, noGrounding: 0, duplicate: 0 } };
  if (await pausedGuard('topic scout', d.kv, log)) { result.paused = true; return result; }

  const used = new Set(await loadUsedFingerprints(d.kv));
  const raws: Raw[] = [];

  for (const s of SEEDS) {
    const json = await getJson(`https://suggestqueries.google.com/complete/search?client=firefox&ds=yt&hl=${s.hl}&q=${encodeURIComponent(s.q)}`, d);
    for (const q of parseSuggest(json)) raws.push({ query: q, source: 'suggest', text: q });
  }
  const trends = await getJson('https://trends.google.com/trending/rss?geo=IN', d, true);
  for (const q of parseTrendsRss(trends ?? '')) raws.push({ query: q, source: 'trends', text: q });

  const now = new Date((d.now ?? Date.now)());
  const mm = String(now.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(now.getUTCDate()).padStart(2, '0');
  const otd = await getJson(`https://en.wikipedia.org/api/rest_v1/feed/onthisday/events/${mm}/${dd}`, d);
  for (const e of parseOnThisDay(otd)) raws.push({ query: e.page.title, source: 'onthisday', page: e.page, text: `${e.text} ${e.page.extract}` });

  const seenRun = new Set<string>();
  let lookups = 0;
  const scored: TopicCandidate[] = [];
  for (const r of raws) {
    result.considered++;
    if (paradoxScore(r.text) < 1) { result.rejected.notParadox++; continue; }
    let g: Grounding | null = r.page ?? null;
    if (!g) {
      if (lookups >= MAX_LOOKUPS) continue;
      lookups++;
      g = await groundQuery(r.query, d);
    }
    if (!g) { result.rejected.noGrounding++; continue; }
    const score = paradoxScore(`${r.query} ${g.description} ${g.extract}`);
    if (score < 2) { result.rejected.notParadox++; continue; }
    const fingerprint = topicFingerprint(g.title, g.description);
    if (used.has(fingerprint) || seenRun.has(fingerprint)) { result.rejected.duplicate++; continue; }
    seenRun.add(fingerprint);
    scored.push({ title: g.title, query: r.query, source: r.source, coreAction: g.description, fingerprint, paradoxScore: score, grounding: g });
  }
  scored.sort((a, b) => b.paradoxScore - a.paradoxScore);
  result.candidates = scored.slice(0, Math.max(1, maxResults));
  log(`[JarvisYT] scout | considered=${result.considered} kept=${result.candidates.length} notParadox=${result.rejected.notParadox} noGrounding=${result.rejected.noGrounding} duplicate=${result.rejected.duplicate}`);
  return result;
}
