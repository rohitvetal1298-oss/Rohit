import { DownloadedFile, HandoffHands, looksLikeWall, parseStat, runNativeHandoff, isFinishedDownload } from '../src/lib/nativeHandoff';
import { expectedTypeFromGoal } from '../src/lib/missionRuntime';

const file = (name: string, size = 1000, mtimeMs = Date.now() + 1000): DownloadedFile => ({ name, sizeBytes: size, mtimeMs, path: `/sdcard/Download/${name}` });

function hands(over: Partial<HandoffHands> = {}, calls: string[] = []): HandoffHands {
  return {
    ready: async () => ({ ok: true }),
    openUrl: async u => { calls.push(`open ${u}`); return true; },
    readScreen: async () => ({ pkg: 'com.android.chrome', text: '' }),
    tapText: async l => { calls.push(`tap ${l}`); return false; },
    newestDownload: async () => null,
    returnToApp: async () => { calls.push('return'); },
    sleep: async () => {},
    now: () => 1000,
    ...over,
  };
}

describe('native handoff', () => {
  it('opens the real browser, taps Download, picks up the new PDF and returns focus', async () => {
    const calls: string[] = [];
    let polls = 0;
    const o = await runNativeHandoff({ url: 'https://x.gov/n', goal: 'get notification pdf', expectedType: 'pdf' }, hands({
      tapText: async l => { calls.push(`tap ${l}`); return l === 'Download'; },
      newestDownload: async () => (++polls >= 2 ? file('notice.pdf') : null),
    }, calls));
    expect(o).toMatchObject({ status: 'success', name: 'notice.pdf', path: '/sdcard/Download/notice.pdf' });
    expect(calls[0]).toBe('open https://x.gov/n');
    expect(calls).toContain('tap Download');
    expect(calls[calls.length - 1]).toBe('return');
  });

  it('never installs an APK: it reports name, exact size and source URL for confirmation', async () => {
    const o = await runNativeHandoff({ url: 'https://x.com/app', goal: 'get apk', expectedType: 'apk' }, hands({ newestDownload: async () => file('app.apk', 5242880) }));
    expect(o.status).toBe('needs_apk');
    expect(o.name).toBe('app.apk');
    expect(o.sizeText).toContain('5242880 bytes');
    expect(o.sourceUrl).toBe('https://x.com/app');
  });

  it('pauses for the human on a CAPTCHA / login wall and does not tap anything', async () => {
    const calls: string[] = [];
    const o = await runNativeHandoff({ url: 'https://x', goal: 'g', expectedType: 'pdf' }, hands({
      readScreen: async () => ({ pkg: 'c', text: 'Just a moment... Verify you are human' }),
    }, calls));
    expect(o.status).toBe('needs_user');
    expect(calls.filter(c => c.startsWith('tap'))).toHaveLength(0);
    expect(calls).toContain('return');
  });

  it('reads page text when text is expected', async () => {
    const o = await runNativeHandoff({ url: 'https://x', goal: 'last date', expectedType: 'text' }, hands({ readScreen: async () => ({ pkg: 'c', text: 'Last date is 30 Jan 2027. '.repeat(10) }) }));
    expect(o.status).toBe('success');
    expect(o.text).toContain('30 Jan 2027');
  });

  it('asks for Action Mode instead of failing silently, and still has nothing to return focus from', async () => {
    const calls: string[] = [];
    const o = await runNativeHandoff({ url: 'https://x', goal: 'g' }, hands({ ready: async () => ({ ok: false, reason: 'off' }) }, calls));
    expect(o).toMatchObject({ status: 'needs_user', reason: 'off' });
    expect(calls).toEqual([]);
  });

  it('fails honestly when no file appears, and returns focus even if a hand throws', async () => {
    const calls: string[] = [];
    const none = await runNativeHandoff({ url: 'https://x', goal: 'g', expectedType: 'pdf' }, hands({}, calls), { rounds: 2 });
    expect(none.status).toBe('failed');
    const boom = await runNativeHandoff({ url: 'https://x', goal: 'g', expectedType: 'pdf' }, hands({ readScreen: async () => { throw new Error('boom'); } }, calls));
    expect(boom).toMatchObject({ status: 'failed', error: 'boom' });
    expect(calls.filter(c => c === 'return')).toHaveLength(2);
  });

  it('rejects an empty download and ignores unfinished ones', async () => {
    const o = await runNativeHandoff({ url: 'https://x', goal: 'g', expectedType: 'pdf' }, hands({ newestDownload: async () => file('a.pdf', 0) }));
    expect(o.status).toBe('failed');
    expect(isFinishedDownload('a.pdf.crdownload')).toBe(false);
    expect(isFinishedDownload('.pending-123-a.pdf')).toBe(false);
    expect(isFinishedDownload('a.pdf')).toBe(true);
  });

  it('only taps download-style labels (never Install / Pay / Delete)', async () => {
    const calls: string[] = [];
    await runNativeHandoff({ url: 'https://x', goal: 'g', expectedType: 'file' }, hands({}, calls), { rounds: 1 });
    const taps = calls.filter(c => c.startsWith('tap ')).map(c => c.slice(4));
    expect(taps.length).toBeGreaterThan(0);
    expect(taps.every(t => /download|save|view pdf|डाउनलोड/i.test(t))).toBe(true);
  });

  it('parses stat output and detects walls; guesses the expected type from the goal', () => {
    expect(parseStat('12345 1700000000 my file.pdf', '/d')[0]).toEqual({ sizeBytes: 12345, mtimeMs: 1700000000000, name: 'my file.pdf', path: '/d/my file.pdf' });
    expect(looksLikeWall('Checking your browser before accessing')).toBe(true);
    expect(looksLikeWall('Admit card download')).toBe(false);
    expect(expectedTypeFromGoal('UPSC notification pdf nikalo')).toBe('pdf');
    expect(expectedTypeFromGoal('is app ka apk do')).toBe('apk');
    expect(expectedTypeFromGoal('last date kya hai')).toBe('text');
  });
});

