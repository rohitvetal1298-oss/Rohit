import { NIGHTLY_CONSOLIDATION_KEY, runNightlyConsolidation, NightlyDeps } from '../src/lib/nightlyConsolidation';
import { runTick } from '../src/lib/sovereignTick';

const makeDeps = (now: number, data = new Map<string, string>()) => {
  const calls: string[] = [];
  const deps: NightlyDeps = {
    kv: { get: async k => data.get(k) ?? null, set: async (k, v) => { data.set(k, v); } },
    now: () => now,
    episodes: async () => { calls.push('episodes'); return { before: 5, after: 3 }; },
    missionLogs: async () => { calls.push('missionLogs'); return 1; },
    pruneAvoid: async () => { calls.push('avoid'); return 2; },
    refreshWatchers: async () => { calls.push('watchers'); return { refreshed: 4, errors: 1 }; },
    prestageBrief: async () => { calls.push('brief'); return { date: '2026-12-21', items: 7 }; },
    log: () => {},
  };
  return { deps, calls, data };
};

describe('Module 7 point 4 — idle nightly consolidation', () => {
  it('runs each consolidation step and persists a same-day completion marker', async () => {
    const now = new Date(2026, 11, 20, 23, 0).getTime();
    const { deps, calls, data } = makeDeps(now);
    const r = await runNightlyConsolidation(deps);
    expect(r).toMatchObject({ ran: true, episodesRemoved: 2, missionLogsRemoved: 1, avoidRemoved: 2, watchersRefreshed: 4, watcherErrors: 1, briefItems: 7 });
    expect(calls).toEqual(['episodes', 'missionLogs', 'avoid', 'watchers', 'brief']);
    expect(JSON.parse(data.get(NIGHTLY_CONSOLIDATION_KEY)!)).toMatchObject({ date: '2026-12-20', completedAt: now });
  });

  it('does not repeat when already completed today', async () => {
    const now = new Date(2026, 11, 20, 23, 0).getTime();
    const data = new Map([[NIGHTLY_CONSOLIDATION_KEY, JSON.stringify({ date: '2026-12-20', completedAt: now - 1000 })]]);
    const { deps, calls } = makeDeps(now, data);
    const r = await runNightlyConsolidation(deps);
    expect(r).toMatchObject({ ran: false, reason: 'already consolidated today' });
    expect(calls).toEqual([]);
  });

  it('continues best-effort when one cleanup step fails', async () => {
    const { deps, calls } = makeDeps(Date.UTC(2026, 11, 20));
    deps.pruneAvoid = async () => { throw new Error('storage'); };
    const r = await runNightlyConsolidation(deps);
    expect(r.ran).toBe(true);
    expect(calls).toEqual(['episodes', 'missionLogs', 'watchers', 'brief']);
  });

  it('runs nightly work only on the charging + idle boost verdict', async () => {
    let nightly = 0;
    const base: any = {
      relay: async () => ({ ran: 0, delivered: 0 }),
      verdict: async () => ({ run: true, boost: false, reason: 'normal' }),
      prefetch: async () => ({ ran: 0 }), watchers: async () => '', nightly: async () => { nightly++; }, log: () => {},
    };
    await runTick(base);
    expect(nightly).toBe(0);
    base.verdict = async () => ({ run: true, boost: true, reason: 'charging and idle' });
    await runTick(base);
    expect(nightly).toBe(1);
  });
});
