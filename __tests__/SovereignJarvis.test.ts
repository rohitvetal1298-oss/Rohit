import AsyncStorage from '@react-native-async-storage/async-storage';
import { Checkpoint, KV, MissionEngine, MissionQueue } from '../src/lib/missionDag';
import { MissionHooks, buildUrlMission, formatMissionResult } from '../src/lib/missionRuntime';
import {
  AVOID_KEY, adTrapUrlsFromEvents, addDeadEnd, avoidHints, coordValue, domainScope, appScope, isAvoided, loadAvoid, pruneAvoid, recordDeadEnd, urlAvoided,
} from '../src/lib/avoidList';
import { HABITS_KEY, addAccess, dueForPrefetch, usualTimes } from '../src/lib/habitCore';
import { PREFETCH_KEY, cachedRecon, collectCandidates, runPrefetch } from '../src/lib/prefetch';
import { backgroundVerdict, boostDueFactor, compilePatterns, DEFAULT_HEAVY_APPS, readProfile } from '../src/lib/deviceGate';
import { EPISODES_KEY, dedupeEpisodes, episodeFromCheckpoint, formatRecall, loadEpisodes, logEpisode, recall } from '../src/lib/episodes';
import { REPLY_MARK, RelayDeps, parseRelayCommand, pollRelay } from '../src/lib/telegramRelay';
import { runTick } from '../src/lib/sovereignTick';
import { loadHabitUrls, loadHabits, recordHabit } from '../src/lib/learning';
import { runDueWatchers, saveWatchers, Watcher } from '../src/lib/webWatchers';
import { runNativeHandoff } from '../src/lib/nativeHandoff';

const memKv = (): KV & { data: Map<string, string> } => {
  const data = new Map<string, string>();
  return { data, get: async k => (data.has(k) ? data.get(k)! : null), set: async (k, v) => { data.set(k, v); }, remove: async k => { data.delete(k); } };
};
const SHA = 'c'.repeat(64);
const at = (day: number, h: number, m = 0) => new Date(2026, 11, day, h, m, 0).getTime();   // Dec 2026, local time

beforeEach(async () => { await AsyncStorage.clear(); });

/* ------------------------------------------------------------------ negative memory */
describe('Negative memory (avoidList)', () => {
  const now = 1_000_000_000_000;
  it('skips a spot only after it failed twice; an ad-trap URL after one sighting', () => {
    let l = addDeadEnd([], appScope('com.x'), 'coord', coordValue(101, 199, 's1'), 'no change', now);
    expect(isAvoided(l, appScope('com.x'), 'coord', coordValue(101, 199, 's1'), now)).toBeNull();
    l = addDeadEnd(l, appScope('com.x'), 'coord', coordValue(99, 201, 's1'), 'no change', now + 1);   // same 24 px cell
    expect(isAvoided(l, appScope('com.x'), 'coord', coordValue(100, 200, 's1'), now + 2)).not.toBeNull();
    expect(isAvoided(l, appScope('com.x'), 'coord', coordValue(100, 200, 'other-screen'), now + 2)).toBeNull();
    const u = addDeadEnd([], domainScope('https://site.gov.in/x'), 'url', 'https://ads.spam.io/win?id=7', 'popup', now);
    expect(urlAvoided(u, 'https://ads.spam.io/win?id=99', now)).not.toBeNull();        // tracking query ignored
    expect(urlAvoided(u, 'https://ads.spam.io/other', now)).toBeNull();                // another page of that host: not (yet) known
    expect(urlAvoided(addDeadEnd(u, domainScope('https://site.gov.in'), 'url', 'ads.spam.io', 'popup', now), 'https://ads.spam.io/anything', now)).not.toBeNull();
  });
  it('expires old entries and tells the web agent what to skip', async () => {
    const store = memKv();
    await recordDeadEnd(store as any, domainScope('https://upsc.gov.in'), 'url', 'ads.spam.io', 'popup / ad redirect dropped', now);
    const l = await loadAvoid(store as any);
    expect(avoidHints(l, domainScope('https://upsc.gov.in'), now)).toMatch(/ads\.spam\.io/);
    expect(avoidHints(l, domainScope('https://other.org'), now)).toBe('');
    expect(await pruneAvoid(store as any, now + 31 * 86_400_000)).toBe(1);
    expect(JSON.parse(store.data.get(AVOID_KEY)!)).toEqual([]);
  });
  it('reads dropped popups from the native mission log', () => {
    expect(adTrapUrlsFromEvents([
      { kind: 'popup', text: 'Popup drop | empty window | https://ads.spam.io/a' },
      { kind: 'popup', text: 'Popup swap | https://real.org/next -> active WebView' },
      { kind: 'info', text: 'Popup drop | https://not-a-popup.io' },
    ])).toEqual(['https://ads.spam.io/a']);
  });
  it('native handoff: a label that led nowhere is remembered and not tapped again', async () => {
    const failed: string[][] = []; const skipped = new Set<string>();
    const hands: any = {
      ready: async () => ({ ok: true }), openUrl: async () => true, readScreen: async () => ({ pkg: 'b', text: 'x' }), newestDownload: async () => null,
      tapText: async (l: string) => l === 'Download', returnToApp: async () => {}, sleep: async () => {}, now: () => 1, log: () => {},
    };
    const avoid = { skip: async (l: string) => skipped.has(l), fail: async (ls: string[]) => { failed.push(ls); ls.forEach(l => skipped.add(l)); } };
    const r1 = await runNativeHandoff({ url: 'https://x.org', goal: 'g', expectedType: 'pdf' }, hands, { rounds: 2, avoid });
    expect(r1.status).toBe('failed');
    expect(failed).toEqual([['Download']]);
    let taps = 0; hands.tapText = async () => { taps++; return true; };
    await runNativeHandoff({ url: 'https://x.org', goal: 'g', expectedType: 'pdf' }, hands, { rounds: 2, avoid });
    expect(taps).toBeGreaterThan(0);                                                  // other labels still tried…
    expect(skipped.has('Download')).toBe(true);                                       // …but the dead-end label was skipped
  });
});

