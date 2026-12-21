import {
  keyPoolRetryAfterMs,
  markLimited,
  pickKey,
  resetKeyPool,
} from '../src/lib/keyPool';

const KEY_A = 'AIzaTestKey000001';
const KEY_B = 'AIzaTestKey000002';
const MODEL = 'gemini-live-test';

describe('Live key-pool availability', () => {
  beforeEach(async () => {
    await resetKeyPool();
  });

  test('rotates immediately to the next available key after a 429', async () => {
    await markLimited(MODEL, KEY_A, 429, 'RESOURCE_EXHAUSTED');
    const selected = await pickKey([KEY_A, KEY_B], MODEL, new Set([KEY_A]));
    expect(selected).toBe(KEY_B);
  });

  test('reports zero wait while any key is ready', async () => {
    await markLimited(MODEL, KEY_A, 429, 'RESOURCE_EXHAUSTED');
    expect(await keyPoolRetryAfterMs([KEY_A, KEY_B], MODEL)).toBe(0);
  });

  test('reports the earliest cooldown when every key is limited', async () => {
    await markLimited(MODEL, KEY_A, 429, 'retry in 30s');
    await markLimited(MODEL, KEY_B, 429, 'retry in 12s');
    const wait = await keyPoolRetryAfterMs([KEY_A, KEY_B], MODEL);
    expect(wait).toBeGreaterThan(0);
    expect(wait).toBeLessThanOrEqual(12_000);
  });

  test('returns null when no API keys are configured', async () => {
    expect(await keyPoolRetryAfterMs([], MODEL)).toBeNull();
  });
});
