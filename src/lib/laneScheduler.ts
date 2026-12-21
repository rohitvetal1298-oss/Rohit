/**
 * Sovereign · Module 3 · Stage A part 2 — three priority lanes on top of the shared (key, model) matrix.
 * Pure TypeScript (no React Native imports), unit-tested; keyPool.ts owns the one instance.
 *
 *  LANE_REALTIME    Gemini Live voice / direct command: always gets the fastest healthy key.
 *  LANE_INTERACTIVE a web-agent or Shizuku step the user is waiting for: normal round-robin.
 *  LANE_BACKGROUND  watchers, bulk PDFs, nightly work: keeps its hands off the key REALTIME would use and
 *                   pauses itself when battery < 20 % (not charging), the phone is low on RAM, or healthy
 *                   key capacity is tight - so REALTIME never starves.
 */
import type { KeyMatrix } from './keyMatrix';
import { fingerprint } from './keyMatrix';

export const LANE_REALTIME = 'realtime';
export const LANE_INTERACTIVE = 'interactive';
export const LANE_BACKGROUND = 'background';
export type Lane = typeof LANE_REALTIME | typeof LANE_INTERACTIVE | typeof LANE_BACKGROUND;

export const BATTERY_PAUSE_PCT = 20;
export const LOW_RAM_MB = 350;
/** After REALTIME / INTERACTIVE used a key, a one-key pool stays free of background work for this long. */
export const QUIET_MS = 15_000;
export const BACKGROUND_PAUSE_POLL_MS = 30_000;

export interface DeviceState {
  batteryPct: number | null; charging: boolean; availMb: number | null; lowMemory: boolean;
  /** Module 6: package of a high-load foreground app (game, video call, camera, navigation); null / undefined = none or unknown. */
  heavyForeground?: string | null;
}
export const UNKNOWN_DEVICE: DeviceState = { batteryPct: null, charging: false, availMb: null, lowMemory: false, heavyForeground: null };

/** Why background work must wait right now; null = may run. Unknown readings never pause anything. */
export function backgroundPauseReason(d: DeviceState | null | undefined): string | null {
  if (!d) return null;
  if (d.batteryPct != null && d.batteryPct < BATTERY_PAUSE_PCT && !d.charging) return `battery ${d.batteryPct}% (not charging)`;
  if (d.lowMemory || (d.availMb != null && d.availMb < LOW_RAM_MB)) return `low RAM${d.availMb != null ? ` (${d.availMb} MB free)` : ''}`;
  if (d.heavyForeground) return `busy app in front (${d.heavyForeground})`;
  return null;
}

export type LanePick =
  | { key: string; reason?: undefined; waitMs: 0 }
  | { key: null; reason: string; waitMs: number };

export interface Admission { ok: boolean; reason?: string; waitMs: number; /** keys background work must leave alone */ avoid: string[] }

export interface LaneOptions {
  matrix: KeyMatrix;
  now?: () => number;
  device?: () => DeviceState | null;
  log?: (line: string) => void;
  quietMs?: number;
}

const EMA = 0.3;

export class LaneGate {
  private inflight: Record<Lane, number> = { realtime: 0, interactive: 0, background: 0 };
  private lastUse: Record<Lane, number> = { realtime: 0, interactive: 0, background: 0 };
  /** "fingerprint|model" -> rolling latency (ms) of that key on that model, fed by recordLatency */
  private latency: Record<string, number> = {};
  private paused = false;
  private now: () => number;
  private quietMs: number;
  constructor(private o: LaneOptions) { this.now = o.now ?? Date.now; this.quietMs = o.quietMs ?? QUIET_MS; }

  private log(line: string) { (this.o.log ?? (() => {}))(`[JarvisSovereign] Lanes | ${line}`); }

  /** Marks a lane busy until the returned function is called (socket open, stream running ...). Call it exactly once. */
  begin(lane: Lane): () => void {
    this.inflight[lane]++;
    this.lastUse[lane] = this.now();
    let done = false;
    return () => { if (done) return; done = true; this.inflight[lane] = Math.max(0, this.inflight[lane] - 1); this.lastUse[lane] = this.now(); };
  }
  active(lane: Lane) { return this.inflight[lane]; }