/* ------------------------------------------------------------------ predictive pre-fetch */
describe('Predictive pre-fetcher', () => {
  const url = 'https://upsc.gov.in/notifications';
  const book = () => {
    let h = {};
    for (const d of [14, 15, 16, 17]) h = addAccess(h, 'upsc.gov.in/notifications', at(d, 8, d % 3));   // ~08:00 on 4 days
    return { h, u: { 'upsc.gov.in/notifications': url }, lastRun: {} as Record<string, number> };
  };
  it('learns a usual time from habit timestamps (needs 3 different days)', () => {
    expect(usualTimes(Object.values(book().h)[0] as number[], at(18, 7, 0))).toHaveLength(1);
    expect(usualTimes([at(14, 8), at(14, 8, 5), at(15, 8)], at(18, 7))).toHaveLength(0);
  });
  it('is due only in the 15 minutes before the usual time, once', () => {
    const b = book();
    expect(dueForPrefetch(b.h, at(18, 7, 30))).toHaveLength(0);                       // too early
    const due = dueForPrefetch(b.h, at(18, 7, 47));
    expect(due).toHaveLength(1);
    expect(due[0].inMin).toBeGreaterThanOrEqual(10);
    expect(dueForPrefetch(b.h, at(18, 8, 30))).toHaveLength(0);                       // already past
    expect(dueForPrefetch(b.h, at(18, 7, 47), { [`upsc.gov.in/notifications@${due[0].minuteOfDay}`]: at(18, 7, 40) })).toHaveLength(0);
  });
  it('only approved pages are pre-fetched; the result (recon + watcher) is cached and reused by a mission', async () => {
    const b = book(); const now = at(18, 7, 47);
    expect(collectCandidates({ book: b, schedules: [], now, approved: () => false })).toHaveLength(0);
    const cands = collectCandidates({ book: b, schedules: [], now, approved: u => u === url });
    expect(cands).toHaveLength(1);
    const kv = memKv(); const logs: string[] = [];
    const probe = jest.fn(async (u: string) => ({ finalUrl: u, contentType: 'text/html', contentLength: 100, status: 200, isFile: false, dead: false }));
    const sum = await runPrefetch(cands, { kv, now: () => now, probe, checkWatcher: async () => ({ changed: 1, summary: 'CHANGED' }), log: l => logs.push(l) });
    expect(sum.ran).toBe(1);
    expect(logs.join()).toMatch(/\[JarvisSovereign\] Prefetch/);
    expect(JSON.parse(kv.data.get(PREFETCH_KEY)!)[0].watcher.changed).toBe(1);
    expect((await cachedRecon(kv, url + '/', now + 5 * 60_000))?.status).toBe(200);   // fresh: reused, no new HEAD
    expect(await cachedRecon(kv, url, now + 60 * 60_000)).toBeNull();                 // an hour later: probe again
  });
  it('a schedule that names a URL is pre-fetched shortly before it runs', () => {
    const now = at(18, 7, 50);
    const s: any = { id: 's1', title: 'Check UPSC', prompt: `Check ${url} and tell me`, repeat: 'daily', hour: 8, minute: 0, enabled: true, createdAt: 1 };
    const c = collectCandidates({ book: { h: {}, u: {}, lastRun: {} }, schedules: [s], now, approved: () => false });
    expect(c.map(x => x.url)).toEqual([url]);
  });
  it('watchers can be checked one page at a time and early while charging + idle', async () => {
    const w = (id: string, u: string): Watcher => ({ id, url: u, label: id, lastHash: 'x', intervalMin: 60, lastCheckedAt: 1000, lastChangeAt: 0, lastLinks: [], createdAt: 1 });
    await saveWatchers([w('a', 'https://a.org'), w('b', 'https://b.org')]);
    const seen: string[] = [];
    const deps: any = { fetchHtml: async (u: string) => { seen.push(u); return '<p>x</p>'; }, headMeta: async () => '', notify: async () => {}, telegram: async () => true, refresh: async () => '', now: () => 1000 + 40 * 60_000, log: () => {} };
    await runDueWatchers({} as any, { deps, dueFactor: 1 });
    expect(seen).toEqual([]);                                                         // 40 of 60 min: not due
    await runDueWatchers({} as any, { deps, dueFactor: 0.5 });
    expect(seen.sort()).toEqual(['https://a.org', 'https://b.org']);                  // boosted: due
    seen.length = 0;
    await runDueWatchers({} as any, { deps, force: true, onlyUrls: ['https://b.org'] });
    expect(seen).toEqual(['https://b.org']);
  });
  it('habits are recorded for user-asked pages (with the real URL kept for later)', async () => {
    await recordHabit('https://upsc.gov.in/notifications?x=1', at(14, 8));
    await recordHabit('https://upsc.gov.in/notifications?x=1', at(15, 8));
    expect((await loadHabits())['upsc.gov.in/notifications']).toHaveLength(2);
    expect((await loadHabitUrls())['upsc.gov.in/notifications']).toBe('https://upsc.gov.in/notifications?x=1');
    expect(await AsyncStorage.getItem(HABITS_KEY)).toBeTruthy();
  });
});

