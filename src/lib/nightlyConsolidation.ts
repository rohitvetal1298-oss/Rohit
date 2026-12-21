/** Sovereign · Module 7 Point 4 — bounded, idle + charging nightly tidy-up. */
import { dedupeEpisodes, loadEpisodes } from './episodes';
import { pruneAvoid } from './avoidList';

export const NIGHTLY_CONSOLIDATION_KEY = 'amitai:nightly-consolidation:v1';
const DAY_MS = 86_400_000;

export interface NightlyDeps {
  kv: { get(k: string): Promise<string | null>; set(k: string, value: string): Promise<void> };
  now(): number;
  episodes(): Promise<{ before: number; after: number }>;
  missionLogs(): Promise<number>;
  /** old finished mission checkpoints removed (optional) */
  checkpoints?(): Promise<number>;
  pruneAvoid(): Promise<number>;
  refreshWatchers(): Promise<{ refreshed: number; errors: number }>;
  prestageBrief(now: number): Promise<{ date: string; items: number }>;
  log(line: string): void;
}

export interface NightlySummary {
  ran: boolean; reason: string; episodesRemoved: number; missionLogsRemoved: number; avoidRemoved: number;
  watchersRefreshed: number; watcherErrors: number; briefItems: number; checkpointsRemoved: number;
}

/** Purely injected orchestration. Once per local calendar day; individual tidy steps are best-effort. */
export async function runNightlyConsolidation(d: NightlyDeps): Promise<NightlySummary> {
  const out: NightlySummary = { ran: false, reason: 'not started', episodesRemoved: 0, missionLogsRemoved: 0, avoidRemoved: 0, watchersRefreshed: 0, watcherErrors: 0, briefItems: 0, checkpointsRemoved: 0 };
  const now = d.now();
  const date = new Date(now).getFullYear() + '-' + String(new Date(now).getMonth() + 1).padStart(2, '0') + '-' + String(new Date(now).getDate()).padStart(2, '0');
  try {
    const priorRaw = await d.kv.get(NIGHTLY_CONSOLIDATION_KEY);
    let prior: any = null;
    try { prior = priorRaw ? JSON.parse(priorRaw) : null; } catch { prior = null; }
    if (prior?.date === date && Number(prior?.completedAt) > 0 && now - Number(prior.completedAt) < DAY_MS) {
      out.reason = 'already consolidated today';
      return out;
    }

    try { const e = await d.episodes(); out.episodesRemoved = Math.max(0, e.before - e.after); } catch { /* optional */ }
    try { out.missionLogsRemoved = await d.missionLogs(); } catch { /* optional */ }
    try { out.avoidRemoved = await d.pruneAvoid(); } catch { /* optional */ }
    try { out.checkpointsRemoved = (await d.checkpoints?.()) ?? 0; } catch { /* optional */ }
    try { const w = await d.refreshWatchers(); out.watchersRefreshed = w.refreshed; out.watcherErrors = w.errors; } catch { /* optional */ }
    try { out.briefItems = (await d.prestageBrief(now)).items; } catch { /* optional */ }

    await d.kv.set(NIGHTLY_CONSOLIDATION_KEY, JSON.stringify({ date, completedAt: now, version: 1 }));
    out.ran = true;
    out.reason = 'completed';
    d.log(`[JarvisSovereign] Nightly | date=${date} episodesRemoved=${out.episodesRemoved} missionLogsRemoved=${out.missionLogsRemoved} avoidRemoved=${out.avoidRemoved} watcherBaselines=${out.watchersRefreshed} watcherErrors=${out.watcherErrors} briefItems=${out.briefItems} checkpointsRemoved=${out.checkpointsRemoved}`);
    return out;
  } catch {
    out.reason = 'storage unavailable';
    return out;
  }
}

export function realNightlyDeps(kv: NightlyDeps['kv'], log: (line: string) => void): NightlyDeps {
  return {
    kv, now: () => Date.now(), log,
    async episodes() {
      const before = await loadEpisodes(kv);
      const result = dedupeEpisodes(before);
      if (result.removed) await kv.set('amitai:episodes:v1', JSON.stringify(result.list));
      return { before: before.length, after: result.list.length };
    },
    async missionLogs() { return require('./missionLog').consolidateMissions(); },
    pruneAvoid: () => pruneAvoid(kv),
    async checkpoints() { return require('./missionRuntime').pruneMissionCheckpoints(); },
    async refreshWatchers() { return require('./webWatchers').refreshWatcherBaselines({ log }); },
    async prestageBrief(now) { return require('./morningBrief').prestageMorningBrief(now); },
  };
}
