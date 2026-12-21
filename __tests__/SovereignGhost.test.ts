import { KV, MissionEngine } from '../src/lib/missionDag';
import { FILEHASH_KEY, FileFacts, FileGate, describeSavedApk, judgeFile, normalizeUrl, parseRecords } from '../src/lib/fileGate';
import { fileNameFromDisposition, interpretResponse, probeUrl } from '../src/lib/preflight';
import { MissionHooks, buildUrlMission, formatMissionResult } from '../src/lib/missionRuntime';
import { changedInPlace, changeMessage, compareFingerprint, fingerprint, runDueWatchers, saveWatchers, loadWatchers, refreshWatcherBaselines, Watcher } from '../src/lib/webWatchers';

const SHA_A = 'a'.repeat(64), SHA_B = 'b'.repeat(64);
const memKv = (): KV & { data: Map<string, string> } => {
  const data = new Map<string, string>();
  return { data, get: async k => (data.has(k) ? data.get(k)! : null), set: async (k, v) => { data.set(k, v); }, remove: async k => { data.delete(k); } };
};
const headers = (o: Record<string, string>) => ({ get: (k: string) => o[k.toLowerCase()] ?? null });
const good = (over: Partial<FileFacts> = {}): FileFacts => ({ exists: true, ok: true, reason: 'ok', sha256: SHA_A, sizeBytes: 5000, name: 'notice.pdf', ...over });

describe('pre-flight header recon', () => {
  it('catches a direct PDF download, final URL after redirect, size and file name without a WebView', () => {
    const r = interpretResponse('https://x.org/go', { status: 200, url: 'https://cdn.x.org/files/a%20b.pdf', headers: headers({ 'content-type': 'application/pdf', 'content-length': '123456' }) });
    expect(r).toMatchObject({ isFile: true, dead: false, redirected: true, contentLength: 123456, fileName: 'a b.pdf' });
  });
  it('flags a dead link and an HTML page pretending to be a file', () => {
    expect(interpretResponse('https://x.org/a.pdf', { status: 404, headers: headers({}) }).dead).toBe(true);
    const s = interpretResponse('https://x.org/a.apk', { status: 200, headers: headers({ 'content-type': 'text/html; charset=utf-8' }) });
    expect(s.isFile).toBe(false);
    expect(s.suspect).toMatch(/HTML page/);
  });
  it('reads Content-Disposition and the total size from a 1-byte ranged GET', () => {
    expect(fileNameFromDisposition('attachment; filename="admit card.pdf"')).toBe('admit card.pdf');
    const r = interpretResponse('https://x.org/d', { status: 206, headers: headers({ 'content-type': 'application/octet-stream', 'content-range': 'bytes 0-0/9000', 'content-length': '1', 'content-disposition': 'attachment; filename=a.zip' }) }, true);
    expect(r).toMatchObject({ isFile: true, contentLength: 9000, fileName: 'a.zip', viaGet: true });
  });
  it('falls back to a ranged GET when the server refuses HEAD, and never throws when offline', async () => {
    const seen: string[] = [];
    const r = await probeUrl('https://x.org/f.pdf', { fetchImpl: async (_u, init) => {
      seen.push(init.method);
      return init.method === 'HEAD' ? { status: 405, headers: headers({}) } : { status: 206, headers: headers({ 'content-type': 'application/pdf', 'content-range': 'bytes 0-0/777' }) };
    } });
    expect(seen).toEqual(['HEAD', 'GET']);
    expect(r).toMatchObject({ isFile: true, contentLength: 777 });
    const off = await probeUrl('https://x.org/f.pdf', { fetchImpl: async () => { throw new Error('offline'); } });
    expect(off).toMatchObject({ dead: false, status: 0, isFile: false });
  });
  it('reports an already-downloaded URL', async () => {
    const rec = { sha256: SHA_A, size: 10, sourceUrl: 'https://x.org/f.pdf', name: 'f.pdf', path: '/d/f.pdf', ts: 1 };
    const r = await probeUrl('https://x.org/f.pdf', { fetchImpl: async () => ({ status: 200, headers: headers({ 'content-type': 'application/pdf' }) }), knownUrl: async () => rec });
    expect(r.duplicateOf?.path).toBe('/d/f.pdf');
  });
});