/* ------------------------------------------------------------------ device-aware throttling */
describe('Device-aware throttling', () => {
  const dev = (o: any = {}) => ({ batteryPct: 80, charging: false, availMb: 900, lowMemory: false, heavyForeground: null, idle: false, foregroundPkg: null, ...o });
  it('pauses background work on battery < 20 %, low RAM or a busy app in front; unknown never pauses', () => {
    expect(backgroundVerdict(dev({ batteryPct: 15 }))).toMatchObject({ run: false });
    expect(backgroundVerdict(dev({ batteryPct: 15, charging: true })).run).toBe(true);
    expect(backgroundVerdict(dev({ availMb: 200 })).run).toBe(false);
    expect(backgroundVerdict(dev({ heavyForeground: 'com.tencent.ig' }))).toMatchObject({ run: false, reason: expect.stringMatching(/busy app/) });
    expect(backgroundVerdict(null).run).toBe(true);
    expect(backgroundVerdict({ batteryPct: null, charging: false, availMb: null, lowMemory: false }).run).toBe(true);
  });
  it('charging + idle = boost (watchers run early); normal otherwise', () => {
    const boost = backgroundVerdict(dev({ charging: true, idle: true }));
    expect(boost).toMatchObject({ run: true, boost: true });
    expect(boostDueFactor(boost)).toBe(0.5);
    expect(boostDueFactor(backgroundVerdict(dev()))).toBe(1);
  });
  it('recognises games / video calls from package names and reads the profile from the native readers', async () => {
    const pats = compilePatterns(DEFAULT_HEAVY_APPS);
    const readers = (pkg: string | null | undefined) => ({
      battery: async () => ({ percent: 55, charging: true }), memory: async () => ({ availMb: 800, lowMemory: false }),
      foreground: async () => pkg, heavyPatterns: async () => pats,
    });
    expect((await readProfile(readers('com.pubg.imobile'))).heavyForeground).toBe('com.pubg.imobile');
    expect((await readProfile(readers('com.android.chrome'))).heavyForeground).toBeNull();
    expect((await readProfile(readers(null))).idle).toBe(true);                       // nobody used the phone for 90 s
    expect((await readProfile(readers(undefined))).idle).toBe(false);                 // unknown is not idle
    expect(compilePatterns(['(', 'ok']).length).toBe(1);                              // a bad pattern is ignored
  });
  it('the unified queue holds background missions but never a direct command', async () => {
    const store = memKv(); const order: string[] = [];
    const engine = new MissionEngine({ store });
    let busy = true;
    const q = new MissionQueue(engine, { retryMs: 5, gate: async src => (src === 'schedule' && busy ? 'busy app in front' : null) });
    const mk = (id: string, source: any) => ({ kind: 't', goal: id, source, input: {}, steps: [{ id: 'a', async run() { order.push(id); return 1; } }] });
    const bg = q.enqueue(mk('bg', 'schedule'));
    const fg = q.enqueue(mk('fg', 'voice'));
    await fg.done;
    expect(order).toEqual(['fg']);                                                    // voice ran, schedule waits
    busy = false;
    expect((await bg.done).status).toBe('done');
    expect(order).toEqual(['fg', 'bg']);
  });
});

