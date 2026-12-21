/**
 * Multi-key scheduler for long jobs (1000-page summaries).
 *
 * keyPool.ts answers "which key for THIS request" (sticky, one at a time).
 * A big summary needs the opposite: many requests in flight at once, spread
 * over every key, without any key ever going over its own limits. This class
 * tracks, per key:
 *
 *   - requests in flight               (perKey, default 1)
 *   - requests in the last 60 seconds  (rpm)
 *   - tokens in the last 60 seconds    (tpm)
 *   - requests today                   (rpd, day rolls over at ~midnight Pacific)
 *   - a cooldown after a 429           (read from Google's own "retry in …")
 *
 * `acquire()` waits until some key can take the request and hands back the
 * least-loaded one, so ten keys behave like one key with ten times the limits.
 * If every key is benched for longer than `maxWaitMs` it throws
 * AllKeysBusyError, so the caller can save progress and resume later instead
 * of hammering Google.
 *
 * No React Native imports on purpose: it is plain TypeScript and unit-tested.
 */

import { COOLDOWN_429_MS, COOLDOWN_503_MS } from '../keyMatrix';

export interface KeyLimits {
  /** requests per minute per key */
  rpm: number;
  /** tokens per minute per key */
  tpm: number;
  /** requests per day per key */
  rpd: number;
}

/**
 * Deliberately below Google's free-tier numbers (they change by model and by
 * account), so the pool paces itself and rarely needs a 429 to learn.
 */
export const DEFAULT_LIMITS: KeyLimits = { rpm: 8, tpm: 180_000, rpd: 180 };

/** Optional bridge to the app-wide keyPool, so chat and summaries share cooldowns. */
export interface Health {
  /** `model` = the model this request is for, so a rest on (key, model A) does not block (key, model B) */
  coolingMs(key: string, model?: string): Promise<number> | number;
  limited(key: string, status: number, raw: string, model?: string): Promise<void> | void;
}

export class AllKeysBusyError extends Error {
  retryAfterMs: number;
  constructor(retryAfterMs: number) {
    super(
      `All API keys are at their limit right now. The next one is ready in about ${Math.max(
        1,
        Math.ceil(retryAfterMs / 60_000),
      )} min.`,
    );
    Object.setPrototypeOf(this, AllKeysBusyError.prototype);
    this.name = 'AllKeysBusyError';
    this.retryAfterMs = retryAfterMs;
  }
}

export class NoUsableKeysError extends Error {
  constructor(msg = 'None of the API keys is valid. Check the keys in Settings.') {
    super(msg);
    Object.setPrototypeOf(this, NoUsableKeysError.prototype);
    this.name = 'NoUsableKeysError';
  }
}

export class AbortedError extends Error {
  constructor() {
    super('Stopped');
    Object.setPrototypeOf(this, AbortedError.prototype);
    this.name = 'AbortedError';
  }
}

/* ------------------------------ error kinds ------------------------------ */

export type ErrorKind = 'rate' | 'daily' | 'bad' | 'retry' | 'fatal' | 'abort';

export function classifyError(status: number, raw: string): ErrorKind {
  if (status === -1) return 'abort';
  if (
    status === 401 ||
    status === 403 ||
    /API key not valid|API_KEY_INVALID|PERMISSION_DENIED|API key expired/i.test(raw)
  ) {
    return 'bad';
  }
  if (status === 429 || /RESOURCE_EXHAUSTED|quota|rate.?limit/i.test(raw)) {
    return /PerDay|per day|daily/i.test(raw) ? 'daily' : 'rate';
  }
  if (status === 0 || status === 408 || status >= 500) return 'retry';
  return 'fatal';
}

/** Google writes the wait as "retry in 1h2m3.4s" or as retryDelay "34s". */
export function parseRetryMs(raw: string): number | null {
  const h = raw.match(/retry in (\d+)h/i);
  const m = raw.match(/retry in (?:\d+h)?(\d+)m/i);
  const s = raw.match(/retry in (?:\d+h)?(?:\d+m)?([\d.]+)s/i);
  if (h || m || s) {
    return (
      (h ? parseInt(h[1], 10) * 3_600_000 : 0) +
      (m ? parseInt(m[1], 10) * 60_000 : 0) +
      (s ? Math.ceil(parseFloat(s[1]) * 1000) : 0)
    );
  }
  const d = raw.match(/"retryDelay"\s*:\s*"([\d.]+)s"/i);
  if (d) return Math.ceil(parseFloat(d[1]) * 1000);
  return null;
}

