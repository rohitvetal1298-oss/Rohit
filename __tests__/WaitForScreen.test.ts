import { waitForScreen } from '../src/lib/waitForScreen';

/** A fake clock so the tests do not really wait. */
function clock() {
  let t = 0;
  return { now: () => t, sleep: async (ms: number) => { t += ms; } };
}

const snap = (digest: string, extra: any = {}) => ({ digest, envelope: { data: { digest, ...extra } } });

test('returns once a streaming reply stops changing', async () => {
  const c = clock();
  const digests = ['a', 'b', 'c', 'd', 'd', 'd', 'd', 'd', 'd'];
  let i = 0;
  const r = await waitForScreen(async () => snap(digests[Math.min(i++, digests.length - 1)]), {
    ...c, stableMs: 1500, pollMs: 500, timeoutMs: 30000,
  });
  expect(r.reason).toBe('stable');
  expect(r.changed).toBe(true);
});

test('an unchanged screen is not trusted until the grace period passes', async () => {
  const c = clock();
  const r = await waitForScreen(async () => snap('same'), {
    ...c, stableMs: 1500, pollMs: 500, noChangeGraceMs: 4000, timeoutMs: 30000,
  });
  expect(r.reason).toBe('stable');
  expect(r.waitedMs).toBeGreaterThanOrEqual(4000);
  expect(r.changed).toBe(false);
});

test('gives up at the timeout while the screen keeps changing', async () => {
  const c = clock();
  let n = 0;
  const r = await waitForScreen(async () => snap(`d${n++}`), { ...c, stableMs: 1500, pollMs: 500, timeoutMs: 5000 });
  expect(r.reason).toBe('timeout');
});

test('returns as soon as the wanted text appears', async () => {
  const c = clock();
  let n = 0;
  const r = await waitForScreen(
    async () => snap(`d${n}`, { text: n++ >= 3 ? 'Here is the Answer' : 'thinking' }),
    { ...c, pollMs: 500, timeoutMs: 30000, containsText: 'answer' },
  );
  expect(r.reason).toBe('text');
});