/* ------------------------------------------------------------------ the mission graph, used by memory + relay */
const hooks = (over: Partial<MissionHooks> = {}): MissionHooks => ({
  probe: async (u: string) => ({ finalUrl: u, contentType: 'application/pdf', contentLength: 5000, status: 200, isFile: true, dead: false }),
  fetchUrl: async () => ({ status: 'success' as const, path: '/data/dl/notice.pdf', text: 'Last date to apply: 30 January 2027. Fee Rs. 100. Notification No. 12/2026-EXAM' }),
  study: async () => 'summary job 1', calendar: async () => 'calendar ok', task: async () => 'task ok',
  nativeHandoff: async () => ({ status: 'failed' as const, error: 'n/a' }), saveBookmark: async () => {},
  files: {
    check: async () => ({ verdict: 'new', facts: { exists: true, ok: true, reason: 'ok', sha256: SHA, sizeBytes: 5000, name: 'notice.pdf' } }),
    commit: async () => {},
  } as any,
  ...over,
});
const runMission = (h: MissionHooks, input: any, store: KV = memKv()) =>
  new MissionEngine({ store, onFinish: cp => logEpisode(store as any, cp) }).start({ kind: 'url_mission', goal: input.goal, source: 'telegram', input, steps: buildUrlMission(h)(input) });

describe('Episodic mission memory', () => {
  it('logs a compact record and answers "pichli PDF mein kya tha?" offline', async () => {
    const store = memKv();
    const cp = await runMission(hooks(), { url: 'https://upsc.gov.in/n.pdf', goal: 'is notice ki last date batao' }, store);
    expect(cp.status).toBe('done');
    const list = await loadEpisodes(store as any);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ outcome: 'success', target: 'https://upsc.gov.in/n.pdf' });
    expect(list[0].files[0]).toMatchObject({ name: 'notice.pdf', sha256: SHA });
    const out = formatRecall(recall(list, 'pichli PDF mein kya tha?'));
    expect(out).toMatch(/offline/);
    expect(out).toMatch(/30 January 2027/);
    expect(out).toContain(SHA);
    expect(formatRecall(recall(list, 'railway ticket'))).toMatch(/No earlier mission/);
  });
  it('keeps failed missions with their errors, and tidies exact repeats', async () => {
    const store = memKv();
    await runMission(hooks({ files: { check: async () => ({ verdict: 'rejected', reason: 'HTML page saved as .pdf', facts: {} }), commit: async () => {} } as any }), { url: 'https://x.org/a.pdf', goal: 'g' }, store);
    const list = await loadEpisodes(store as any);
    expect(list[0].outcome).toBe('failed');
    expect(list[0].errors.join()).toMatch(/rejected/);
    const e = episodeFromCheckpoint({ missionId: 'm1', kind: 'url_mission', goal: 'g', source: 'tool', input: {}, status: 'done', currentStep: '', stepStatus: {}, stepErrors: {}, completedOutputs: {}, temps: [], timestamp: 5 } as Checkpoint)!;
    expect(dedupeEpisodes([e, { ...e, id: 'm2', ts: 9 }])).toMatchObject({ removed: 1 });
    expect(await AsyncStorage.getItem(EPISODES_KEY)).toBeNull();                      // memKv, not AsyncStorage: nothing leaked
  });
});

