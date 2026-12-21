/**
 * Live check of every API key in the rotation.
 *
 * Each key is tried on its own, in parallel, with two cheap calls:
 *   1. GET  {base}/models                 → is the key accepted at all?
 *   2. POST {base}/chat/completions       → does it still have quota right now?
 *      (1 token, so the test costs nothing noticeable)
 * Nothing here touches chats, memory or settings — it only reads.
 */

export type KeyState = 'ok' | 'bad' | 'limited' | 'error';

export interface KeyResult {
  key: string;
  state: KeyState;
  /** short human text, shown next to the key */
  detail: string;
  /** raw server text, used to learn the retry time */
  raw: string;
  ms: number;
}

type Fetch = (url: string, init?: any) => Promise<{ ok: boolean; status: number; text: () => Promise<string> }>;

const trimBase = (u: string) => u.replace(/\/+$/, '');

/** "AIza…x9Qk" — enough to recognise a key, never enough to use it. */
export const maskKey = (k: string) => (k.length <= 10 ? '••••' : `${k.slice(0, 4)}…${k.slice(-4)}`);

const BAD_KEY = /API key not valid|API_KEY_INVALID|invalid[_ ]?api[_ ]?key|incorrect api key|unauthori[sz]ed|invalid.*(key|token)|key.*(expired|revoked|disabled)|permission.?denied/i;

const retryHint = (raw: string): string => {
  const m = raw.match(/retry in ((?:\d+h)?(?:\d+m)?[\d.]*s?)/i);
  return m && m[1] ? ` · retry in ${m[1].replace(/\.\d+/, '')}` : '';
};

/** Turn one HTTP answer into a verdict. */
export function classify(status: number, raw: string): { state: KeyState; detail: string } {
  if (status >= 200 && status < 300) return { state: 'ok', detail: 'Working' };
  if (status === 401 || status === 403 || (status === 400 && BAD_KEY.test(raw))) {
    return { state: 'bad', detail: 'Wrong, expired or disabled key' };
  }
  if (status === 429 || /RESOURCE_EXHAUSTED|quota|rate.?limit/i.test(raw)) {
    const daily = /per ?day|daily|PerDay/i.test(raw);
    return {
      state: 'limited',
      detail: `${daily ? 'Daily quota used' : 'Limit reached'}${retryHint(raw)}`,
    };
  }
  return { state: 'error', detail: `HTTP ${status}` };
}

const withTimeout = async <T,>(p: (signal: any) => Promise<T>, ms: number): Promise<T> => {
  const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const t = setTimeout(() => ctl?.abort(), ms);
  try {
    return await p(ctl?.signal);
  } finally {
    clearTimeout(t);
  }
};

export async function testKey(
  baseUrl: string,
  key: string,
  model: string,
  opts: { fetchImpl?: Fetch; chat?: boolean; timeoutMs?: number } = {},
): Promise<KeyResult> {
  const f: Fetch = opts.fetchImpl ?? ((u, i) => fetch(u, i) as any);
  const timeoutMs = opts.timeoutMs ?? 15000;
  const base = trimBase(baseUrl);
  const t0 = Date.now();
  const done = (state: KeyState, detail: string, raw = ''): KeyResult => ({
    key,
    state,
    detail,
    raw,
    ms: Date.now() - t0,
  });

  try {
    const headers = { Authorization: `Bearer ${key}` };

    // 1) is the key accepted at all?
    const m = await withTimeout(
      async signal => f(`${base}/models`, { headers, signal }),
      timeoutMs,
    );
    const mText = m.ok ? '' : await m.text().catch(() => '');
    if (!m.ok) {
      const v = classify(m.status, mText);
      if (v.state === 'bad' || v.state === 'limited') return done(v.state, v.detail, mText);
      // 404/405 etc.: this endpoint may simply not list models — the chat call decides
    }
    if (opts.chat === false) return m.ok ? done('ok', 'Key accepted') : done('error', `HTTP ${m.status}`, mText);

    // 2) does it have quota right now?
    const c = await withTimeout(
      async signal =>
        f(`${base}/chat/completions`, {
          method: 'POST',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model,
            messages: [{ role: 'user', content: 'ping' }],
            max_tokens: 1,
            stream: false,
          }),
          signal,
        }),
      timeoutMs,
    );
    const cText = c.ok ? '' : await c.text().catch(() => '');
    const v = classify(c.status, cText);
    if (v.state !== 'error') return done(v.state, v.detail, cText);

    // Key is fine but this particular model/endpoint refused the 1-token probe
    // (unknown model, bad request, 5xx). Do not call the key wrong for that.
    if (m.ok) return done('ok', `Key accepted (model check: HTTP ${c.status})`, cText);
    return done('error', v.detail, cText);
  } catch (e: any) {
    const aborted = e?.name === 'AbortError';
    return done('error', aborted ? 'Timed out — no answer' : 'No connection to the endpoint');
  }
}

export const testAllKeys = (
  baseUrl: string,
  keys: string[],
  model: string,
  opts: Parameters<typeof testKey>[3] = {},
): Promise<KeyResult[]> => Promise.all(keys.map(k => testKey(baseUrl, k, model, opts)));

/** One-glance text for the alert after "Test connection". */
export function summarize(results: KeyResult[]): { title: string; body: string; problems: number } {
  const icon: Record<KeyState, string> = { ok: '✅', bad: '❌', limited: '⏳', error: '⚠️' };
  const good = results.filter(r => r.state === 'ok').length;
  const lines = results.map(
    (r, i) => `${icon[r.state]} Key ${i + 1} (${maskKey(r.key)}) — ${r.detail}`,
  );
  const problems = results.length - good;
  return {
    title: problems ? `${problems} of ${results.length} keys need attention` : 'All keys working',
    body: `${good} of ${results.length} working\n\n${lines.join('\n')}`,
    problems,
  };
}
