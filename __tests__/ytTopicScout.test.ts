import {
  USED_TOPICS_KEY, groundingFromSummary, loadUsedFingerprints, markTopicUsed, mergeUsedFingerprints, normalizeForFingerprint,
  paradoxScore, parseOnThisDay, parseSuggest, parseTrendsRss, scoutTopics, topicFingerprint,
} from '../src/lib/ytStudio/topicScout';
import { setPaused, type YtKV } from '../src/lib/ytStudio/ytGuard';

const memKv = (): YtKV & { map: Map<string, string> } => {
  const map = new Map<string, string>();
  return { map, get: async k => (map.has(k) ? (map.get(k) as string) : null), set: async (k, v) => { map.set(k, v); } };
};
const quiet = () => {};
const LONG = 'The general ordered every city gate opened and sat on the wall playing a lute while an enemy army of one hundred and fifty thousand approached; the commander feared an ambush and retreated, a bizarre bluff that worked.';

/** Fake network: first matching URL fragment wins; unknown URLs fail (res.ok = false). */
const fakeFetch = (routes: Array<[string, any]>, counter?: { n: number }) => async (url: string) => {
  if (counter) counter.n++;
  for (const [frag, body] of routes) {
    if (url.includes(frag)) {
      return { ok: true, json: async () => body, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) };
    }
  }
  return { ok: false, json: async () => null, text: async () => '' };
};

describe('fingerprint + used topics', () => {
  test('stable across case/spacing/punctuation, different for different stories', () => {
    expect(topicFingerprint('Zhuge Liang', 'Chinese strategist')).toBe(topicFingerprint('  zhuge-liang ', 'chinese strategist!'));
    expect(topicFingerprint('Zhuge Liang', 'a')).not.toBe(topicFingerprint('Hannibal', 'a'));
    expect(topicFingerprint('x', 'y')).toMatch(/^[a-f0-9]{64}$/);
  });

  test('Devanagari survives normalisation', () => {
    expect(normalizeForFingerprint('  \u0930\u093e\u091c\u093e  \u092d\u094b\u091c ')).toBe('\u0930\u093e\u091c\u093e\u092d\u094b\u091c');
  });

  test('markTopicUsed persists, dedupes and ignores junk', async () => {
    const kv = memKv();
    const fp = topicFingerprint('A', 'b');
    expect(await markTopicUsed(fp, kv)).toBe(true);
    await markTopicUsed(fp, kv);
    expect(await loadUsedFingerprints(kv)).toEqual([fp]);
    expect(mergeUsedFingerprints([fp, 'nothex'], [fp])).toEqual([fp]);
    expect(kv.map.has(USED_TOPICS_KEY)).toBe(true);
  });
});

describe('paradox heuristic + parsers', () => {
  test('figure + odd marker scores 2+, plain text scores 0', () => {
    expect(paradoxScore('The general opened the gates, a bizarre decision')).toBeGreaterThanOrEqual(2);
    expect(paradoxScore('\u0938\u0947\u0928\u093e\u092a\u0924\u093f \u0928\u0947 \u0905\u091c\u0940\u092c \u091a\u093e\u0932 \u091a\u0932\u0940')).toBeGreaterThanOrEqual(2);
    expect(paradoxScore('Best pasta recipe for dinner')).toBe(0);
    expect(paradoxScore('')).toBe(0);
  });

  test('parseTrendsRss / parseSuggest / parseOnThisDay', () => {
    expect(parseTrendsRss('<rss><channel><title>x</title><item><title><![CDATA[Alpha]]></title></item><item><title>Beta</title></item></channel></rss>')).toEqual(['Alpha', 'Beta']);
    expect(parseSuggest(['q', ['a', ' b ', '']])).toEqual(['a', 'b']);
    expect(parseSuggest('nope')).toEqual([]);
    const otd = parseOnThisDay({ events: [{ text: 't', pages: [{ titles: { normalized: 'Page' }, extract: 'e', description: 'd' }] }, { text: 'no pages' }] });
    expect(otd).toHaveLength(1);
    expect(otd[0].page.title).toBe('Page');
  });

  test('groundingFromSummary rejects disambiguation and short extracts', () => {
    expect(groundingFromSummary({ type: 'disambiguation', title: 'X', extract: LONG }, 'en')).toBeNull();
    expect(groundingFromSummary({ title: 'X', extract: 'short' }, 'en')).toBeNull();
    expect(groundingFromSummary(null, 'en')).toBeNull();
    expect(groundingFromSummary({ title: 'X', extract: LONG, description: 'd' }, 'en')?.title).toBe('X');
  });
});

