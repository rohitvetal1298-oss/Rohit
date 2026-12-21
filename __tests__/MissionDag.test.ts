import { Checkpoint, KV, MissionEngine, MissionQueue, StepDef, validateSteps } from '../src/lib/missionDag';
import { extractNoticeFields, isApkLike, routeFile } from '../src/lib/fileRouter';
import { MissionHooks, DEFAULT_INTAKE, buildUrlMission, executeMissionTool, firstUrl, formatMissionResult, intakeToRequest, loadIntake, parseWebAgentText, shouldRouteViaMission } from '../src/lib/missionRuntime';

function memKv(): KV & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, get: async k => (data.has(k) ? data.get(k)! : null), set: async (k, v) => { data.set(k, v); }, remove: async k => { data.delete(k); } };
}
const mk = (store = memKv(), extra: any = {}) => ({ store, engine: new MissionEngine({ store, ...extra }) });
const spec = (steps: StepDef[], input: any = {}) => ({ kind: 't', goal: 'g', source: 'tool' as const, input, steps });

describe('MissionEngine', () => {
  it('runs sequential, parallel and conditional edges', async () => {
    const order: string[] = [];
    const { engine } = mk();
    const cp = await engine.start(spec([
      { id: 'a', async run() { order.push('a'); return { v: 1 }; } },
      { id: 'b', deps: ['a'], async run() { order.push('b'); return 'b'; } },
      { id: 'c', deps: ['a'], async run() { order.push('c'); return 'c'; } },
      { id: 'd', deps: ['b', 'c'], when: o => o.a.v === 2, async run() { order.push('d'); return 'd'; } },
      { id: 'e', deps: ['b', 'c'], when: o => o.a.v === 1, async run() { order.push('e'); return 'e'; } },
    ]));
    expect(cp.status).toBe('done');
    expect(order[0]).toBe('a');
    expect(order.slice(1, 3).sort()).toEqual(['b', 'c']);
    expect(cp.stepStatus.d).toBe('skipped');
    expect(cp.stepStatus.e).toBe('done');
  });

  it('runs a fallback only when its target failed, and the mission then succeeds', async () => {
    const { engine } = mk();
    const cp = await engine.start(spec([
      { id: 'fetch', async run() { throw new Error('blocked'); } },
      { id: 'fallback', fallbackFor: 'fetch', async run() { return 'native'; } },
      { id: 'after', deps: ['fetch', 'fallback'], async run(c) { return c.outputs.fallback; } },
    ]));
    expect(cp.stepStatus.fetch).toBe('failed');
    expect(cp.status).toBe('done');
    expect(cp.completedOutputs.after).toBe('native');
    const ok = await mk().engine.start(spec([
      { id: 'fetch', async run() { return 1; } },
      { id: 'fallback', fallbackFor: 'fetch', async run() { throw new Error('never'); } },
    ]));
    expect(ok.stepStatus.fallback).toBe('skipped');
    expect(ok.status).toBe('done');
  });

  it('fails the mission on an unrecovered failure but not on an optional one', async () => {
    const bad = await mk().engine.start(spec([{ id: 'x', async run() { throw new Error('boom'); } }, { id: 'y', deps: ['x'], async run() { return 1; } }]));
    expect(bad.status).toBe('failed');
    expect(bad.stepStatus.y).toBe('skipped');
    const opt = await mk().engine.start(spec([{ id: 'x', optional: true, async run() { throw new Error('boom'); } }]));
    expect(opt.status).toBe('done');
  });

  it('rejects cycles and unknown deps', () => {
    expect(() => validateSteps([{ id: 'a', deps: ['b'], run: async () => 1 }, { id: 'b', deps: ['a'], run: async () => 1 }])).toThrow(/cycle/);
    expect(() => validateSteps([{ id: 'a', deps: ['zz'], run: async () => 1 }])).toThrow(/unknown/);
  });

  it('checkpoints every step and resumes after a crash without redoing finished steps', async () => {
    const store = memKv();
    const calls: string[] = [];
    let crash = true;
    const build = (): StepDef[] => [
      { id: 'a', async run() { calls.push('a'); return 'A'; } },
      { id: 'b', deps: ['a'], async run(c) { calls.push('b'); if (crash) { crash = false; throw new Error('OOM kill'); } return c.outputs.a + 'B'; } },
      { id: 'c', deps: ['b'], async run(c) { calls.push('c'); return c.outputs.b + 'C'; } },
    ];
    const { engine } = mk(store, { builders: { t: build } });
    const first = await engine.start(spec(build()), 'm1');
    expect(first.status).toBe('failed');
    const saved = await engine.load('m1');
    expect(saved?.completedOutputs.a).toBe('A');
    // a NEW engine (fresh process) resumes from the stored checkpoint
    const fresh = new MissionEngine({ store, builders: { t: build } });
    const cp = await fresh.resume('m1');
    expect(cp.status).toBe('done');
    expect(cp.completedOutputs.c).toBe('ABC');
    expect(calls).toEqual(['a', 'b', 'b', 'c']);           // 'a' ran once
  });

  it('finds an interrupted (still running) mission after a process kill', async () => {
    const store = memKv();
    const { engine } = mk(store);
    let release!: () => void;
    const gate = new Promise<void>(r => { release = () => r(); });
    const p = engine.start(spec([{ id: 'slow', run: async () => { await gate; return 1; } }]), 'm2');
    await new Promise<void>(r => setTimeout(() => r(), 5));
    const fresh = new MissionEngine({ store });                // "process restarted" while the checkpoint says running
    const found = await fresh.interrupted();
    expect(found?.missionId).toBe('m2');
    release(); await p;
    expect(await new MissionEngine({ store }).interrupted()).toBeNull();
  });

  it('cancel stops the mission, deletes temp files, runs rollbacks and releases locks', async () => {
    const deleted: string[] = [];
    const rolled: string[] = [];
    const { engine } = mk(memKv(), { deleteFile: async (p: string) => { deleted.push(p); } });
    const cp = await engine.start(spec([
      { id: 'dl', async run(c) { c.addTemp('/tmp/a.pdf'); c.onRollback(() => { rolled.push('webview'); }); engine.acquireLock('webview', c.missionId); engine.cancel(c.missionId); return 1; } },
      { id: 'next', deps: ['dl'], async run() { throw new Error('must not run'); } },
    ]), 'm3');
    expect(cp.status).toBe('cancelled');
    expect(deleted).toEqual(['/tmp/a.pdf']);
    expect(rolled).toEqual(['webview']);
    expect(engine.lockCount()).toBe(0);
  });

  it('hard failure also cleans up; success keeps the files', async () => {
    const deleted: string[] = [];
    const del = async (p: string) => { deleted.push(p); };
    await mk(memKv(), { deleteFile: del }).engine.start(spec([
      { id: 'a', async run(c) { c.addTemp('/tmp/x.pdf'); return 1; } }, { id: 'b', deps: ['a'], async run() { throw new Error('x'); } },
    ]));
    expect(deleted).toEqual(['/tmp/x.pdf']);
    deleted.length = 0;
    await mk(memKv(), { deleteFile: del }).engine.start(spec([{ id: 'a', async run(c) { c.addTemp('/tmp/ok.pdf'); return 1; } }]));
    expect(deleted).toEqual([]);
  });

  it('pauses for the user and resumes', async () => {
    let answered = false;
    const build = (): StepDef[] => [{ id: 'captcha', async run() { return answered ? 'ok' : { __pause: 'captcha' }; } }];
    const store = memKv();
    const { engine } = mk(store, { builders: { t: build } });
    const p = await engine.start(spec(build()), 'm4');
    expect(p.status).toBe('paused');
    answered = true;
    expect((await engine.resume('m4')).status).toBe('done');
  });
});

