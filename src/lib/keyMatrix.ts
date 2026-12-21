/**
 * The (key, model) cooldown matrix: the ONE place that decides which API key may serve which model right now.
 * Pure TypeScript (no React Native imports) so it is unit-tested; keyPool.ts adds persistence, KeyScheduler (docsum) and the
 * web agent reach it through keyPool.
 *
 *  - HTTP 429 -> only that (key, model) rests (45 s, or Google's own "retry in ..." hint); the same model goes on at once with the next key.
 *  - HTTP 503 / overloaded -> that (key, model) rests 20 s; when two different keys were busy on one model the caller should move to the next model.
 *  - HTTP 401 / "API key not valid / expired / leaked" -> the key is flagged invalid for every model (no throw, running missions simply skip it).
 *  - Any other HTTP 403 (permission / region / model not allowed) -> only that (key, model) rests 10 min and the caller moves on; the key itself is NOT blamed.
 *  - Round-robin: every pick starts one key after the last key that served that model.
 */

export const COOLDOWN_429_MS = 45_000;
export const COOLDOWN_503_MS = 20_000;
export const INVALID_KEY_MS = 60 * 60_000;
export const COOLDOWN_DENIED_MS = 10 * 60_000;
/** Two busy keys on one model inside this window = "the model is overloaded", not "this key is unlucky". */
export const BUSY_WINDOW_MS = 60_000;
export const BUSY_KEYS_TO_SWITCH = 2;

export type Outcome = 'invalid' | 'denied' | 'rate' | 'busy' | 'other';

export interface ReportResult {
  outcome: Outcome;
  /** how long that (key, model) pair (or the key, when invalid) now rests */
  coolingMs: number;
  /** true when the caller should try the next model of the ladder instead of more keys on this one */
  switchModel: boolean;
}

export interface MatrixOptions {
  now?: () => number;
  onChange?: () => void;
  log?: (line: string) => void;
}

export const fingerprint = (key: string) => `${key.slice(0, 4)}…${key.slice(-4)}`;

export function classifyStatus(status: number, raw: string): Outcome {
  if (status === -1) return 'other'; // user pressed stop
  if (status === 401 || /API key not valid|API_KEY_INVALID|API key expired|reported as leaked/i.test(raw)) return 'invalid';
  if (status === 403) return 'denied';   // permission / region / model access: the key may be fine on other models
  if (status === 429 || /RESOURCE_EXHAUSTED|quota|rate.?limit/i.test(raw)) return 'rate';
  if (status === 503 || /\bUNAVAILABLE\b|overloaded|high demand/i.test(raw)) return 'busy';
  return 'other';
}

/** Google writes the wait as "retry in 1h2m3.4s". null when the text has no hint. */
export function retryHintMs(raw: string): number | null {
  const h = raw.match(/retry in (\d+)h/i);
  const m = raw.match(/retry in (?:\d+h)?(\d+)m/i);
  const s = raw.match(/retry in (?:\d+h)?(?:\d+m)?([\d.]+)s/i);
  if (!h && !m && !s) return null;
  return (h ? parseInt(h[1], 10) * 3_600_000 : 0) + (m ? parseInt(m[1], 10) * 60_000 : 0) + (s ? Math.ceil(parseFloat(s[1]) * 1000) : 0);
}

const INVALID_SLOT = '__invalid__';

export class KeyMatrix {
  /** model -> fingerprint -> epoch ms until which that pair is skipped */
  private pair: Record<string, Record<string, number>> = {};
  /** fingerprint -> epoch ms until which the key is treated as invalid (every model) */
  private invalid: Record<string, number> = {};
  /** model -> fingerprint -> last time that pair answered 503 */
  private busyHits: Record<string, Record<string, number>> = {};
  /** last key that served a request, per model (round-robin) */
  private sticky: Record<string, string> = {};
  private now: () => number;
  private onChange: () => void;
  private log: (line: string) => void;

  constructor(o: MatrixOptions = {}) {
    this.now = o.now ?? Date.now;
    this.onChange = o.onChange ?? (() => {});
    this.log = o.log ?? (() => {});
  }

  /** ms this (key, model) still has to rest; 0 = ready. An invalid key rests for every model. */
  coolingMs(model: string, key: string): number {
    const t = this.now(), f = fingerprint(key);
    return Math.max(0, (this.pair[model]?.[f] ?? 0) - t, (this.invalid[f] ?? 0) - t);
  }

  isInvalid(key: string): boolean {
    return (this.invalid[fingerprint(key)] ?? 0) > this.now();
  }

  /** Next usable key for `model` (round-robin), skipping `tried`, invalid keys and pairs that are resting. */
  pick(keys: string[], model: string, tried: Set<string> = new Set()): string | null {
    if (!keys.length) return null;
    const last = keys.indexOf(this.sticky[model]);
    const start = last >= 0 ? (last + 1) % keys.length : 0;
    for (let i = 0; i < keys.length; i++) {
      const k = keys[(start + i) % keys.length];
      if (tried.has(k)) continue;
      if (this.coolingMs(model, k) > 0) continue;
      return k;
    }
    return null;
  }

  markGood(model: string, key: string): void {
    this.sticky[model] = key;
  }