/* ------------------------------------------------------------------ Telegram relay */
describe('Telegram remote relay', () => {
  it('parses links, commands and ignores its own replies', () => {
    expect(parseRelayCommand('https://x.org/a.pdf isse UPSC notes banao')).toEqual({ kind: 'mission', url: 'https://x.org/a.pdf', goal: 'isse UPSC notes banao' });
    expect(parseRelayCommand('/jarvis https://x.org')).toMatchObject({ kind: 'mission', goal: 'fetch this link and tell me what it is' });
    expect(parseRelayCommand('/status')).toEqual({ kind: 'status' });
    expect(parseRelayCommand('jarvis recall pichli pdf')).toEqual({ kind: 'recall', query: 'pichli pdf' });
    expect(parseRelayCommand('/cancel m_abc123')).toEqual({ kind: 'cancel', id: 'm_abc123' });
    expect(parseRelayCommand('kal milte hain')).toBeNull();
    expect(parseRelayCommand(`${REPLY_MARK} · verified result\nhttps://x.org`)).toBeNull();
  });

  const setup = (over: Partial<RelayDeps> = {}, hk: MissionHooks = hooks()) => {
    const store = memKv(); const sent: string[] = []; const started: string[] = [];
    let msgs: Array<{ id: number; text: string; out: boolean; date: number }> = [{ id: 10, text: 'old message with https://old.org', out: true, date: 1 }];
    const engine = new MissionEngine({ store, onFinish: cp => logEpisode(store as any, cp) });
    const queue = new MissionQueue(engine);
    const deps: RelayDeps = {
      kv: store, now: () => Date.now(), log: () => {}, enabled: async () => true,
      fetchNew: async (after, limit) => (after == null ? msgs.slice(-limit) : msgs.filter(m => m.id > after)),
      send: async t => { sent.push(t); },
      startMission: r => { started.push(r.url); return queue.enqueue({ kind: 'url_mission', goal: r.goal, source: 'telegram', input: { url: r.url, goal: r.goal }, steps: buildUrlMission(hk)({}) }); },
      loadCheckpoint: id => engine.load(id), cancel: async () => 'cancelled', resume: async () => null,
      recall: async q => formatRecall(recall(await loadEpisodes(store as any), q)), status: async () => 'idle',
      format: formatMissionResult, awaitMs: 2000, ...over,
    };
    return { deps, sent, started, push: (text: string, out = false) => { const id = Math.max(...msgs.map(m => m.id)) + 1; msgs = [...msgs, { id, text, out, date: 2 }]; return id; }, store, engine };
  };

  it('first poll is a baseline: old messages are never replayed', async () => {
    const t = setup();
    expect(await pollRelay(t.deps)).toMatchObject({ baseline: true, ran: 0 });
    expect(t.started).toEqual([]);
  });
  it('turns a link into a mission on the unified queue and sends the verified result back', async () => {
    const t = setup();
    await pollRelay(t.deps);
    t.push('https://upsc.gov.in/n.pdf last date batao');
    const s = await pollRelay(t.deps);
    expect(s).toMatchObject({ ran: 1, delivered: 1 });
    expect(t.started).toEqual(['https://upsc.gov.in/n.pdf']);
    expect(t.sent[0]).toContain(REPLY_MARK);
    expect(t.sent.join('\n')).toContain(SHA);                                         // verified: SHA-256 is in the reply
    expect(t.sent.join('\n')).toMatch(/Deadline: 2027-01-30/);
    // our own reply (which now sits in Saved Messages) and the same message are not run again
    t.push(t.sent[0], true);
    await pollRelay(t.deps);
    expect(t.started).toHaveLength(1);
  });
  it('an APK is never confirmed from Telegram: facts shown, "not installed", confirm in the app', async () => {
    const t = setup({}, hooks({
      probe: async (u: string) => ({ finalUrl: u, contentType: 'application/vnd.android.package-archive', contentLength: 9_000_000, status: 200, isFile: true, dead: false }),
      fetchUrl: async () => ({ status: 'needs_apk' as const, name: 'tool.apk', sizeText: '9000000 bytes (8.58 MB)', sourceUrl: 'https://x.org/tool.apk' }),
      files: undefined,
    }));
    await pollRelay(t.deps);
    t.push('https://x.org/tool.apk download karo');
    await pollRelay(t.deps);
    const r = t.sent.join('\n');
    expect(r).toMatch(/File name: tool\.apk/); expect(r).toMatch(/Source URL: https:\/\/x\.org\/tool\.apk/); expect(r).toMatch(/Exact size/);
    expect(r).toMatch(/Not installed/);
  });
  it('a long mission answers "started" and the result follows on a later poll', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>(r => { release = () => r(); });
    const t = setup({ awaitMs: 20 }, hooks({ fetchUrl: async () => { await gate; return { status: 'success' as const, path: '/d/n.pdf', text: 'Last date 1 March 2027' }; } }));
    await pollRelay(t.deps);
    t.push('https://x.org/slow.pdf');
    const s1 = await pollRelay(t.deps);
    expect(s1.delivered).toBe(0);
    expect(t.sent.join('\n')).toMatch(/started/);
    release(); await new Promise<void>(r => setTimeout(() => r(), 30));
    const s2 = await pollRelay(t.deps);
    expect(s2.delivered).toBe(1);
    expect(t.sent[t.sent.length - 1]).toMatch(/verified result/);
  });
  it('does nothing when the opt-in is off, and never throws when Telegram fails', async () => {
    expect(await pollRelay(setup({ enabled: async () => false }).deps)).toMatchObject({ skipped: 'off' });
    expect(await pollRelay(setup({ fetchNew: async () => { throw new Error('offline'); } }).deps)).toMatchObject({ skipped: 'error' });
  });
  it('runs at most 3 commands per poll; the rest wait for the next one', async () => {
    const t = setup();
    await pollRelay(t.deps);
    for (let i = 0; i < 5; i++) t.push(`/status ${i}`);
    expect((await pollRelay(t.deps)).ran).toBe(3);
    expect((await pollRelay(t.deps)).ran).toBe(2);
  });
});