describe('MissionQueue', () => {
  it('runs one at a time, direct commands before background sources, and can dequeue', async () => {
    const { engine } = mk();
    const q = new MissionQueue(engine);
    const order: string[] = [];
    const mkSpec = (name: string, source: any, ms = 0) => ({ kind: 't', goal: name, source, input: {}, steps: [{ id: name, async run() { order.push(name); await new Promise<void>(r => setTimeout(() => r(), ms)); return 1; } }] });
    const a = q.enqueue(mkSpec('first', 'notification', 20));
    const b = q.enqueue(mkSpec('notif2', 'notification'));
    const c = q.enqueue(mkSpec('voice', 'voice'));
    const d = q.enqueue(mkSpec('dropme', 'schedule'));
    expect(q.cancel(d.id)).toBe('dequeued');
    await Promise.all([a.done, b.done, c.done]);
    expect(order).toEqual(['first', 'voice', 'notif2']);
    expect((await d.done).status).toBe('cancelled');
  });
});

describe('fileRouter', () => {
  it('never forces every PDF into UPSC notes', () => {
    expect(routeFile({ name: 'a.pdf', intent: 'is PDF se UPSC notes banao' }).route).toBe('study');
    expect(routeFile({ name: 'novel.pdf', intent: 'poori kitab padho', pageCount: 300 }).route).toBe('book');
    expect(routeFile({ name: 'invoice.pdf', textSample: 'Tax Invoice No: INV-2026-0099 Amount due Rs. 1,250.00' }).route).toBe('notice');
    expect(routeFile({ name: 'x.pdf', textSample: 'hello world' }).route).toBe('other');
    expect(routeFile({ name: 'big.pdf', pageCount: 400 }).route).toBe('book');
    expect(routeFile({ name: 'ncert_polity.pdf' }).route).toBe('study');
  });
  it('treats binaries as APK gate by name and mime', () => {
    expect(isApkLike({ name: 'app.apk' })).toBe(true);
    expect(isApkLike({ url: 'https://x.com/get?id=1', mime: 'application/vnd.android.package-archive' })).toBe(true);
    expect(isApkLike({ name: 'a.pdf' })).toBe(false);
    expect(routeFile({ name: 'tool.exe', intent: 'notes banao' }).route).toBe('apk');
  });
  it('extracts deadline, amount, id from a notice', () => {
    const f = extractNoticeFields('Advertisement No: 12/2026. Last date to apply: 15/03/2026. Fee Rs. 1,000. Exam on 5 April 2026. PNR 4521897365');
    expect(f.deadline).toBe('2026-03-15');
    expect(f.dates).toEqual(expect.arrayContaining(['2026-03-15', '2026-04-05']));
    expect(f.amounts).toContain('INR 1,000');
    expect(f.ids).toEqual(expect.arrayContaining(['12/2026', '4521897365']));
    expect(extractNoticeFields('31/02/2026 nothing').dates).toEqual([]);
  });
});

