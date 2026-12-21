/**
 * Sovereign · Module 3 · adaptive routing telemetry.
 * Pure TypeScript (no React Native imports), unit-tested. learning.ts persists it; keyPool.ts feeds and reads it.
 *
 * Per (model, taskType) it keeps a rolling latency (EMA, ms), a rolling success rate over the last WINDOW calls and the
 * sample count. `rank()` reorders the USER'S model ladder: the ladder stays the authority on which models may be used
 * (nothing is ever added), telemetry only decides the order inside it.
 *
 *  - fewer than MIN_SAMPLES calls  -> "unknown": keeps its ladder slot (so a new model still gets tried)
 *  - success rate < MIN_SUCCESS    -> sinks to the end, whatever its speed
 *  - otherwise (measured, healthy) -> these models trade places among their own slots, fastest rolling latency first
 */

export const EMA_ALPHA = 0.3;
export const WINDOW = 20;
export const MIN_SAMPLES = 3;
export const MIN_SUCCESS = 0.5;
const MAX_PAIRS = 60;

export interface RouteEntry {
  /** rolling latency of successful calls, ms */
  ms: number;
  /** outcomes of the last WINDOW calls, 1 = ok, 0 = failed */
  recent: number[];
  /** total calls seen (also the ones that rolled out of the window) */
  n: number;
  at: number;
}

export interface RouteView { model: string; taskType: string; latencyMs: number | null; successRate: number | null; samples: number }

const idOf = (model: string, taskType: string) => `${taskType}|${model}`;

export class RouteStats {
  private map: Record<string, RouteEntry> = {};
  private now: () => number;
  private onChange: () => void;

  /** learning.ts hooks persistence here, so every feeder (keyPool, Live, docsum) is saved without importing learning.ts. */
  setOnChange(fn: () => void): void { this.onChange = fn; }

  constructor(o: { now?: () => number; onChange?: () => void } = {}) {
    this.now = o.now ?? Date.now;
    this.onChange = o.onChange ?? (() => {});
  }

  /** One finished call. `ms` is how long it took (ignored for latency when the call failed or ms is unusable). */
  record(model: string, taskType: string, ok: boolean, ms: number): void {
    if (!model || !taskType) return;
    const id = idOf(model, taskType);
    const e = (this.map[id] ??= { ms: 0, recent: [], n: 0, at: 0 });
    if (ok && ms > 0 && isFinite(ms)) e.ms = e.ms > 0 ? e.ms * (1 - EMA_ALPHA) + ms * EMA_ALPHA : ms;
    e.recent.push(ok ? 1 : 0);
    if (e.recent.length > WINDOW) e.recent.splice(0, e.recent.length - WINDOW);
    e.n++;
    e.at = this.now();
    this.prune();
    this.onChange();
  }

  view(model: string, taskType: string): RouteView {
    const e = this.map[idOf(model, taskType)];
    if (!e) return { model, taskType, latencyMs: null, successRate: null, samples: 0 };
    const rate = e.recent.length ? e.recent.reduce((a, b) => a + b, 0) / e.recent.length : null;
    return { model, taskType, latencyMs: e.ms > 0 ? Math.round(e.ms) : null, successRate: rate, samples: e.n };
  }

  /** The ladder reordered by measured speed and reliability for this task type (see the header for the rules). */
  rank(ladder: string[], taskType: string): string[] {
    const items = ladder.map((model, i) => ({ model, i, v: this.view(model, taskType) }));
    const known = items.filter(x => x.v.samples >= MIN_SAMPLES && x.v.successRate != null);
    if (known.length < 2 && !known.some(x => (x.v.successRate ?? 1) < MIN_SUCCESS)) return [...ladder];
    const tier = (x: typeof items[number]) => (x.v.samples < MIN_SAMPLES ? 1 : (x.v.successRate ?? 1) < MIN_SUCCESS ? 2 : 0);
    const healthy = items.filter(x => tier(x) === 0).sort((a, b) => (a.v.latencyMs ?? Infinity) - (b.v.latencyMs ?? Infinity) || a.i - b.i);
    const failing = items.filter(x => tier(x) === 2);
    // measured-healthy models trade places among the slots they already hold; unknown models keep their slot (so they still
    // get tried); models that keep failing drop to the end
    const out: string[] = [];
    let h = 0;
    for (const x of items) {
      if (tier(x) === 0) out.push(healthy[h++].model);
      else if (tier(x) === 1) out.push(x.model);
    }
    return [...out, ...failing.map(x => x.model)];
  }

  /** For logs / a future settings readout. */
  views(): RouteView[] {
    return Object.keys(this.map).map(id => {
      const [taskType, ...rest] = id.split('|');
      return this.view(rest.join('|'), taskType);
    });
  }

  serialize(): string { return JSON.stringify(this.map); }

  restore(json: string): void {
    try {
      const parsed = JSON.parse(json);
      if (!parsed || typeof parsed !== 'object') return;
      const next: Record<string, RouteEntry> = {};
      for (const [id, e] of Object.entries<any>(parsed)) {
        if (!e || !Array.isArray(e.recent)) continue;
        next[id] = {
          ms: Number(e.ms) > 0 ? Number(e.ms) : 0,
          recent: e.recent.map((x: unknown) => (x ? 1 : 0)).slice(-WINDOW),
          n: Math.max(0, Number(e.n) || e.recent.length),
          at: Number(e.at) || 0,
        };
      }
      // a restore never wipes samples that arrived before it finished loading
      this.map = { ...next, ...this.map };
    } catch { /* corrupt telemetry is simply forgotten */ }
  }

  reset(): void { this.map = {}; this.onChange(); }

  private prune(): void {
    const ids = Object.keys(this.map);
    if (ids.length <= MAX_PAIRS) return;
    ids.sort((a, b) => this.map[a].at - this.map[b].at);
    for (const id of ids.slice(0, ids.length - MAX_PAIRS)) delete this.map[id];
  }
}

/** The one shared instance (keyPool feeds it, learning.ts saves it). */
export const routeStats = new RouteStats();
