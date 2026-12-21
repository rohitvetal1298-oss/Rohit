jest.mock('react-native', () => ({ Platform: { OS: 'android' }, NativeModules: {}, DeviceEventEmitter: { addListener: () => ({ remove: () => {} }) } }));

import {
  cleanVisibleText, extractDocLinks, fingerprint, compareFingerprint, isApprovedRefreshUrl, isDue, addWatcher, loadWatchers,
  removeWatcher, runDueWatchers, changeMessage, MIN_INTERVAL_MIN, saveWatchers,
} from '../src/lib/webWatchers';

const page = (extra = '', notice = 'Notice 1') => `<html><head><style>.a{}</style><script>var t=Date.now()</script></head>
<body><nav>Home</nav><h1>UPSC</h1><p>${notice} &amp; more</p>
<a href="/docs/notice1.pdf">n1</a><a href="https://cdn.test/a.PDF?x=1">a</a><a href="/about">about</a>${extra}</body></html>`;

const settings: any = { toolsTelegram: true, telegramAllowSend: true, webAgentApprovedUrls: 'upsc.gov.in\nhttps://keys.test/renew' };

describe('fingerprint helpers', () => {
  it('keeps only visible text', () => {
    const t = cleanVisibleText(page());
    expect(t).toContain('Notice 1 & more');
    expect(t).not.toContain('Date.now');
    expect(t).not.toContain('.a{}');
  });
  it('extracts absolute, sorted document links only', () => {
    expect(extractDocLinks(page(), 'https://upsc.gov.in/x')).toEqual(['https://cdn.test/a.PDF?x=1', 'https://upsc.gov.in/docs/notice1.pdf']);
  });
  it('same page = same hash; new text or new pdf = different', () => {
    const a = fingerprint(page(), 'https://u.test/');
    expect(fingerprint(page(), 'https://u.test/').hash).toBe(a.hash);
    expect(a.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(fingerprint(page('', 'Notice 2'), 'https://u.test/').hash).not.toBe(a.hash);
    const withPdf = fingerprint(page('<a href="/new.pdf">x</a>'), 'https://u.test/');
    expect(withPdf.hash).not.toBe(a.hash);
    expect(compareFingerprint({ lastHash: a.hash, lastLinks: a.links }, withPdf).newLinks).toEqual(['https://u.test/new.pdf']);
  });
  it('first check is a baseline and never alerts', () => {
    const o = compareFingerprint({ lastHash: '', lastLinks: [] }, fingerprint(page(), 'https://u.test/'));
    expect(o.baseline).toBe(true); expect(o.changed).toBe(false);
  });
  it('auto-refresh only for approved urls', () => {
    expect(isApprovedRefreshUrl(settings, 'https://www.upsc.gov.in/page')).toBe(true);
    expect(isApprovedRefreshUrl(settings, 'https://keys.test/renew?id=1')).toBe(true);
    expect(isApprovedRefreshUrl(settings, 'https://keys.test/other')).toBe(false);
    expect(isApprovedRefreshUrl({ webAgentApprovedUrls: '' } as any, 'https://upsc.gov.in/')).toBe(false);
  });
  it('is due after its interval', () => {
    expect(isDue({ lastCheckedAt: 0, intervalMin: 60 } as any, 1)).toBe(true);
    expect(isDue({ lastCheckedAt: 1000, intervalMin: 60 } as any, 1000 + 59 * 60000)).toBe(false);
    expect(isDue({ lastCheckedAt: 1000, intervalMin: 60 } as any, 1000 + 60 * 60000)).toBe(true);
  });
});

describe('watchers store + run', () => {
  beforeEach(async () => { await saveWatchers([]); });

  it('adds (min interval, no duplicates, public urls only) and removes', async () => {
    const w = await addWatcher({ url: 'https://upsc.gov.in/', label: 'UPSC', intervalMin: 5 });
    expect(w.intervalMin).toBe(MIN_INTERVAL_MIN);
    expect((await addWatcher({ url: 'https://upsc.gov.in/' })).id).toBe(w.id);
    await expect(addWatcher({ url: 'http://192.168.1.5/' })).rejects.toThrow();
    expect(await loadWatchers()).toHaveLength(1);
    expect((await removeWatcher('upsc'))?.id).toBe(w.id);
    expect(await loadWatchers()).toHaveLength(0);
  });

  it('baseline, then no change, then a new PDF alerts by notification AND Telegram', async () => {
    await addWatcher({ url: 'https://upsc.gov.in/', label: 'UPSC', intervalMin: 30 });
    let html = page();
    let now = 1_000_000;
    const notify = jest.fn(async () => true); const telegram = jest.fn(async () => true);
    const deps = { fetchHtml: async () => html, notify, telegram, refresh: async () => '', now: () => now, log: () => {} };

    expect((await runDueWatchers(settings, { deps })).changed).toBe(0);          // baseline
    expect(notify).not.toHaveBeenCalled();
    now += 31 * 60000;
    expect((await runDueWatchers(settings, { deps })).changed).toBe(0);          // same page
    expect(notify).not.toHaveBeenCalled();
    now += 31 * 60000; html = page('<a href="/docs/result.pdf">r</a>', 'Result declared');
    const r = await runDueWatchers(settings, { deps });
    expect(r.changed).toBe(1);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(telegram).toHaveBeenCalledTimes(1);
    const text = (telegram.mock.calls[0] as any[])[1];
    expect(text).toContain('result.pdf');
    expect(text).toContain('UPSC');
    now += 5 * 60000;                                                             // not due yet
    expect((await runDueWatchers(settings, { deps })).checked).toBe(0);
  });

  it('a failing fetch is recorded, not thrown', async () => {
    await addWatcher({ url: 'https://upsc.gov.in/' });
    const r = await runDueWatchers(settings, { deps: { fetchHtml: async () => { throw new Error('HTTP 503'); }, notify: async () => true, telegram: async () => false, now: () => 5, log: () => {} } });
    expect(r.errors).toBe(1);
    expect((await loadWatchers())[0].lastError).toContain('503');
  });

  it('auto-refresh runs only on approved urls', async () => {
    await addWatcher({ url: 'https://keys.test/renew', label: 'Key', intervalMin: 30, refreshGoal: 'get the new key', refreshTarget: 'KEY' });
    await addWatcher({ url: 'https://other.test/', label: 'Other', intervalMin: 30, refreshGoal: 'get key' });
    const bodies: Record<string, string> = { 'https://keys.test/renew': 'v1', 'https://other.test/': 'v1' };
    const refresh = jest.fn(async () => 'SUCCESS: new key');
    const notify = jest.fn(async () => true);
    let now = 1;
    const deps = { fetchHtml: async (u: string) => `<p>${bodies[u]}</p>`, notify, telegram: async () => false, refresh, now: () => now, log: () => {} };
    await runDueWatchers(settings, { deps });
    now += 31 * 60000; bodies['https://keys.test/renew'] = 'v2'; bodies['https://other.test/'] = 'v2';
    await runDueWatchers(settings, { deps });
    expect(refresh).toHaveBeenCalledTimes(1);
    expect((refresh.mock.calls[0] as any[])[1].url).toBe('https://keys.test/renew');
    const msgs = notify.mock.calls.map((c: any[]) => c[1]).join('\n');
    expect(msgs).toContain('Auto-refresh result');
    expect(msgs).toContain('Auto-refresh skipped');
  });

  it('changeMessage names new files', () => {
    const msg = changeMessage({ label: 'UPSC', url: 'https://u.test/' } as any, { newLinks: ['https://u.test/a%20b.pdf'] } as any);
    expect(msg).toContain('a b.pdf');
  });
});
