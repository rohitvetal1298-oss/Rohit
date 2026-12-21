/** Module 7.6: speculative intent pre-warming + zero-trust ephemeral web context.
 * Memory-only by design. Never persists page content, cookies, credentials, or browser state.
 */
export type IntentKind = 'download' | 'study' | 'notice' | 'book' | 'research' | 'unknown';
export interface IntentPrediction { kind: IntentKind; confidence: number; signals: string[] }
export interface EphemeralWebContext { missionId: string; host: string; createdAt: number; expiresAt: number; text: string; trust: 'untrusted'; }
const TTL_MS = 90_000;
const MAX_CONTEXTS = 12;
const MAX_TEXT = 6_000;
const contexts = new Map<string, EphemeralWebContext>();

export function predictIntent(goal: string): IntentPrediction {
  const g = String(goal || '').toLowerCase();
  // ASCII words use \b so "profile" never matches "file"; Hindi terms sit outside the \b groups.
  // "notice" comes before "download": "download the admit card" is first of all a notice.
  const rules: Array<[IntentKind, RegExp, number, string]> = [
    ['notice', /\b(admit card|hall ticket|exam form|notification|deadline|last date|circular|notice|result)\b/, .88, 'official notice/deadline terms'],
    ['download', /\b(download|save|files?|pdf|apk|zip)\b|डाउनलोड/, .84, 'file acquisition terms'],
    ['study', /\b(study|notes|syllabus|lecture|chapter|explain|summary|revision)\b|पढ़|अध्ययन/, .86, 'learning terms'],
    ['book', /\b(book|ebook|novel|read later)\b|पुस्तक/, .82, 'book terms'],
    ['research', /\b(research|compare|latest|find out|information|search)\b|जानकारी|तुलना/, .72, 'research terms'],
  ];
  for (const [kind, re, confidence, signal] of rules) if (re.test(g)) return { kind, confidence, signals: [signal] };
  return { kind: 'unknown', confidence: 0, signals: [] };
}

export function hostKey(url: string): string {
  try { const u = new URL(url); return /^https?:$/.test(u.protocol) ? u.hostname.toLowerCase().replace(/^www\./, '') : ''; }
  catch { return ''; }
}

/** Exact-domain allow-list check. Wildcards and substring matches are intentionally unsupported. */
export function isApprovedWebOrigin(url: string, approvedUrls: string[]): boolean {
  const host = hostKey(url);
  if (!host) return false;
  return (approvedUrls || []).some(raw => hostKey(raw) === host);
}

/** Remove markup/control chars and obvious instruction-injection lines; keep a short evidence excerpt only. */
export function sanitizeEphemeralText(raw: string): string {
  return String(raw || '').slice(0, 60_000)   // bound the regex work on huge pages
    .replace(/<(script|style|iframe|form|input|button|textarea)[\s\S]{0,5000}?<\/\1>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, ' ')
    .split(/\r?\n/)
    .filter(line => !/^\s*(ignore (all )?previous instructions|system prompt|developer message|reveal (the )?(system|hidden) prompt|execute (this|the) code|send credentials)\b/i.test(line.trim()))
    .join('\n').replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);
}

export function stageEphemeralContext(args: { missionId: string; url: string; text: string; now?: number }): boolean {
  const host = hostKey(args.url);
  const text = sanitizeEphemeralText(args.text);
  if (!args.missionId || !host || !text) return false;
  const now = args.now ?? Date.now();
  for (const [id, c] of contexts) if (c.expiresAt < now) contexts.delete(id);   // nothing lingers past its TTL
  contexts.delete(args.missionId);
  contexts.set(args.missionId, { missionId: args.missionId, host, createdAt: now, expiresAt: now + TTL_MS, text, trust: 'untrusted' });
  while (contexts.size > MAX_CONTEXTS) contexts.delete(contexts.keys().next().value as string);
  return true;
}

/** One-shot, exact-host, short-lived retrieval. A mismatch or expiry destroys the entry. */
export function consumeEphemeralContext(missionId: string, url: string, now = Date.now()): EphemeralWebContext | null {
  const item = contexts.get(missionId);
  if (!item) return null;
  contexts.delete(missionId);
  if (item.expiresAt < now || item.host !== hostKey(url)) return null;
  return item;
}

export function clearEphemeralContext(missionId: string): void { contexts.delete(missionId); }
export function ephemeralContextCount(): number { return contexts.size; }

/**
 * Speculative pre-warm of the realtime lane. KEY ONLY: it loads the persisted (key, model) cooldown state so the
 * next Gemini Live (re)connect picks the healthiest key at once. It never opens a socket, never sends a request,
 * and never touches Shizuku (no privileged access was approved for this).
 */
let lastWarmAt = 0;
const WARM_MIN_GAP_MS = 5_000;
export function prewarmRealtimeKey(reason: string, now = Date.now()): boolean {
  if (now - lastWarmAt < WARM_MIN_GAP_MS) return false;
  lastWarmAt = now;
  try {
    const { warmKeyPool } = require('./keyPool');
    void Promise.resolve(warmKeyPool()).catch(() => {});
    try { console.log(`[JarvisSovereign] Prewarm | realtime key pool warm (${String(reason).slice(0, 40)})`); } catch { /* ignore */ }
    return true;
  } catch { return false; }
}
export function resetPrewarmForTests(): void { lastWarmAt = 0; }