  recordLatency(key: string, model: string, ms: number) {
    if (!(ms > 0) || !isFinite(ms)) return;
    const id = `${fingerprint(key)}|${model}`;
    this.latency[id] = id in this.latency ? this.latency[id] * (1 - EMA) + ms * EMA : ms;
  }
  latencyOf(key: string, model: string): number | null { return this.latency[`${fingerprint(key)}|${model}`] ?? null; }

  /** Ready (not cooling, not invalid) key with the lowest known latency; keys without data rank after measured ones in round-robin order. */
  fastestKey(keys: string[], model: string, tried: Set<string> = new Set()): string | null {
    const ready = keys.filter(k => !tried.has(k) && this.o.matrix.coolingMs(model, k) === 0);
    if (!ready.length) return null;
    const measured = ready.filter(k => this.latencyOf(k, model) != null).sort((a, b) => this.latencyOf(a, model)! - this.latencyOf(b, model)!);
    if (measured.length) return measured[0];
    return this.o.matrix.pick(ready, model, tried);
  }

  /** Whether background work may start a request now, and which keys it must leave to the other lanes. */
  admitBackground(keys: string[], model: string): Admission {
    const pause = backgroundPauseReason(this.o.device?.());
    if (pause) {
      if (!this.paused) this.log(`BACKGROUND paused: ${pause}`);
      this.paused = true;
      return { ok: false, reason: pause, waitMs: BACKGROUND_PAUSE_POLL_MS, avoid: [] };
    }
    if (this.paused) { this.paused = false; this.log('BACKGROUND resumed'); }
    const t = this.now();
    const ready = keys.filter(k => this.o.matrix.coolingMs(model, k) === 0);
    const hot = this.inflight.realtime > 0 || this.inflight.interactive > 0 ||
      t - this.lastUse.realtime < this.quietMs || t - this.lastUse.interactive < this.quietMs;
    if (keys.length < 2) {
      // one key: it belongs to the user while they are talking / waiting
      if (hot) return { ok: false, reason: 'the only key is serving the user', waitMs: 2_000, avoid: [] };
      return { ok: ready.length > 0, reason: ready.length ? undefined : 'key cooling down', waitMs: 2_000, avoid: [] };
    }
    // several keys: leave the fastest healthy one to REALTIME; capacity is tight when nothing else is ready
    const reserved = this.fastestKey(keys, model);
    const usable = ready.filter(k => k !== reserved);
    if (!usable.length) return { ok: false, reason: 'healthy key capacity is reserved for voice', waitMs: 2_000, avoid: reserved ? [reserved] : [] };
    return { ok: true, waitMs: 0, avoid: reserved ? [reserved] : [] };
  }

  /** Picks a key for a lane. `key: null` says why and how long to wait. */
  pick(lane: Lane, keys: string[], model: string, tried: Set<string> = new Set()): LanePick {
    if (lane === LANE_REALTIME) {
      const k = this.fastestKey(keys, model, tried);
      if (k) return { key: k, waitMs: 0 };
      return { key: null, reason: 'no healthy key', waitMs: this.o.matrix.retryAfterMs(keys, model) ?? 0 };
    }
    if (lane === LANE_INTERACTIVE) {
      const k = this.o.matrix.pick(keys, model, tried);
      if (k) return { key: k, waitMs: 0 };
      return { key: null, reason: 'no healthy key', waitMs: this.o.matrix.retryAfterMs(keys, model) ?? 0 };
    }
    const a = this.admitBackground(keys, model);
    if (!a.ok) return { key: null, reason: a.reason ?? 'background waits', waitMs: a.waitMs };
    const k = this.o.matrix.pick(keys, model, new Set([...tried, ...a.avoid]));
    return k ? { key: k, waitMs: 0 } : { key: null, reason: 'no spare key', waitMs: 2_000 };
  }
}
