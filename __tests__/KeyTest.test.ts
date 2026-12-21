import { classify, maskKey, summarize, testAllKeys, testKey } from '../src/lib/keyTest';

type Reply = { status: number; body?: string };
/** fake endpoint: decides by key and URL */
const endpoint = (rules: Record<string, { models: Reply; chat: Reply }>) => async (url: string, init: any) => {
  const key = String(init?.headers?.Authorization ?? '').replace('Bearer ', '');
  const r = rules[key][url.endsWith('/models') ? 'models' : 'chat'];
  return { ok: r.status < 300, status: r.status, text: async () => r.body ?? '' };
};

const GOOD = 'AIzaGoodKey000001';
const BAD = 'AIzaWrongKey00002';
const FULL = 'AIzaSpentKey00003';
const rules = {
  [GOOD]: { models: { status: 200 }, chat: { status: 200 } },
  [BAD]: { models: { status: 400, body: '{"error":{"message":"API key not valid. Please pass a valid API key."}}' }, chat: { status: 400 } },
  [FULL]: {
    models: { status: 200 },
    chat: { status: 429, body: 'RESOURCE_EXHAUSTED: quota exceeded. Please retry in 41.5s' },
  },
};

describe('key test', () => {
  test('classify', () => {
    expect(classify(200, '').state).toBe('ok');
    expect(classify(401, '').state).toBe('bad');
    expect(classify(400, 'API_KEY_INVALID').state).toBe('bad');
    expect(classify(400, 'model not found').state).toBe('error');
    expect(classify(429, 'x').state).toBe('limited');
    expect(classify(429, 'quota per day exceeded').detail).toContain('Daily');
  });

  test('every key gets its own verdict', async () => {
    const res = await testAllKeys('https://x/v1/', [GOOD, BAD, FULL], 'm', { fetchImpl: endpoint(rules) as any });
    expect(res.map(r => r.state)).toEqual(['ok', 'bad', 'limited']);
    expect(res[2].detail).toContain('retry in 41s');
  });

  test('a wrong key is caught before the chat call is spent', async () => {
    let chatCalls = 0;
    const f = async (url: string, init: any) => {
      if (!url.endsWith('/models')) chatCalls++;
      return endpoint(rules)(url, init);
    };
    const r = await testKey('https://x/v1', BAD, 'm', { fetchImpl: f as any });
    expect(r.state).toBe('bad');
    expect(chatCalls).toBe(0);
  });

  test('a model the endpoint refuses does not make the key look wrong', async () => {
    const f = endpoint({ [GOOD]: { models: { status: 200 }, chat: { status: 404, body: 'model not found' } } });
    const r = await testKey('https://x/v1', GOOD, 'nope', { fetchImpl: f as any });
    expect(r.state).toBe('ok');
  });

  test('network failure is an error, not a wrong key', async () => {
    const f = async () => { throw new Error('offline'); };
    expect((await testKey('https://x', GOOD, 'm', { fetchImpl: f as any })).state).toBe('error');
  });

  test('summary names the broken key without printing it in full', async () => {
    const res = await testAllKeys('https://x', [GOOD, BAD, FULL], 'm', { fetchImpl: endpoint(rules) as any });
    const s = summarize(res);
    expect(s.problems).toBe(2);
    expect(s.title).toContain('2 of 3');
    expect(s.body).toContain('Key 2');
    expect(s.body).toContain(maskKey(BAD));
    expect(s.body).not.toContain(BAD);
  });
});