describe('url mission graph', () => {
  const hooks = (over: Partial<MissionHooks> = {}): MissionHooks & { calls: string[] } => {
    const calls: string[] = [];
    return Object.assign({
      calls,
      probe: async (u: string) => ({ finalUrl: u, contentType: 'application/pdf', contentLength: 100, status: 200, isFile: true, dead: false }),
      fetchUrl: async () => ({ status: 'success' as const, path: '/data/dl/file.pdf', text: '' }),
      study: async () => { calls.push('study'); return 'summary job 1'; },
      calendar: async (a: any) => { calls.push('calendar:' + a.start); return 'calendar ok'; },
      task: async (a: any) => { calls.push('task:' + a.due); return 'task ok'; },
      nativeHandoff: async () => { calls.push('handoff'); return { status: 'success' as const, path: '/data/dl/native.pdf' }; },
      saveBookmark: async () => { calls.push('bookmark'); },
    }, over);
  };
  const run = async (h: MissionHooks, input: any) => {
    const build = buildUrlMission(h);
    const { engine } = mk();
    return engine.start({ kind: 'url_mission', goal: input.goal, source: 'tool', input, steps: build(input) });
  };

  it('study intent -> summary, not notice or book', async () => {
    const h = hooks();
    const cp = await run(h, { url: 'https://x.org/a.pdf', goal: 'UPSC notes banao' });
    expect(cp.status).toBe('done');
    expect(h.calls).toEqual(['study']);
    expect(formatMissionResult(cp)).toContain('summary job 1');
  });

  it('notice with a deadline -> calendar + task', async () => {
    const h = hooks({ fetchUrl: async () => ({ status: 'success', path: '/d/n.pdf', text: 'Notification No 55/2026. Last date: 20 March 2026. Fee ₹500' }) });
    const cp = await run(h, { url: 'https://x.org/n.pdf', goal: 'notice ki last date calendar me daalo' });
    expect(h.calls.sort()).toEqual(['calendar:2026-03-20', 'task:2026-03-20']);
    expect(formatMissionResult(cp)).toContain('Deadline: 2026-03-20');
  });

  it('book intent -> bookmark', async () => {
    const h = hooks();
    const cp = await run(h, { url: 'https://x.org/b.pdf', goal: 'poori kitab padho', pageCount: 320 });
    expect(h.calls).toEqual(['bookmark']);
    expect(cp.status).toBe('done');
  });

  it('APK -> confirmation gate only, nothing is downloaded or installed', async () => {
    const h = hooks({
      probe: async (u: string) => ({ finalUrl: u, contentType: 'application/vnd.android.package-archive', contentLength: 5_000_000, status: 200, isFile: true, dead: false }),
      fetchUrl: async () => ({ status: 'needs_apk', name: 'app.apk', sizeText: '4.77 MB (5000000 bytes)', sourceUrl: 'https://x.org/app.apk' }),
    });
    const cp = await run(h, { url: 'https://x.org/get', goal: 'download the app' });
    const text = formatMissionResult(cp);
    expect(text).toContain('NEEDS CONFIRMATION');
    expect(text).toContain('app.apk');
    expect(text).toContain('https://x.org/app.apk');
    expect(text).toMatch(/SHA-256/);
    expect(cp.completedOutputs.apkGate.needsConfirmation).toBe(true);
    expect(h.calls).toEqual([]);
  });

  it('dead link stops at pre-flight; blocked fetch hands off to the native fallback', async () => {
    const dead = await run(hooks({ probe: async (u: string) => ({ finalUrl: u, contentType: '', contentLength: 0, status: 404, isFile: false, dead: true }) }), { url: 'https://x.org/gone', goal: 'g' });
    expect(dead.status).toBe('failed');
    expect(dead.error).toContain('dead link');
    const h = hooks({ fetchUrl: async () => ({ status: 'blocked', reason: 'cloudflare' }) });
    const cp = await run(h, { url: 'https://x.org/a', goal: 'UPSC notes' });
    expect(h.calls).toEqual(['handoff', 'study']);               // native result flows on to the router
    expect(cp.completedOutputs.intentRoute.path).toBe('/data/dl/native.pdf');
    expect(cp.status).toBe('done');
  });

  it('a CAPTCHA pauses the mission instead of failing it', async () => {
    const cp = await run(hooks({ fetchUrl: async () => ({ status: 'needs_user', reason: 'captcha' }) }), { url: 'https://x.org/a', goal: 'g' });
    expect(cp.status).toBe('paused');
    expect(formatMissionResult(cp)).toContain('NEEDS USER');
  });
});