export function cooldownFor(kind: ErrorKind, raw: string): number {
  const hint = parseRetryMs(raw);
  if (kind === 'bad') return 24 * 3_600_000;
  if (kind === 'daily') return Math.max(hint ?? 0, 60 * 60_000);
  if (kind === 'rate') return Math.max(hint ?? COOLDOWN_429_MS, 5_000);
  return 0;
}

/* -------------------------------- scheduler ------------------------------ */

interface Rec {
  key: string;
  inflight: number;
  /** request timestamps in the last 60 s */
  calls: number[];
  /** token usage in the last 60 s */
  tokens: { t: number; n: number }[];
  dayId: number;
  dayCount: number;
  cooldownUntil: number;
  dead: boolean;
  served: number;
}

export interface Lease {
  key: string;
  est: number;
  /** the model this lease was for (2D cooldowns) */
  model?: string;
  /** @internal */
  entry: { t: number; n: number };
}

export interface ReleaseInfo {
  /** real token use, when known */
  tokens?: number;
  /** 'ok' unless the call failed */
  error?: { status: number; raw: string };
}

export interface SchedulerOptions {
  limits?: Partial<KeyLimits>;
  /** parallel requests per key */
  perKey?: number;
  health?: Health;
  /** BACKGROUND lane gate: says when bulk work must wait (low battery / RAM / voice needs the key) and which keys to leave alone */
  admit?: (keys: string[]) => Promise<{ ok: boolean; waitMs: number; reason?: string; avoid: string[] }>;
  /** longest the pool may sit idle before acquire() gives up */
  maxWaitMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  signal?: { aborted: boolean };
}

const PT_OFFSET = 8 * 3_600_000; // Google's daily quota resets at midnight Pacific
const dayIdOf = (t: number) => Math.floor((t - PT_OFFSET) / 86_400_000);
const msToDayReset = (t: number) => (dayIdOf(t) + 1) * 86_400_000 + PT_OFFSET - t;

export class KeyScheduler {
  private recs: Rec[];
  private limits: KeyLimits;
  private perKey: number;
  private health?: Health;
  private admit?: SchedulerOptions['admit'];
  private maxWaitMs: number;
  private now: () => number;
  private sleep: (ms: number) => Promise<void>;
  private signal?: { aborted: boolean };

  constructor(keys: string[], o: SchedulerOptions = {}) {
    const unique = [...new Set(keys.filter(Boolean))];
    this.now = o.now ?? Date.now;
    this.sleep = o.sleep ?? (ms => new Promise(r => setTimeout(r, ms)));
    this.limits = { ...DEFAULT_LIMITS, ...(o.limits ?? {}) };
    this.perKey = Math.max(1, o.perKey ?? 1);
    this.health = o.health;
    this.admit = o.admit;
    this.maxWaitMs = o.maxWaitMs ?? 5 * 60_000;
    this.signal = o.signal;
    const t = this.now();
    this.recs = unique.map(key => ({
      key,
      inflight: 0,
      calls: [],
      tokens: [],
      dayId: dayIdOf(t),
      dayCount: 0,
      cooldownUntil: 0,
      dead: false,
      served: 0,
    }));
  }

  get size(): number {
    return this.recs.length;
  }

  /** How many requests the pool can usefully run at once. */
  get concurrency(): number {
    return Math.max(1, this.recs.filter(r => !r.dead).length * this.perKey);
  }

  private prune(r: Rec, t: number): void {
    while (r.calls.length && r.calls[0] <= t - 60_000) r.calls.shift();
    while (r.tokens.length && r.tokens[0].t <= t - 60_000) r.tokens.shift();
    const d = dayIdOf(t);
    if (d !== r.dayId) {
      r.dayId = d;
      r.dayCount = 0;
    }
  }

