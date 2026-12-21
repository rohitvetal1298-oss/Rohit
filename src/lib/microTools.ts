/**
 * Module 7.2 — Self-authoring web micro-tools.
 *
 * These are declarative, read-only selector hints, never executable scripts.
 * No fetch/XHR/cookie/eval hooks, no arbitrary JS, and no write/click actions.
 */
export const MICROTOOLS_KEY = 'amitai:microtools:v1';
export const MICROTOOLS_MAX = 80;
export const MICROTOOL_TTL_MS = 90 * 24 * 60 * 60 * 1000;

export type SelectorKind = 'css' | 'text' | 'aria';
export interface ReadOnlySelectorRule {
  kind: SelectorKind;
  value: string;
  purpose: 'title' | 'content' | 'download_link' | 'date' | 'amount';
}
export interface WebMicroTool {
  domain: string;
  goalKey: string;
  rules: ReadOnlySelectorRule[];
  createdAt: number;
  updatedAt: number;
  hits: number;
}
export interface MicroToolStore { get(k: string): Promise<string | null>; set(k: string, v: string): Promise<void> }

const FORBIDDEN = /\b(fetch|xhr|xmlhttprequest|document\s*\.\s*cookie|cookie|eval|function|localstorage|sessionstorage|postmessage|websocket|sendBeacon)\b|(javascript|vbscript|data)\s*:/i;
// text/aria rules are shown to the web agent as hints, so they must be plain label text, never instructions.
const PLAIN_LABEL = /^[\p{L}\p{M}\p{N} _\-.,:&()#/']+$/u;
const INSTRUCTION_WORDS = /\b(ignore|instruction|instructions|prompt|system|assistant|password|credential|credentials|token|secret|otp|override|disregard)\b/i;
const CONTROL = /[\u0000-\u001f\u007f]/;
const domainOf = (v: string) => {
  try { return new URL(/^https?:\/\//i.test(v) ? v : `https://${v}`).hostname.toLowerCase().replace(/^www\./, ''); }
  catch { return ''; }
};
const goalOf = (v: string) => String(v || '').toLowerCase().replace(/https?:\/\/\S+/g, '').replace(/[^a-z0-9\u0900-\u097f]+/g, ' ').trim().slice(0, 80);

/** [fromStore] = the entry was written by this app earlier, so its own timestamps/hits may be kept.
 *  Model-authored input never sets timestamps or hit counts (otherwise expiry could be defeated). */
export function validateMicroTool(input: any, fromStore = false): WebMicroTool | null {
  if (!input || typeof input !== 'object') return null;
  const domain = domainOf(String(input.domain || ''));
  const goalKey = goalOf(String(input.goalKey || input.goal || ''));
  if (!domain || !goalKey || !Array.isArray(input.rules) || input.rules.length < 1 || input.rules.length > 12) return null;
  const rules: ReadOnlySelectorRule[] = [];
  for (const raw of input.rules) {
    if (!raw || !['css', 'text', 'aria'].includes(raw.kind) || !['title', 'content', 'download_link', 'date', 'amount'].includes(raw.purpose)) return null;
    const value = String(raw.value || '').trim();
    if (!value || value.length > 180 || CONTROL.test(value) || FORBIDDEN.test(value)) return null;
    // CSS selectors are constrained to selector syntax; never accept script-like values.
    if (raw.kind !== 'css' && (value.length > 80 || !PLAIN_LABEL.test(value) || INSTRUCTION_WORDS.test(value))) return null;
    if (raw.kind === 'css' && (!/^[a-zA-Z0-9_*.[\]="'():># +~,-]+$/.test(value) || value.includes('://'))) return null;
    rules.push({ kind: raw.kind, value, purpose: raw.purpose });
  }
  const now = Date.now();
  return {
    domain, goalKey, rules,
    createdAt: fromStore && Number.isFinite(input.createdAt) ? Math.min(now, Number(input.createdAt)) : now,
    // Stored entries keep their real last-use time so the 90-day expiry works; new ones start now.
    updatedAt: fromStore && Number.isFinite(input.updatedAt) ? Math.min(now, Number(input.updatedAt)) : now,
    hits: fromStore ? Math.max(0, Number(input.hits) || 0) : 0,
  };
}

export async function loadMicroTools(store: MicroToolStore, now = Date.now()): Promise<WebMicroTool[]> {
  try {
    const raw = JSON.parse((await store.get(MICROTOOLS_KEY)) || '[]');
    if (!Array.isArray(raw)) return [];
    return raw.map((x: any) => validateMicroTool(x, true)).filter((x): x is WebMicroTool => !!x && now - x.updatedAt <= MICROTOOL_TTL_MS)
      .sort((a, b) => b.updatedAt - a.updatedAt).slice(0, MICROTOOLS_MAX);
  } catch { return []; }
}

export async function saveMicroTool(store: MicroToolStore, input: any): Promise<boolean> {
  const rule = validateMicroTool(input);
  if (!rule) return false;
  const list = await loadMicroTools(store);
  const idx = list.findIndex(x => x.domain === rule.domain && x.goalKey === rule.goalKey);
  if (idx >= 0) {
    rule.createdAt = list[idx].createdAt;
    rule.hits = list[idx].hits;
    list.splice(idx, 1);
  }
  list.unshift(rule);
  await store.set(MICROTOOLS_KEY, JSON.stringify(list.slice(0, MICROTOOLS_MAX)));
  try { console.log(`[JarvisSovereign] MicroTool | saved domain=${rule.domain} goal=${rule.goalKey} rules=${rule.rules.length}`); } catch {}
  return true;
}

/** Exact-domain lookup only. User-provided URLs are never blocked by these hints. */
export async function microToolHints(store: MicroToolStore, url: string, goal: string): Promise<string> {
  const domain = domainOf(url), key = goalOf(goal);
  if (!domain || !key) return '';
  const list = await loadMicroTools(store);
  const hit = list.find(x => x.domain === domain && (key.includes(x.goalKey) || x.goalKey.includes(key)));
  if (!hit) return '';
  hit.hits++;
  hit.updatedAt = Date.now();
  await store.set(MICROTOOLS_KEY, JSON.stringify(list));
  return `Previously learned read-only selectors for ${domain} (hints only; verify against current page): ${hit.rules.map(r => `${r.purpose} via ${r.kind} selector "${r.value}"`).join('; ')}. Do not execute scripts or perform clicks/submissions from this cache.`;
}

/** Optional model-authored metadata envelope; only strict JSON is persisted. */
export function extractMicroToolCandidate(text: string): any | null {
  const marker = 'JARVIS_MICROTOOL_JSON:';
  const at = String(text || '').lastIndexOf(marker);
  if (at < 0) return null;
  const line = String(text).slice(at + marker.length).split(/\r?\n/, 1)[0].trim();
  try { return JSON.parse(line); } catch { return null; }
}
