import { PAUSED_KEY, isPaused, pausedGuard, registerPauseSync, setPaused, type YtKV } from '../src/lib/ytStudio/ytGuard';

const memKv = (): YtKV & { map: Map<string, string> } => {
  const map = new Map<string, string>();
  return { map, get: async k => (map.has(k) ? (map.get(k) as string) : null), set: async (k, v) => { map.set(k, v); } };
};
const quiet = () => {};

describe('YouTube kill-switch', () => {
  afterEach(() => registerPauseSync(null));

  test('not paused by default (flag missing)', async () => {
    expect(await isPaused(memKv(), quiet)).toBe(false);
  });

  test('uses the exact AsyncStorage key sovereign_paused', async () => {
    const kv = memKv();
    await setPaused(true, kv, quiet);
    expect(kv.map.get(PAUSED_KEY)).toBe('true');
    expect(PAUSED_KEY).toBe('sovereign_paused');
  });

  test('only the string "true" pauses', async () => {
    const kv = memKv();
    kv.map.set(PAUSED_KEY, 'yes');
    expect(await isPaused(kv, quiet)).toBe(false);
    await setPaused(true, kv, quiet);
    expect(await isPaused(kv, quiet)).toBe(true);
    await setPaused(false, kv, quiet);
    expect(await isPaused(kv, quiet)).toBe(false);
  });

  test('unreadable flag fails closed (treated as paused)', async () => {
    const broken: YtKV = { get: async () => { throw new Error('boom'); }, set: async () => {} };
    expect(await isPaused(broken, quiet)).toBe(true);
  });

  test('pausedGuard logs the [JarvisYT] skip line', async () => {
    const kv = memKv();
    await setPaused(true, kv, quiet);
    const lines: string[] = [];
    expect(await pausedGuard('topic scout', kv, l => lines.push(l))).toBe(true);
    expect(lines[0]).toBe('[JarvisYT] paused, skipping topic scout');
    await setPaused(false, kv, quiet);
    expect(await pausedGuard('topic scout', kv, quiet)).toBe(false);
  });

  test('remote sync hook is called; its failure never breaks the local flag', async () => {
    const kv = memKv();
    const seen: boolean[] = [];
    registerPauseSync(async p => { seen.push(p); });
    expect((await setPaused(true, kv, quiet)).remote).toBe('synced');
    expect(seen).toEqual([true]);
    registerPauseSync(async () => { throw new Error('403'); });
    const r = await setPaused(false, kv, quiet);
    expect(r.ok).toBe(true);
    expect(r.remote).toBe('failed');
    expect(kv.map.get(PAUSED_KEY)).toBe('false');
  });
});