describe('SHA-256 integrity + duplicate gate', () => {
  it('judges files: missing, empty, fake, truncated, ok', () => {
    expect(judgeFile(good({ exists: false })).ok).toBe(false);
    expect(judgeFile(good({ sizeBytes: 0 })).reason).toMatch(/empty/);
    expect(judgeFile(good({ ok: false, reason: 'file is really an HTML page' })).reason).toMatch(/HTML/);
    expect(judgeFile(good({ sizeBytes: 4000 }), 9000).reason).toMatch(/truncated/);
    expect(judgeFile(good(), 5000).ok).toBe(true);
  });
  it('normalises URLs like the native index', () => {
    expect(normalizeUrl('HTTPS://X.org:443/a/?b=2&a=1#frag')).toBe('https://x.org/a?a=1&b=2');
  });
  it('stores {sha256,size,sourceUrl} for a new file and skips the same content the second time', async () => {
    const kv = memKv(); const alive = new Set(['/d/one.pdf']);
    const gate = new FileGate({ kv, inspect: async (p, h) => (p === '/d/two.pdf' ? good({ name: 'two.pdf' }) : { ...good({ name: 'one.pdf' }), exists: alive.has(p), sha256: h ? SHA_A : '' }) });
    const first = await gate.check({ path: '/d/one.pdf', sourceUrl: 'https://x.org/one.pdf' });
    expect(first.verdict).toBe('new');
    await gate.commit({ path: '/d/one.pdf', sourceUrl: 'https://x.org/one.pdf', facts: first.facts! });
    const rec = parseRecords(kv.data.get(FILEHASH_KEY)!);
    expect(rec[0]).toMatchObject({ sha256: SHA_A, size: 5000, sourceUrl: 'https://x.org/one.pdf', path: '/d/one.pdf' });
    const second = await gate.check({ path: '/d/two.pdf', sourceUrl: 'https://mirror.org/two.pdf' });
    expect(second.verdict).toBe('duplicate');
    expect(second.duplicateOf?.path).toBe('/d/one.pdf');
    alive.delete('/d/one.pdf');                                   // the old copy was deleted: not a duplicate any more
    expect((await gate.check({ path: '/d/two.pdf', sourceUrl: 'x' })).verdict).toBe('new');
  });
  it('apk summary shows file name, exact size, source URL and SHA-256 and says NOT installed', () => {
    const t = describeSavedApk({ facts: good({ name: 'app.apk', sizeBytes: 5_000_000, isApk: true }), path: '/d/app.apk', sourceUrl: 'https://x.org/app.apk' });
    expect(t).toContain('app.apk'); expect(t).toContain('5,000,000 bytes'); expect(t).toContain('https://x.org/app.apk'); expect(t).toContain(SHA_A);
    expect(t).toMatch(/NOT been installed/);
    expect(describeSavedApk({ facts: good({ ok: false, reason: 'not a real APK' }), path: '/d/a.apk', sourceUrl: 'u' })).toMatch(/APK REJECTED/);
  });
});