describe('scoutTopics', () => {
  const summaryRoute = (title: string, extract: string, description = 'Chinese strategist') =>
    ['/page/summary/', { type: 'standard', title, extract, description, content_urls: { desktop: { page: 'https://en.wikipedia.org/wiki/x' } } }] as [string, any];

  test('paused: zero network calls', async () => {
    const kv = memKv();
    await setPaused(true, kv, quiet);
    const counter = { n: 0 };
    const r = await scoutTopics({ kv, fetchImpl: fakeFetch([], counter), log: quiet });
    expect(r.paused).toBe(true);
    expect(r.candidates).toHaveLength(0);
    expect(counter.n).toBe(0);
  });

  test('grounded paradox story passes, carries its extract and a fingerprint', async () => {
    const kv = memKv();
    const f = fakeFetch([
      ['suggestqueries', ['q', ['why did the general open the gates']]],
      ['action=opensearch', ['q', ['Empty Fort Strategy']]],
      summaryRoute('Empty Fort Strategy', LONG),
    ]);
    const r = await scoutTopics({ kv, fetchImpl: f, log: quiet });
    expect(r.candidates).toHaveLength(1);
    expect(r.candidates[0].title).toBe('Empty Fort Strategy');
    expect(r.candidates[0].grounding.extract).toBe(LONG);
    expect(r.candidates[0].fingerprint).toMatch(/^[a-f0-9]{64}$/);
  });

  test('no Wikipedia grounding means rejected', async () => {
    const kv = memKv();
    const f = fakeFetch([['suggestqueries', ['q', ['why did the general open the gates']]], ['action=opensearch', ['q', []]]]);
    const r = await scoutTopics({ kv, fetchImpl: f, log: quiet });
    expect(r.candidates).toHaveLength(0);
    expect(r.rejected.noGrounding).toBeGreaterThan(0);
  });

  test('a story already used is never returned again', async () => {
    const kv = memKv();
    await markTopicUsed(topicFingerprint('Empty Fort Strategy', 'Chinese strategist'), kv);
    const f = fakeFetch([
      ['suggestqueries', ['q', ['why did the general open the gates']]],
      ['action=opensearch', ['q', ['Empty Fort Strategy']]],
      summaryRoute('Empty Fort Strategy', LONG),
    ]);
    const r = await scoutTopics({ kv, fetchImpl: f, log: quiet });
    expect(r.candidates).toHaveLength(0);
    expect(r.rejected.duplicate).toBeGreaterThan(0);
  });

  test('the same story surfacing twice in one run is returned once', async () => {
    const kv = memKv();
    const f = fakeFetch([
      ['suggestqueries', ['q', ['why did the general open the gates', 'general opened the gates bizarre trick']]],
      ['action=opensearch', ['q', ['Empty Fort Strategy']]],
      summaryRoute('Empty Fort Strategy', LONG),
    ]);
    const r = await scoutTopics({ kv, fetchImpl: f, log: quiet });
    expect(r.candidates.filter(c => c.title === 'Empty Fort Strategy')).toHaveLength(1);
  });

  test('all sources failing returns an empty, non-throwing result', async () => {
    const r = await scoutTopics({ kv: memKv(), fetchImpl: fakeFetch([]), log: quiet });
    expect(r.paused).toBe(false);
    expect(r.candidates).toHaveLength(0);
  });
});