  /** Learns from one failed call. `keyCount` = how many keys the caller has, so a one-key pool switches model at the first 503. */
  report(model: string, key: string, status: number, raw: string, keyCount = BUSY_KEYS_TO_SWITCH): ReportResult {
    const outcome = classifyStatus(status, raw);
    const t = this.now(), f = fingerprint(key);
    if (outcome === 'invalid') {
      this.invalid[f] = Math.max(this.invalid[f] ?? 0, t + INVALID_KEY_MS);
      this.log(`[JarvisSovereign] KeyMatrix | key ${f} flagged INVALID (HTTP ${status}) for all models; missions go on with the other keys`);
      this.onChange();
      return { outcome, coolingMs: INVALID_KEY_MS, switchModel: false };
    }
    if (outcome === 'denied') {
      this.rest(model, f, t + COOLDOWN_DENIED_MS);
      this.log(`[JarvisSovereign] KeyMatrix | 403 (${f}, ${model}) rests ${COOLDOWN_DENIED_MS / 60_000}min; key stays valid on other models -> next model`);
      this.onChange();
      return { outcome, coolingMs: COOLDOWN_DENIED_MS, switchModel: true };
    }
    if (outcome === 'rate') {
      const hint = retryHintMs(raw);
      const ms = hint != null ? Math.max(5_000, hint) : COOLDOWN_429_MS;
      this.rest(model, f, t + ms);
      this.log(`[JarvisSovereign] KeyMatrix | 429 (${f}, ${model}) rests ${Math.round(ms / 1000)}s; next healthy key, same model`);
      this.onChange();
      return { outcome, coolingMs: ms, switchModel: false };
    }
    if (outcome === 'busy') {
      this.rest(model, f, t + COOLDOWN_503_MS);
      const hits = (this.busyHits[model] ??= {});
      hits[f] = t;
      const recent = Object.values(hits).filter(ts => t - ts <= BUSY_WINDOW_MS).length;
      const switchModel = recent >= Math.max(1, Math.min(BUSY_KEYS_TO_SWITCH, keyCount));
      this.log(`[JarvisSovereign] KeyMatrix | 503 (${f}, ${model}) rests ${COOLDOWN_503_MS / 1000}s; busy keys on this model: ${recent}${switchModel ? ' -> switch to the next model' : ''}`);
      this.onChange();
      return { outcome, coolingMs: COOLDOWN_503_MS, switchModel };
    }
    return { outcome, coolingMs: 0, switchModel: false };
  }

  /** Rests ONE pair for `ms` without shortening a longer rest (the key stays usable on every other model). */
  restPair(model: string, key: string, ms: number): void {
    this.rest(model, fingerprint(key), this.now() + ms);
    this.onChange();
  }

  /** A successful test or call: the pair and the key are healthy again. */
  clear(model: string, key: string): void {
    const f = fingerprint(key);
    if (this.pair[model]) delete this.pair[model][f];
    delete this.invalid[f];
    if (this.busyHits[model]) delete this.busyHits[model][f];
    this.onChange();
  }

  /** First model after `current` in `ladder` that has at least one ready key; null when there is none. */
  nextModel(ladder: string[], current: string, keys: string[]): string | null {
    const i = ladder.indexOf(current);
    const order = i >= 0 ? [...ladder.slice(i + 1), ...ladder.slice(0, i)] : ladder.filter(m => m !== current);
    for (const m of order) if (keys.some(k => this.coolingMs(m, k) === 0)) return m;
    return null;
  }

  readyCount(keys: string[], model: string): number {
    return keys.filter(k => this.coolingMs(model, k) === 0).length;
  }

  /** 0 while any key is ready, else the soonest wait; null when there are no keys. */
  retryAfterMs(keys: string[], model: string): number | null {
    if (!keys.length) return null;
    let soonest = Number.POSITIVE_INFINITY;
    for (const k of keys) {
      const c = this.coolingMs(model, k);
      if (c === 0) return 0;
      soonest = Math.min(soonest, c);
    }
    return Number.isFinite(soonest) ? soonest : 0;
  }

  /** For the settings screen: per key the wait and which key the next request will use. */
  states(keys: string[], model: string): { key: string; coolingMs: number; active: boolean }[] {
    const rows = keys.map(key => ({ key, coolingMs: this.coolingMs(model, key), active: false }));
    const start = Math.max(0, keys.indexOf(this.sticky[model]));
    for (let i = 0; i < keys.length; i++) {
      const r = rows[(start + i) % keys.length];
      if (r.coolingMs === 0) { r.active = true; break; }
    }
    return rows;
  }

  /** For the native web agent: per model, the ms each key (by index) still has to rest. */
  snapshot(keys: string[], models: string[]): Record<string, number[]> {
    const out: Record<string, number[]> = {};
    for (const m of models) out[m] = keys.map(k => this.coolingMs(m, k));
    return out;
  }

  /** Same shape the old key pool stored ({model: {fingerprint: until}}) plus one reserved slot for invalid keys. Expired entries are dropped. */
  serialize(): string {
    const t = this.now();
    const out: Record<string, Record<string, number>> = {};
    for (const [m, cd] of Object.entries(this.pair)) {
      const live = Object.fromEntries(Object.entries(cd).filter(([, until]) => until > t));
      if (Object.keys(live).length) out[m] = live;
    }
    const inv = Object.fromEntries(Object.entries(this.invalid).filter(([, until]) => until > t));
    if (Object.keys(inv).length) out[INVALID_SLOT] = inv;
    return JSON.stringify(out);
  }

  restore(json: string): void {
    const parsed = JSON.parse(json) ?? {};
    const { [INVALID_SLOT]: inv, ...pairs } = parsed as Record<string, Record<string, number>>;
    this.pair = pairs;
    this.invalid = inv ?? {};
  }

  reset(): void {
    this.pair = {}; this.invalid = {}; this.busyHits = {}; this.sticky = {};
  }

  private rest(model: string, f: string, until: number): void {
    const cd = (this.pair[model] ??= {});
    if ((cd[f] ?? 0) < until) cd[f] = until;
  }
}
