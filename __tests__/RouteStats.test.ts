import { RouteStats, MIN_SAMPLES, WINDOW } from '../src/lib/routeStats';
import { classifyLiveClose } from '../src/lib/liveClose';
import { KeyScheduler } from '../src/lib/docsum/keyScheduler';
import { KeyMatrix } from '../src/lib/keyMatrix';
import { __callModelForTest } from '../src/lib/docsum/pipeline';

const LADDER = ['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.0-flash'];
const feed = (r: RouteStats, model: string, task: string, n: number, ok: boolean, ms: number) => {
  for (let i = 0; i < n; i++) r.record(model, task, ok, ms);
};

describe('(model, taskType) telemetry', () => {
  test('rolling latency follows the newest calls and success rate covers the last window', () => {
    const r = new RouteStats();
    feed(r, 'm', 'chat', 1, true, 1000);
    r.record('m', 'chat', true, 2000);
    const v = r.view('m', 'chat');
    expect(v.latencyMs).toBe(1300);              // 1000 * 0.7 + 2000 * 0.3
    expect(v.successRate).toBe(1);
    feed(r, 'm', 'chat', WINDOW, false, 0);
    expect(r.view('m', 'chat').successRate).toBe(0);
    expect(r.view('m', 'chat').samples).toBe(WINDOW + 2);
  });

  test('a failed call never changes the latency', () => {
    const r = new RouteStats();
    r.record('m', 'chat', true, 800);
    r.record('m', 'chat', false, 99999);
    expect(r.view('m', 'chat').latencyMs).toBe(800);
  });

  test('task types are tracked separately', () => {
    const r = new RouteStats();
    feed(r, 'm', 'chat', 3, true, 500);
    expect(r.view('m', 'docsum').samples).toBe(0);
  });
});

describe('ranking the user ladder', () => {
  test('with no data the ladder is unchanged', () => {
    expect(new RouteStats().rank(LADDER, 'chat')).toEqual(LADDER);
  });

  test('the fastest measured healthy model moves to the front', () => {
    const r = new RouteStats();
    feed(r, LADDER[0], 'docsum', MIN_SAMPLES, true, 4000);
    feed(r, LADDER[1], 'docsum', MIN_SAMPLES, true, 900);
    expect(r.rank(LADDER, 'docsum')).toEqual([LADDER[1], LADDER[0], LADDER[2]]);
  });

  test('a model that keeps failing sinks to the end however fast it was', () => {
    const r = new RouteStats();
    feed(r, LADDER[0], 'chat', MIN_SAMPLES, true, 300);
    feed(r, LADDER[0], 'chat', MIN_SAMPLES * 3, false, 0);
    feed(r, LADDER[1], 'chat', MIN_SAMPLES, true, 1500);
    expect(r.rank(LADDER, 'chat')).toEqual([LADDER[1], LADDER[2], LADDER[0]]);
  });

  test('a model with too few samples keeps its ladder slot (it still gets tried)', () => {
    const r = new RouteStats();
    feed(r, LADDER[0], 'chat', MIN_SAMPLES, true, 5000);
    feed(r, LADDER[2], 'chat', MIN_SAMPLES, true, 700);
    feed(r, LADDER[1], 'chat', 1, true, 100);   // only 1 sample
    expect(r.rank(LADDER, 'chat')).toEqual([LADDER[2], LADDER[1], LADDER[0]]);
  });

  test('ranking never adds a model that is not in the ladder', () => {
    const r = new RouteStats();
    feed(r, 'gemini-retired', 'chat', 10, true, 10);
    expect(r.rank(LADDER, 'chat')).toEqual(LADDER);
  });
});

