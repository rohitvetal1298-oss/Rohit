import AsyncStorage from '@react-native-async-storage/async-storage';
import { KV, MissionEngine, pruneCheckpoints } from '../src/lib/missionDag';
import { MissionHooks, buildUrlMission, formatMissionResult } from '../src/lib/missionRuntime';

const memKv = (): KV & { data: Map<string, string> } => {
  const data = new Map<string, string>();
  return {
    data, get: async k => (data.has(k) ? data.get(k)! : null), set: async (k, v) => { data.set(k, v); },
    remove: async k => { data.delete(k); }, keys: async () => [...data.keys()],
  };
};
const SHA = 'c'.repeat(64);
const noticeText = (date: string) => `Last date to apply: ${date}. Fee Rs. 100. Notification No. 12/2026-EXAM`;

const mkHooks = (state: { date: string; calls: any[]; alerts: string[]; alertOk: boolean }): MissionHooks => ({
  probe: async (u: string) => ({ finalUrl: u, contentType: 'application/pdf', contentLength: 5000, status: 200, isFile: true, dead: false }),
  fetchUrl: async () => ({ status: 'success' as const, path: '/data/dl/notice.pdf', text: noticeText(state.date) }),
  study: async () => 'summary', calendar: async () => 'calendar ok', task: async () => 'task ok',
  nativeHandoff: async () => ({ status: 'failed' as const, error: 'n/a' }), saveBookmark: async () => {},
  calendarSync: async a => { state.calls.push(a); return { note: a.eventId ? 'Reminder moved' : 'Event created', eventId: a.eventId ?? 'ev1' }; },
  alert: async t => { state.alerts.push(t); return state.alertOk; },
  files: {
    check: async () => ({ verdict: 'new', facts: { exists: true, ok: true, reason: 'ok', sha256: SHA, sizeBytes: 5000, name: 'notice.pdf' } }),
    commit: async () => {},
  } as any,
});
const run = (h: MissionHooks, store: KV) => {
  const input = { url: 'https://upsc.gov.in/n.pdf', goal: 'notice ki last date batao' };
  return new MissionEngine({ store }).start({ kind: 'url_mission', goal: input.goal, source: 'voice', input, steps: buildUrlMission(h)(input) });
};

beforeEach(async () => { await AsyncStorage.clear(); });

describe('Causal graph consumer: deadline change -> calendar reminder + Telegram alert', () => {
  it('moves the same reminder and alerts once; first sighting and an unchanged date send nothing', async () => {
    const state = { date: '30 January 2027', calls: [] as any[], alerts: [] as string[], alertOk: true };
    const h = mkHooks(state);
    const first = await run(h, memKv());
    expect(first.status).toBe('done');
    expect(state.calls[0].eventId).toBeUndefined();         // created
    expect(state.alerts).toHaveLength(0);                    // first sighting: no alert

    state.date = '15 February 2027';
    const second = await run(h, memKv());
    expect(state.calls[1].eventId).toBe('ev1');              // moved, not duplicated
    expect(state.alerts).toHaveLength(1);
    expect(state.alerts[0]).toMatch(/Deadline changed/);
    expect(state.alerts[0]).toContain('2027-01-30');
    expect(state.alerts[0]).toContain('2027-02-15');
    expect(formatMissionResult(second)).toMatch(/Telegram alert sent/);

    await run(h, memKv());                                   // same date again
    expect(state.alerts).toHaveLength(1);
    expect(state.calls[2].eventId).toBe('ev1');
  });

  it('says plainly when Telegram did not send', async () => {
    const state = { date: '30 January 2027', calls: [] as any[], alerts: [] as string[], alertOk: false };
    const h = mkHooks(state);
    await run(h, memKv());
    state.date = '15 February 2027';
    const cp = await run(h, memKv());
    expect(formatMissionResult(cp)).toMatch(/Telegram alert not sent/);
  });
});

describe('Storage: page text is stored once and old finished checkpoints are removed', () => {
  it('keeps the 20,000-char text only in the fetch output', async () => {
    const state = { date: '30 January 2027', calls: [] as any[], alerts: [] as string[], alertOk: true };
    const cp = await run(mkHooks(state), memKv());
    expect(cp.completedOutputs.fetchUrl.text).toContain('Last date');
    expect(cp.completedOutputs.intentRoute.text).toBeUndefined();
    expect(cp.completedOutputs.invoiceOrNotice.deadline).toBeTruthy();
    expect(cp.completedOutputs.invoiceOrNotice.hasText).toBe(true);
  });

  it('prunes finished checkpoints by age and count, never running or paused ones', async () => {
    const store = memKv();
    const now = 10_000_000_000;
    const day = 86_400_000;
    const put = (id: string, status: string, ageDays: number) =>
      store.set(`amitai:mission:cp:${id}`, JSON.stringify({ missionId: id, status, timestamp: now - ageDays * day }));
    await put('old-done', 'done', 10);
    await put('old-failed', 'failed', 9);
    await put('old-running', 'running', 30);
    await put('old-paused', 'paused', 30);
    await put('new-done', 'done', 1);
    await store.set('other:key', 'x');
    const removed = await pruneCheckpoints(store, { now });
    expect(removed).toBe(2);
    expect(store.data.has('amitai:mission:cp:old-running')).toBe(true);
    expect(store.data.has('amitai:mission:cp:old-paused')).toBe(true);
    expect(store.data.has('amitai:mission:cp:new-done')).toBe(true);
    expect(store.data.has('other:key')).toBe(true);
    for (let i = 0; i < 20; i++) await put(`d${i}`, 'done', 0.1 + i / 100);
    await pruneCheckpoints(store, { now, keepMax: 15 });
    expect([...store.data.keys()].filter(k => /cp:d\d+$/.test(k))).toHaveLength(15);
  });
});