describe('runtime helpers', () => {
  it('parses the web agent result text', () => {
    expect(parseWebAgentText('SUCCESS: ok\nFile saved on the phone at: /d/x.pdf\nFinal page: https://a').path).toBe('/d/x.pdf');
    expect(parseWebAgentText('NEEDS CONFIRMATION: an APK ...\nFile name: a.apk\nExact size: 10 bytes\nSource URL: https://a/a.apk\nTell').sourceUrl).toBe('https://a/a.apk');
    expect(parseWebAgentText('NEEDS USER: captcha').status).toBe('needs_user');
    expect(parseWebAgentText('FAILED: timeout').status).toBe('failed');
  });
  it('intake is opt-in per source and needs a URL', () => {
    const off = { share: false, notification: false, telegram: false };
    expect(intakeToRequest(off, 'share', 'see https://x.org/a.pdf')).toBeNull();
    const on = { ...off, share: true };
    expect(intakeToRequest(on, 'share', 'UPSC notes https://x.org/a.pdf.')).toEqual({ url: 'https://x.org/a.pdf', goal: 'UPSC notes', source: 'share' });
    expect(intakeToRequest(on, 'share', 'no link here')).toBeNull();
    expect(intakeToRequest(on, 'notification', 'https://x.org')).toBeNull();
    expect(intakeToRequest(on, 'bogus', 'https://x.org')).toBeNull();
  });

  it('share intake is on by default, notification / telegram stay opt-in, www. links work', () => {
    expect(DEFAULT_INTAKE).toEqual({ share: true, notification: false, telegram: false });
    expect(intakeToRequest(DEFAULT_INTAKE, 'share', 'dekho www.upsc.gov.in/n.pdf')).toEqual({ url: 'https://www.upsc.gov.in/n.pdf', goal: 'dekho', source: 'share' });
    expect(intakeToRequest(DEFAULT_INTAKE, 'notification', 'https://x.org')).toBeNull();
    expect(firstUrl('x https://a.org/p.')).toBe('https://a.org/p');
  });
  it('set_mission_intake saves flags and loadIntake reads them back', async () => {
    const r = await executeMissionTool('set_mission_intake', { notification: true }, { webRead: true } as any);
    expect(r.content).toMatch(/notification ON/);
    expect(await loadIntake()).toEqual({ share: true, notification: true, telegram: false });
    await executeMissionTool('set_mission_intake', { notification: false, share: false }, { webRead: true } as any);
    expect(await loadIntake()).toEqual({ share: false, notification: false, telegram: false });
  });
  it('everyday web_agent calls route through the DAG, except images, direct and bad urls', () => {
    expect(shouldRouteViaMission({ start_url: 'https://a.test/x', goal: 'get key' })).toBe(true);
    expect(shouldRouteViaMission({ start_url: 'https://a.test/x', goal: 'get pdf', target_type: 'file' })).toBe(true);
    expect(shouldRouteViaMission({ start_url: 'https://a.test/x', goal: 'pic', target_type: 'IMAGE' })).toBe(false);
    expect(shouldRouteViaMission({ start_url: 'https://a.test/x', goal: 'k', direct: true })).toBe(false);
    expect(shouldRouteViaMission({ start_url: 'nope', goal: 'k' })).toBe(false);
    expect(shouldRouteViaMission({ start_url: 'https://a.test/x', goal: ' ' })).toBe(false);
  });
  it('a key / data result is read out in full by the mission report', () => {
    const cp: any = { missionId: 'm', status: 'done', stepStatus: { fetchUrl: 'done' }, stepErrors: {}, completedOutputs: {
      fetchUrl: { status: 'success', text: 'LICENSE-KEY-1234' }, intentRoute: { route: 'study', reason: 'x' } } };
    expect(formatMissionResult(cp)).toContain('Result: LICENSE-KEY-1234');
  });
});