describe('persistence', () => {
  test('serialize / restore round-trips and ignores corrupt data', () => {
    const a = new RouteStats();
    feed(a, 'm', 'chat', 4, true, 600);
    const b = new RouteStats();
    b.restore(a.serialize());
    expect(b.view('m', 'chat')).toEqual(a.view('m', 'chat'));
    expect(() => b.restore('{{not json')).not.toThrow();
    expect(b.view('m', 'chat').samples).toBe(4);
  });

  test('restoring late does not wipe samples recorded before the load finished', () => {
    const saved = new RouteStats();
    feed(saved, 'm', 'chat', 5, true, 500);
    const live = new RouteStats();
    live.record('m', 'chat', true, 100);
    live.restore(saved.serialize());
    expect(live.view('m', 'chat').samples).toBe(1);   // the fresh sample wins for that pair
  });

  test('onChange fires for every record (learning.ts saves from it)', () => {
    let n = 0;
    const r = new RouteStats({ onChange: () => { n++; } });
    r.record('m', 'chat', true, 1); r.record('m', 'chat', false, 0);
    expect(n).toBe(2);
  });
});

describe('Live close codes', () => {
  test.each([
    [1013, '', 429],
    [1008, 'Quota exceeded for this key', 429],
    [1008, '', 503],
    [1008, 'API key not valid', 401],
    [1008, 'Permission denied', 403],
    [1011, '', 503],
    [1012, 'service restart', 503],
    [1006, '', 0],
    [1000, '', 0],
    [undefined, '', 0],
  ])('code %s reason %p -> %s', (code, reason, want) => {
    expect(classifyLiveClose(code as any, reason as string)).toBe(want);
  });
});

describe('docsum 503 fast-switch', () => {
  const reply = (status: number, json: any) => ({ ok: status < 400, status, text: async () => JSON.stringify(json) }) as any;
  const okBody = { candidates: [{ content: { parts: [{ text: 'notes' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 } };

  test('two busy answers move the job to the next ladder model at once; the other model is not rested', async () => {
    const clock = { t: 1_000_000 };
    const now = () => clock.t;
    const sleep = async (ms: number) => { clock.t += ms; };
    const matrix = new KeyMatrix({ now });
    const seen: string[] = [];
    const calls: { model: string; ok: boolean }[] = [];
    const fetchImpl = (async (url: string) => {
      const model = /models\/([^:]+):/.exec(String(url))?.[1] ?? '?';
      seen.push(model);
      return model === 'gemini-2.5-flash' ? reply(503, { error: { message: 'The model is overloaded.' } }) : reply(200, okBody);
    }) as any;
    const health = {
      coolingMs: (key: string, model?: string) => matrix.coolingMs(model ?? 'gemini-2.5-flash', key),
      limited: (key: string, status: number, raw: string, model?: string) => { matrix.report(model ?? 'gemini-2.5-flash', key, status, raw, 2); },
    };
    const sched = new KeyScheduler(['k1-aaaaaaaa', 'k2-bbbbbbbb'], { perKey: 1, sleep, now, health });
    const ctx: any = {
      sched, calls: 0, base: 'https://generativelanguage.googleapis.com', sleep,
      opts: { fetchImpl, route: { record: (model: string, ok: boolean) => calls.push({ model, ok }), next: async (m: string) => (m === 'gemini-2.5-flash' ? 'gemini-2.5-flash-lite' : null) } },
    };
    const t0 = clock.t;
    const out = await __callModelForTest(ctx, { model: 'gemini-2.5-flash', system: 's', parts: [{ text: 'x' }] as any, est: 10, maxOut: 100 });
    expect(out.text).toBe('notes');
    expect(seen).toEqual(['gemini-2.5-flash', 'gemini-2.5-flash', 'gemini-2.5-flash-lite']);
    expect(calls[calls.length - 1]).toEqual({ model: 'gemini-2.5-flash-lite', ok: true });
    expect(calls.filter(c => c.model === 'gemini-2.5-flash' && !c.ok).length).toBe(2);
    expect(clock.t - t0 < 20_000).toBe(true);                      // did not sit out the 20 s rest of the busy model
    expect(matrix.coolingMs('gemini-2.5-flash', 'k1-aaaaaaaa') > 0).toBe(true);
    expect(matrix.coolingMs('gemini-2.5-flash-lite', 'k1-aaaaaaaa')).toBe(0);
  });
});