describe('mission graph with the integrity gate', () => {
  const baseHooks = (over: Partial<MissionHooks> = {}): MissionHooks & { calls: string[] } => {
    const calls: string[] = [];
    return Object.assign({
      calls,
      probe: async (u: string) => ({ finalUrl: u, contentType: 'application/pdf', contentLength: 5000, status: 200, isFile: true, dead: false }),
      fetchUrl: async () => ({ status: 'success' as const, path: '/data/dl/f.pdf', text: '' }),
      study: async () => { calls.push('study'); return 'summary job 1'; },
      calendar: async () => 'ok', task: async () => 'ok', nativeHandoff: async () => ({ status: 'failed' as const, error: 'n/a' }),
      saveBookmark: async () => { calls.push('bookmark'); },
    }, over);
  };
  const run = (h: MissionHooks, input: any, deleted: string[] = []) => {
    const engine = new MissionEngine({ store: memKv(), deleteFile: async p => { deleted.push(p); } });
    return engine.start({ kind: 'url_mission', goal: input.goal, source: 'tool', input, steps: buildUrlMission(h)(input) });
  };

  it('FAKE DOWNLOAD: an HTML page saved as .pdf is rejected, mission fails, nothing is summarised, temp file deleted', async () => {
    const deleted: string[] = [];
    const h = baseHooks({ files: { check: async () => ({ verdict: 'rejected' as const, reason: 'file is really an HTML page (fake ad redirect or error page), not a .pdf' }), commit: async () => {} } });
    const cp = await run(h, { url: 'https://x.org/a.pdf', goal: 'UPSC notes banao' }, deleted);
    expect(cp.status).toBe('failed');
    expect(cp.error).toMatch(/rejected: .*HTML page/);
    expect(h.calls).toEqual([]);
    expect(deleted).toContain('/data/dl/f.pdf');
    expect(formatMissionResult(cp)).toMatch(/^FAILED: .*rejected: .*HTML page/);
  });

  it('a good new file is hashed, recorded and processed; its SHA-256 appears in the result', async () => {
    const commits: any[] = [];
    const h = baseHooks({ files: { check: async () => ({ verdict: 'new' as const, reason: 'ok', facts: good() }), commit: async a => { commits.push(a); } } });
    const cp = await run(h, { url: 'https://x.org/a.pdf', goal: 'UPSC notes banao' });
    expect(cp.status).toBe('done');
    expect(h.calls).toEqual(['study']);
    expect(commits).toHaveLength(1);
    expect(formatMissionResult(cp)).toContain(`SHA-256 ${SHA_A}`);
  });

  it('DUPLICATE: identical content is not processed again and the new copy is discarded', async () => {
    const discarded: string[] = [];
    const prev = { sha256: SHA_A, size: 5000, sourceUrl: 'https://old.org/f.pdf', name: 'f.pdf', path: '/data/old/f.pdf', ts: Date.UTC(2026, 11, 1) };
    const h = baseHooks({
      files: { check: async () => ({ verdict: 'duplicate' as const, reason: 'dup', facts: good(), duplicateOf: prev }), commit: async () => { throw new Error('must not commit a duplicate'); } },
      discard: async p => { discarded.push(p); },
    });
    const cp = await run(h, { url: 'https://x.org/a.pdf', goal: 'UPSC notes banao' });
    expect(cp.status).toBe('done');
    expect(h.calls).toEqual([]);                                  // no second summary
    expect(discarded).toEqual(['/data/dl/f.pdf']);
    expect(formatMissionResult(cp)).toMatch(/Duplicate skipped: .*identical file/);
  });

  it('a URL already downloaded (file still on disk) is not fetched again', async () => {
    let fetched = 0;
    const prev = { sha256: SHA_A, size: 5000, sourceUrl: 'https://x.org/a.pdf', name: 'a.pdf', path: '/data/old/a.pdf', ts: 1 };
    const h = baseHooks({
      probe: async (u: string) => ({ finalUrl: u, contentType: 'application/pdf', contentLength: 5000, status: 200, isFile: true, dead: false, duplicateOf: prev }),
      fetchUrl: async () => { fetched++; return { status: 'success' as const, path: '/data/dl/new.pdf' }; },
      files: { check: async a => ({ verdict: 'duplicate' as const, reason: 'dup', facts: good(), duplicateOf: { ...prev, path: a.path } }), commit: async () => {} },
    });
    const cp = await run(h, { url: 'https://x.org/a.pdf', goal: 'UPSC notes banao' });
    expect(fetched).toBe(0);
    expect(cp.status).toBe('done');
  });

  it('APK CONFIRMATION GATE: not downloaded, not installed; all facts shown and a yes is required', async () => {
    const h = baseHooks({
      probe: async (u: string) => ({ finalUrl: u, contentType: 'application/vnd.android.package-archive', contentLength: 5_000_000, status: 200, isFile: true, dead: false }),
      fetchUrl: async () => ({ status: 'needs_apk' as const, name: 'app.apk', sizeText: '4.77 MB (5000000 bytes)', sourceUrl: 'https://x.org/app.apk' }),
      files: { check: async () => { throw new Error('nothing was downloaded, nothing to hash'); }, commit: async () => {} },
    });
    const cp = await run(h, { url: 'https://x.org/get', goal: 'download the app' });
    const text = formatMissionResult(cp);
    expect(cp.status).toBe('done');
    expect(cp.completedOutputs.apkGate).toMatchObject({ needsConfirmation: true, fileName: 'app.apk', sourceUrl: 'https://x.org/app.apk' });
    expect(text).toContain('NEEDS CONFIRMATION'); expect(text).toContain('NOT been installed');
    expect(text).toMatch(/SHA-256: will be computed right after the approved download/);
    expect(text).toContain('confirm_apk_download');
    expect(h.calls).toEqual([]);
  });

  it('an APK that is already on the phone is hashed and its real SHA-256 is in the gate', async () => {
    const h = baseHooks({
      fetchUrl: async () => ({ status: 'success' as const, path: '/data/dl/app.apk' }),
      files: { check: async () => ({ verdict: 'new' as const, reason: 'ok', facts: good({ name: 'app.apk', sizeBytes: 5_000_000, isApk: true, sha256: SHA_B }) }), commit: async () => {} },
    });
    const cp = await run(h, { url: 'https://x.org/app.apk', goal: 'download the apk' });
    expect(cp.completedOutputs.apkGate.sha256).toBe(SHA_B);
    expect(formatMissionResult(cp)).toContain(`SHA-256: ${SHA_B}`);
  });
});