describe('mission graph: blocked web agent -> native handoff', () => {
  const { MissionEngine } = require('../src/lib/missionDag');
  const { buildUrlMission, formatMissionResult } = require('../src/lib/missionRuntime');
  const store = () => { const m = new Map<string, string>(); return { get: async (k: string) => m.get(k) ?? null, set: async (k: string, v: string) => { m.set(k, v); }, remove: async (k: string) => { m.delete(k); } }; };
  const hooksWith = (native: any) => ({
    probe: async (u: string) => ({ finalUrl: u, contentType: 'text/html', contentLength: 0, status: 200, isFile: false, dead: false }),
    fetchUrl: async () => ({ status: 'blocked', reason: 'cloudflare bot wall' }),
    study: async () => 'summary', calendar: async () => 'cal', task: async () => 'task',
    nativeHandoff: async () => native, saveBookmark: async () => {},
  });
  const run = (native: any) => {
    const input = { url: 'https://x.org/n', goal: 'notification pdf do' };
    return new MissionEngine({ store: store() }).start({ kind: 'url_mission', goal: input.goal, source: 'tool', input, steps: buildUrlMission(hooksWith(native))(input) });
  };

  it('a native handoff file continues down the normal route', async () => {
    const cp = await run({ status: 'success', path: '/sdcard/Download/n.pdf', name: 'n.pdf', text: 'Notification. Last date: 20 March 2027' });
    expect(cp.status).toBe('done');
    expect(cp.stepStatus.fetchUrl).toBe('failed');
    expect(cp.stepStatus.shizukuFallback).toBe('done');
  });

  it('a CAPTCHA in the real browser pauses the mission for the human', async () => {
    const cp = await run({ status: 'needs_user', reason: 'verification showing' });
    expect(cp.status).toBe('paused');
  });

  it('an APK from the real browser reaches the confirmation gate and is never installed', async () => {
    const cp = await run({ status: 'needs_apk', name: 'a.apk', sizeText: '10 bytes (0.00 MB)', sourceUrl: 'https://x.org/a.apk', path: '/sdcard/Download/a.apk' });
    const text = formatMissionResult(cp);
    expect(text).toContain('NEEDS CONFIRMATION');
    expect(text).toContain('a.apk');
    expect(text).toMatch(/Never say it was installed/);
  });
});