  /** `model` makes the shared health bridge answer for that (key, model) pair; without it the bridge's own default model is used. */
  async acquire(estTokens: number, model?: string): Promise<Lease> {
    const est = Math.max(1, Math.round(estTokens));
    for (;;) {
      if (this.signal?.aborted) throw new AbortedError();
      const t = this.now();
      let best: Rec | null = null;
      let bestScore = Infinity;
      let wait = Infinity;
      let anyAlive = false;
      let avoid = new Set<string>();
      if (this.admit) {
        const a = await this.admit(this.recs.filter(x => !x.dead).map(x => x.key));
        if (!a.ok) {
          if (!this.recs.some(x => !x.dead)) throw new NoUsableKeysError();
          if (a.waitMs > this.maxWaitMs) throw new AllKeysBusyError(a.waitMs);
          await this.sleep(Math.min(Math.max(a.waitMs, 50), 2000) + Math.floor(Math.random() * 120));
          continue;   // paused, not failed: the job keeps its place and goes on when the phone / keys are free
        }
        avoid = new Set(a.avoid);
      }

      for (const r of this.recs) {
        if (r.dead) continue;
        anyAlive = true;
        if (avoid.has(r.key)) { wait = Math.min(wait, 2000); continue; }
        this.prune(r, t);

        const shared = this.health ? await this.health.coolingMs(r.key, model) : 0;
        const cool = Math.max(r.cooldownUntil - t, shared, 0);
        if (cool > 0) {
          wait = Math.min(wait, cool);
          continue;
        }
        if (r.dayCount >= this.limits.rpd) {
          wait = Math.min(wait, msToDayReset(t));
          continue;
        }
        if (r.inflight >= this.perKey) {
          wait = Math.min(wait, 250);
          continue;
        }
        if (r.calls.length >= this.limits.rpm) {
          wait = Math.min(wait, r.calls[0] + 60_000 - t);
          continue;
        }
        const used = r.tokens.reduce((a, e) => a + e.n, 0);
        // A single request larger than the whole minute budget must still be
        // able to run (alone), otherwise it would wait forever.
        if (used > 0 && used + est > this.limits.tpm) {
          let freed = 0;
          let at = t + 60_000;
          for (const e of r.tokens) {
            freed += e.n;
            if (used - freed + est <= this.limits.tpm) {
              at = e.t + 60_000;
              break;
            }
          }
          wait = Math.min(wait, at - t);
          continue;
        }

        // least loaded first; ties go to the key that has served the fewest
        const score = r.inflight * 1000 + r.calls.length * 10 + r.dayCount / 50 + r.served / 1000;
        if (score < bestScore) {
          best = r;
          bestScore = score;
        }
      }

      if (best) {
        const entry = { t, n: est };
        best.inflight++;
        best.calls.push(t);
        best.tokens.push(entry);
        best.dayCount++;
        best.served++;
        return { key: best.key, est, entry, model };
      }
      if (!anyAlive) throw new NoUsableKeysError();
      if (wait > this.maxWaitMs) throw new AllKeysBusyError(wait);

      const jitter = Math.floor(Math.random() * 120);
      await this.sleep(Math.min(Math.max(wait, 50), 2000) + jitter);
    }
  }

  /** Always call exactly once per lease. Failures teach the pool what to avoid. */
  async release(lease: Lease, info: ReleaseInfo = {}): Promise<ErrorKind | 'ok'> {
    const r = this.recs.find(x => x.key === lease.key);
    if (!r) return 'ok';
    r.inflight = Math.max(0, r.inflight - 1);
    if (!info.error) {
      if (info.tokens && info.tokens > 0) lease.entry.n = info.tokens;
      return 'ok';
    }
    const { status, raw } = info.error;
    const kind = classifyError(status, raw);
    // 503 / "overloaded": the same short rest the shared (key, model) matrix uses, so a busy model is not hammered
    const busy = kind === 'retry' && (status === 503 || /\bUNAVAILABLE\b|overloaded|high demand/i.test(raw));
    const rests = kind === 'rate' || kind === 'daily' || busy;
    if (kind === 'bad') r.dead = true;
    let shared = false;
    if ((kind === 'bad' || rests) && this.health) {
      try {
        // the shared (key, model) matrix rests ONLY that pair (429 45 s / 503 20 s) and flags a bad key for every model
        await this.health.limited(r.key, status, raw, lease.model);
        shared = true;
      } catch {
        // sharing health with the chat pool is a courtesy: when it fails the key-level rest below still protects the key
      }
    }
    if (rests && (!shared || kind === 'daily')) {
      // no shared matrix (or it failed): rest the whole key, as before. A DAILY quota keeps the long key-level rest even with the
      // matrix, because the matrix only knows the short hint and would let the job hammer a spent key every 45 s
      if (kind === 'rate' || kind === 'daily') r.cooldownUntil = Math.max(r.cooldownUntil, this.now() + cooldownFor(kind, raw));
      else r.cooldownUntil = Math.max(r.cooldownUntil, this.now() + COOLDOWN_503_MS);
    }
    return kind;
  }

  /** For progress UIs. */
  snapshot(): { ready: number; cooling: number; dead: number; total: number } {
    const t = this.now();
    let ready = 0;
    let cooling = 0;
    let dead = 0;
    for (const r of this.recs) {
      if (r.dead) dead++;
      else if (r.cooldownUntil > t) cooling++;
      else ready++;
    }
    return { ready, cooling, dead, total: this.recs.length };
  }

  /** Per-key request counts, for the final report ("each key did N calls"). */
  served(): number[] {
    return this.recs.map(r => r.served);
  }
}