describe('silent watcher hash alerts', () => {
  const page = (body: string, links = '') => `<html><body><h1>Notice</h1><p>${body}</p>${links}<p>Visitors: 12345</p></body></html>`;
  const mkW = (): Watcher => ({ id: 'w1', url: 'https://x.org/n', label: 'X', lastHash: '', intervalMin: 60, lastCheckedAt: 0, lastChangeAt: 0, lastLinks: [], createdAt: 1 });

  it('a changing visitor counter is not an update, a moved deadline is', () => {
    const a = fingerprint(page('Last date 20 March'), 'https://x.org/n').hash;
    expect(fingerprint(page('Last date 20 March').replace('12345', '99999'), 'https://x.org/n').hash).toBe(a);
    expect(fingerprint(page('Last date 27 March'), 'https://x.org/n').hash).not.toBe(a);
  });
  it('detects a PDF replaced under the same URL', () => {
    expect(changedInPlace({ 'https://x.org/a.pdf': 'e1|100|mon' }, { 'https://x.org/a.pdf': 'e2|100|tue' })).toEqual(['https://x.org/a.pdf']);
    expect(changedInPlace(undefined, { 'https://x.org/a.pdf': 'e1' })).toEqual([]);
  });
  it('nightly baseline refresh silently updates SHA-256 and links without running alert hooks', async () => {
    await saveWatchers([mkW()]);
    const result = await refreshWatcherBaselines({
      fetchHtml: async () => page('New notice', '<a href="/new.pdf">new</a>'),
      now: () => 5000,
      log: () => {},
    });
    const saved = await loadWatchers();
    expect(result).toEqual({ refreshed: 1, errors: 0, held: 0 });
    expect(saved[0].lastHash).toMatch(/^[a-f0-9]{64}$/);
    expect(saved[0].lastLinks).toEqual(['https://x.org/new.pdf']);
    expect(saved[0].lastCheckedAt).toBe(5000);
  });

  it('nightly refresh never swallows a change: a changed page keeps its old baseline so the next check alerts', async () => {
    const w = mkW();
    const old = fingerprint(page('Last date 20 March'), w.url);
    w.lastHash = old.hash; w.lastLinks = old.links; w.lastCheckedAt = 1000;
    await saveWatchers([w]);
    const r1 = await refreshWatcherBaselines({ fetchHtml: async () => page('Last date 27 March'), now: () => 5000, log: () => {} });
    expect(r1).toEqual({ refreshed: 0, errors: 0, held: 1 });
    const kept = (await loadWatchers())[0];
    expect(kept.lastHash).toBe(old.hash);
    expect(kept.lastCheckedAt).toBe(1000);
    const r2 = await refreshWatcherBaselines({ fetchHtml: async () => page('Last date 20 March'), now: () => 6000, log: () => {} });
    expect(r2).toEqual({ refreshed: 1, errors: 0, held: 0 });
  });

  it('alerts (notification + Telegram) only on a real change; the first run is a silent baseline', async () => {
    await saveWatchers([mkW()]);
    const notes: string[] = []; let html = page('Last date 20 March', '<a href="/a.pdf">a</a>'); let sig = 'e1|100|mon';
    const deps = { fetchHtml: async () => html, headMeta: async () => sig, notify: async (_t: string, b: string) => { notes.push(b); }, telegram: async () => true, refresh: async () => '', now: () => 1_000, log: () => {} };
    const s: any = { toolsTelegram: true };
    await runDueWatchers(s, { force: true, deps });                       // baseline
    await runDueWatchers(s, { force: true, deps });                       // identical
    expect(notes).toHaveLength(0);
    sig = 'e2|100|tue';                                                   // same link, new file
    await runDueWatchers(s, { force: true, deps });
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(/Updated in place/);
    html = page('Last date 20 March', '<a href="/a.pdf">a</a><a href="/b.pdf">b</a>');   // a new PDF link
    await runDueWatchers(s, { force: true, deps });
    expect(notes).toHaveLength(2);
    expect(notes[1]).toMatch(/New document/);
    expect(changeMessage(mkW(), { baseline: false, changed: true, newLinks: [], hash: 'h', links: [] })).toMatch(/page text changed/);
    expect(compareFingerprint({ lastHash: '', lastLinks: [] }, { hash: 'h', links: [], textLength: 1 }).baseline).toBe(true);
  });
});
