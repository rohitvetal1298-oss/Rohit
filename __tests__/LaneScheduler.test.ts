import { KeyMatrix } from '../src/lib/keyMatrix';
import {
  LANE_BACKGROUND, LANE_INTERACTIVE, LANE_REALTIME, LaneGate, backgroundPauseReason, type DeviceState,
} from '../src/lib/laneScheduler';
import { KeyScheduler } from '../src/lib/docsum/keyScheduler';

const K = ['AAAA1111aaaa', 'BBBB2222bbbb', 'CCCC3333cccc'];
const M = 'gemini-x';
const okDev: DeviceState = { batteryPct: 80, charging: false, availMb: 1500, lowMemory: false };

function mk(dev: DeviceState | null = okDev) {
  let t = 1_000_000;
  const matrix = new KeyMatrix({ now: () => t });
  let device = dev;
  const gate = new LaneGate({ matrix, now: () => t, device: () => device });
  return { matrix, gate, tick: (ms: number) => { t += ms; }, setDevice: (d: DeviceState | null) => { device = d; } };
}

describe('backgroundPauseReason', () => {
  it('pauses on low battery (not charging) or low RAM, never on unknown readings', () => {
    expect(backgroundPauseReason({ ...okDev, batteryPct: 19 })).toMatch(/battery 19%/);
    expect(backgroundPauseReason({ ...okDev, batteryPct: 19, charging: true })).toBeNull();
    expect(backgroundPauseReason({ ...okDev, batteryPct: 20 })).toBeNull();
    expect(backgroundPauseReason({ ...okDev, availMb: 200 })).toMatch(/low RAM/);
    expect(backgroundPauseReason({ ...okDev, lowMemory: true })).toMatch(/low RAM/);
    expect(backgroundPauseReason({ batteryPct: null, charging: false, availMb: null, lowMemory: false })).toBeNull();
    expect(backgroundPauseReason(null)).toBeNull();
  });
});

describe('REALTIME lane', () => {
  it('gets the fastest healthy key, skipping cooling ones', () => {
    const { gate, matrix } = mk();
    gate.recordLatency(K[0], M, 900); gate.recordLatency(K[1], M, 200); gate.recordLatency(K[2], M, 500);
    expect(gate.pick(LANE_REALTIME, K, M).key).toBe(K[1]);
    matrix.report(M, K[1], 429, 'quota');                       // fastest key rests
    expect(gate.pick(LANE_REALTIME, K, M).key).toBe(K[2]);
    matrix.report(M, K[0], 401, 'API key not valid');           // invalid key is never picked
    matrix.report(M, K[2], 429, 'quota');
    const r = gate.pick(LANE_REALTIME, K, M);
    expect(r.key).toBeNull();
    expect(r.waitMs).toBeGreaterThan(0);
  });
  it('smooths latency (rolling average) and falls back to round-robin without data', () => {
    const { gate } = mk();
    gate.recordLatency(K[0], M, 1000); gate.recordLatency(K[0], M, 0); gate.recordLatency(K[0], M, NaN);
    expect(gate.latencyOf(K[0], M)).toBe(1000);
    gate.recordLatency(K[0], M, 200);
    expect(gate.latencyOf(K[0], M)).toBeCloseTo(760, 0);
    expect(mk().gate.pick(LANE_REALTIME, K, M).key).toBe(K[0]);
  });
});

describe('BACKGROUND lane', () => {
  it('never takes the key REALTIME would use, and still works on the others', () => {
    const { gate } = mk();
    gate.recordLatency(K[1], M, 100); gate.recordLatency(K[0], M, 400);
    const picked = new Set<string>();
    for (let i = 0; i < 6; i++) { const p = gate.pick(LANE_BACKGROUND, K, M); if (p.key) picked.add(p.key); }
    expect(picked.has(K[1])).toBe(false);
    expect(picked.size).toBeGreaterThan(0);
  });
  it('waits when the only spare capacity is the voice key', () => {
    const { gate, matrix } = mk();
    matrix.report(M, K[1], 429, 'quota'); matrix.report(M, K[2], 429, 'quota');
    const r = gate.pick(LANE_BACKGROUND, K, M);
    expect(r.key).toBeNull();
    expect(r.reason).toMatch(/reserved for voice/);
    expect(gate.pick(LANE_REALTIME, K, M).key).toBe(K[0]);       // voice still has it
  });
  it('with ONE key: runs only while voice / interactive are quiet', () => {
    const { gate, tick } = mk();
    expect(gate.pick(LANE_BACKGROUND, [K[0]], M).key).toBe(K[0]);
    const end = gate.begin(LANE_REALTIME);
    expect(gate.pick(LANE_BACKGROUND, [K[0]], M).key).toBeNull();
    end();
    expect(gate.pick(LANE_BACKGROUND, [K[0]], M).key).toBeNull();   // still inside the quiet window
    tick(16_000);
    expect(gate.pick(LANE_BACKGROUND, [K[0]], M).key).toBe(K[0]);
    const e2 = gate.begin(LANE_INTERACTIVE);
    expect(gate.admitBackground([K[0]], M).ok).toBe(false);
    e2(); e2();                                                     // double end is harmless
    expect(gate.active(LANE_INTERACTIVE)).toBe(0);
  });
  it('pauses on low battery and resumes when charging', () => {
    const { gate, setDevice } = mk({ ...okDev, batteryPct: 15 });
    const r = gate.pick(LANE_BACKGROUND, K, M);
    expect(r.key).toBeNull();
    expect(r.reason).toMatch(/battery/);
    expect(gate.pick(LANE_REALTIME, K, M).key).not.toBeNull();     // voice is never throttled
    expect(gate.pick(LANE_INTERACTIVE, K, M).key).not.toBeNull();
    setDevice({ ...okDev, batteryPct: 15, charging: true });
    expect(gate.pick(LANE_BACKGROUND, K, M).key).not.toBeNull();
  });
});

describe('KeyScheduler + admit (bulk PDF = BACKGROUND)', () => {
  it('waits while paused, then proceeds, without failing the job', async () => {
    let paused = 2;
    const sleeps: number[] = [];
    const s = new KeyScheduler([K[0]], {
      admit: async () => (paused-- > 0 ? { ok: false, waitMs: 30_000, reason: 'battery 10%', avoid: [] } : { ok: true, waitMs: 0, avoid: [] }),
      sleep: async ms => { sleeps.push(ms); }, maxWaitMs: 60_000,
    });
    const lease = await s.acquire(1000);
    expect(lease.key).toBe(K[0]);
    expect(sleeps.length).toBe(2);
  });
  it('leaves the avoided (voice) key alone', async () => {
    const s = new KeyScheduler([K[0], K[1]], { admit: async () => ({ ok: true, waitMs: 0, avoid: [K[0]] }), perKey: 2 });
    const a = await s.acquire(100); const b = await s.acquire(100);
    expect([a.key, b.key]).toEqual([K[1], K[1]]);
  });
});