/* ------------------------------------------------------------------ tick order */
describe('Sovereign tick', () => {
  const base = () => {
    const calls: string[] = [];
    return { calls, deps: {
      relay: async () => { calls.push('relay'); return { ran: 1, delivered: 1 }; },
      verdict: async () => ({ run: true as const, boost: false, reason: 'normal' }),
      prefetch: async () => { calls.push('prefetch'); return { ran: 2 }; },
      watchers: async () => { calls.push('watchers'); return 'ok'; },
      log: () => {},
    } };
  };
  it('relay first, then pre-fetch and watchers', async () => {
    const b = base();
    expect(await runTick(b.deps)).toMatchObject({ prefetched: 2 });
    expect(b.calls).toEqual(['relay', 'prefetch', 'watchers']);
  });
  it('a weak battery pauses pre-fetch and watchers but not the user\'s Telegram command', async () => {
    const b = base();
    const r = await runTick({ ...b.deps, verdict: async () => ({ run: false as const, reason: 'battery 12% (not charging)' }) });
    expect(b.calls).toEqual(['relay']);
    expect(r.background).toMatch(/paused: battery 12%/);
  });
  it('one failing part never stops the others', async () => {
    const b = base();
    const r = await runTick({ ...b.deps, relay: async () => { throw new Error('x'); }, prefetch: async () => { throw new Error('y'); } });
    expect(r.relay).toBe('error');
    expect(b.calls).toEqual(['watchers']);
  });
});
