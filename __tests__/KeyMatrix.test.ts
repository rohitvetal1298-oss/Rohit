import { KeyMatrix, COOLDOWN_429_MS, COOLDOWN_503_MS, classifyStatus, retryHintMs } from '../src/lib/keyMatrix';

const A = 'AIzaTestKey000001';
const B = 'AIzaTestKey000002';
const C = 'AIzaTestKey000003';
const M1 = 'gemini-2.5-flash';
const M2 = 'gemini-2.5-flash-lite';

function make() {
  let t = 1_000_000;
  const logs: string[] = [];
  const m = new KeyMatrix({ now: () => t, log: l => logs.push(l) });
  return { m, logs, advance: (ms: number) => { t += ms; } };
}

describe('KeyMatrix (key, model) cooldowns', () => {
  test('429 rests only that pair for 45 s and the same model goes on with the next key', () => {
    const { m, advance } = make();
    const r = m.report(M1, A, 429, 'RESOURCE_EXHAUSTED');
    expect(r).toEqual({ outcome: 'rate', coolingMs: COOLDOWN_429_MS, switchModel: false });
    expect(m.pick([A, B], M1, new Set())).toBe(B);
    expect(m.pick([A, B], M2, new Set())).toBe(A); // key A is still fine on another model
    advance(COOLDOWN_429_MS + 1);
    expect(m.coolingMs(M1, A)).toBe(0);
  });

  test("Google's own retry hint wins over the 45 s default", () => {
    const { m } = make();
    expect(m.report(M1, A, 429, 'Please retry in 30s').coolingMs).toBe(30_000);
    expect(retryHintMs('retry in 1h2m3.5s')).toBe(3_723_500);
    expect(retryHintMs('nothing')).toBeNull();
  });

  test('503 rests 20 s and two busy keys on one model say: switch model', () => {
    const { m } = make();
    const first = m.report(M1, A, 503, 'overloaded');
    expect(first).toEqual({ outcome: 'busy', coolingMs: COOLDOWN_503_MS, switchModel: false });
    expect(m.report(M1, B, 503, 'UNAVAILABLE', 3).switchModel).toBe(true);
    expect(m.nextModel([M1, M2], M1, [A, B])).toBe(M2);
  });

  test('a one-key pool switches model at the first 503', () => {
    const { m } = make();
    expect(m.report(M1, A, 503, 'overloaded', 1).switchModel).toBe(true);
  });

  test('a plain 403 rests only that (key, model) pair; the key stays valid on other models', () => {
    const { m } = make();
    const r = m.report(M1, A, 403, 'PERMISSION_DENIED');
    expect(r.outcome).toBe('denied');
    expect(r.switchModel).toBe(true);
    expect(m.isInvalid(A)).toBe(false);
    expect(m.coolingMs(M1, A)).toBeGreaterThan(0);
    expect(m.coolingMs(M2, A)).toBe(0);
  });

  test('401 / 403 with an invalid-key message flag the key invalid for every model without throwing', () => {
    const { m, logs } = make();
    expect(m.report(M1, A, 401, 'unauthorized').outcome).toBe('invalid');
    expect(m.isInvalid(A)).toBe(true);
    expect(m.pick([A, B], M2, new Set())).toBe(B);
    expect(m.coolingMs(M2, A)).toBeGreaterThan(0);
    expect(logs.some(l => l.startsWith('[JarvisSovereign] KeyMatrix | key '))).toBe(true);
  });

  test('round-robin: each pick starts after the last key that served the model', () => {
    const { m } = make();
    const keys = [A, B, C];
    const order: string[] = [];
    for (let i = 0; i < 4; i++) { const k = m.pick(keys, M1, new Set())!; order.push(k); m.markGood(M1, k); }
    expect(order).toEqual([A, B, C, A]);
  });

  test('retryAfterMs and nextModel', () => {
    const { m } = make();
    expect(m.retryAfterMs([], M1)).toBeNull();
    m.report(M1, A, 429, 'retry in 30s'); m.report(M1, B, 429, 'retry in 12s');
    const wait = m.retryAfterMs([A, B], M1)!;
    expect(wait).toBeGreaterThan(0); expect(wait).toBeLessThanOrEqual(12_000);
    expect(m.nextModel([M1, M2], M1, [A, B])).toBe(M2);
    m.report(M2, A, 429, 'x'); m.report(M2, B, 429, 'x');
    expect(m.nextModel([M1, M2], M1, [A, B])).toBeNull();
  });

  test('serialize keeps the old {model:{fingerprint:until}} shape and survives a restore', () => {
    const { m } = make();
    m.report(M1, A, 429, 'x'); m.report(M1, B, 401, 'bad');
    const json = m.serialize();
    const parsed = JSON.parse(json);
    expect(Object.keys(parsed[M1])).toHaveLength(1);
    expect(parsed.__invalid__).toBeDefined();
    const other = make().m; other.restore(json);
    expect(other.coolingMs(M1, A)).toBeGreaterThan(0);
    expect(other.isInvalid(B)).toBe(true);
    other.restore(JSON.stringify({ [M1]: { 'AIza…0001': 1 } })); // an old-format file still loads
    expect(other.isInvalid(B)).toBe(false);
  });

  test('clear() heals a pair and an invalid key; classifyStatus covers the text forms', () => {
    const { m } = make();
    m.report(M1, A, 429, 'x'); m.report(M1, B, 401, 'x');
    m.clear(M1, A); m.clear(M1, B);
    expect(m.coolingMs(M1, A)).toBe(0); expect(m.isInvalid(B)).toBe(false);
    expect(classifyStatus(400, 'API key not valid. Please pass a valid API key.')).toBe('invalid');
    expect(classifyStatus(500, 'boom')).toBe('other');
    expect(classifyStatus(-1, 'x')).toBe('other');
  });
});
