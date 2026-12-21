jest.mock('react-native', () => ({ Platform: { OS: 'android' }, NativeModules: {}, DeviceEventEmitter: { addListener: () => ({ remove: () => {} }) } }));

import {
  WEB_AGENT_TOOL_DEFS, formatWebAgentResult, geminiKeysOf, parseWebAgentArgs, executeWebAgentTool, webAgentToolsEnabled,
  parseWebAgentDebugCommand, runWebAgentHooks,
} from '../src/lib/webAgentTools';
import { toGeminiFunctionDeclarations } from '../src/lib/geminiLiveTools';

const stubHooks = (probe: any = async () => null): any => ({ startPdfSummary: async () => '', notifyTelegram: async () => false, probe });
const probeOf = (o: any) => async () => ({ finalUrl: 'https://a.test/', contentType: 'text/html', contentLength: 0, status: 200, isFile: false, dead: false, ...o });

const settings: any = {
  baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', apiKey: 'AIzaPrimaryKey1', model: 'gemini-3.5-flash',
  providerKeys: {}, extraKeys: { Gemini: 'AIzaSecondKey22\nAIzaThirdKey333' }, webRead: true,
};

describe('autonomous_web_task tool', () => {
  it('is declared for Gemini Live with required url + goal', () => {
    const decl: any = toGeminiFunctionDeclarations(WEB_AGENT_TOOL_DEFS);
    expect(decl[0].functionDeclarations[0].name).toBe('autonomous_web_task');
    expect(decl[0].functionDeclarations[0].parameters.required).toEqual(['start_url', 'goal']);
  });

  it('collects the Gemini keys like Live voice does', () => {
    expect(geminiKeysOf(settings)).toEqual(['AIzaPrimaryKey1', 'AIzaSecondKey22', 'AIzaThirdKey333']);
    expect(geminiKeysOf({ ...settings, baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-openai-xx' })).toEqual(['AIzaSecondKey22', 'AIzaThirdKey333']);
  });

  it('is advertised only when the native module, Web Reading and a key exist', () => {
    expect(webAgentToolsEnabled(settings)).toBe(false); // no native module in this mock
  });

  it('validates arguments: public http(s) only, goal required, step cap', () => {
    expect(parseWebAgentArgs({ start_url: 'https://a.test/x', goal: 'get apk', target_type: 'file', max_steps: 99 }))
      .toEqual({ startUrl: 'https://a.test/x', goal: 'get apk', targetType: 'FILE', maxSteps: 30 });
    expect(parseWebAgentArgs({ start_url: 'https://a.test', goal: 'g', target_type: 'weird' }).targetType).toBe('AUTO');
    expect(() => parseWebAgentArgs({ start_url: 'http://192.168.1.1/admin', goal: 'g' })).toThrow();
    expect(() => parseWebAgentArgs({ start_url: 'file:///etc/passwd', goal: 'g' })).toThrow();
    expect(() => parseWebAgentArgs({ start_url: 'https://a.test', goal: ' ' })).toThrow();
  });

  it('formats the three native outcomes honestly', () => {
    expect(formatWebAgentResult('{"status":"success","summary":"File downloaded.","dataOrPath":"/f/app.apk","finalUrl":"https://a.test/3"}').content)
      .toContain('File saved on the phone at: /f/app.apk');
    expect(formatWebAgentResult('{"status":"success","summary":"found","dataOrPath":"KEY-1","finalUrl":"u"}').content).toContain('Result: KEY-1');
    const n = formatWebAgentResult('{"status":"needs_user_input","reason":"captcha","currentUrl":"u"}').content;
    expect(n).toContain('NEEDS USER: captcha'); expect(n).toContain('did NOT succeed');
    expect(formatWebAgentResult('{"status":"failure","error":"boom"}').content).toBe('FAILED: boom');
    expect(formatWebAgentResult('not json').content).toMatch(/^FAILED/);
  });

  it('passes keys and a Gemini model to the native module and returns its result', async () => {
    const native = { runTask: jest.fn().mockResolvedValue('{"status":"success","summary":"ok","dataOrPath":"K","finalUrl":"u"}') };
    const r = await executeWebAgentTool({ start_url: 'https://a.test/', goal: 'key' }, settings, native, stubHooks());
    expect(native.runTask).toHaveBeenCalledWith('https://a.test/', 'key', 'AUTO', 20,
      ['AIzaPrimaryKey1', 'AIzaSecondKey22', 'AIzaThirdKey333'], 'gemini-3.5-flash',
      ['gemini-3.5-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'], expect.any(String));
    expect(r.content).toContain('SUCCESS');
    await executeWebAgentTool({ start_url: 'https://a.test/', goal: 'k' }, { ...settings, model: 'gemini-3.1-flash-live-preview' }, native, stubHooks());
    expect(native.runTask.mock.calls[1][5]).toBe('');
  });

  it('Module 5: dead link is caught by the pre-flight probe before any WebView starts', async () => {
    const native = { runTask: jest.fn() };
    const r = await executeWebAgentTool({ start_url: 'https://a.test/gone', goal: 'get it' }, settings, native, stubHooks(probeOf({ status: 404, dead: true })));
    expect(r.content).toMatch(/^FAILED: dead link \(HTTP 404\)/);
    expect(native.runTask).not.toHaveBeenCalled();
  });

  it('Module 5: an already downloaded URL is not fetched again (unless force)', async () => {
    const native = { runTask: jest.fn().mockResolvedValue('{"status":"success","summary":"ok","dataOrPath":"K","finalUrl":"u"}') };
    const dup = probeOf({ duplicateOf: { path: '/f/a.pdf', sha256: 'a'.repeat(64) } });
    const r = await executeWebAgentTool({ start_url: 'https://a.test/a.pdf', goal: 'get it' }, settings, native, stubHooks(dup));
    expect(r.content).toContain('already downloaded'); expect(r.content).toContain('/f/a.pdf');
    expect(native.runTask).not.toHaveBeenCalled();
    await executeWebAgentTool({ start_url: 'https://a.test/a.pdf', goal: 'get it', force: true }, settings, native, stubHooks(dup));
    expect(native.runTask).toHaveBeenCalledTimes(1);
  });

  it('Module 5: a direct file link switches AUTO to FILE and starts from the final URL; a suspect page adds a warning', async () => {
    const native = { runTask: jest.fn().mockResolvedValue('{"status":"success","summary":"ok","dataOrPath":"K","finalUrl":"u"}') };
    await executeWebAgentTool({ start_url: 'https://a.test/dl', goal: 'get it' }, settings, native, stubHooks(probeOf({ isFile: true, finalUrl: 'https://cdn.test/x.pdf', contentType: 'application/pdf' })));
    expect(native.runTask.mock.calls[0][0]).toBe('https://cdn.test/x.pdf'); expect(native.runTask.mock.calls[0][2]).toBe('FILE');
    await executeWebAgentTool({ start_url: 'https://a.test/x.pdf', goal: 'get it' }, settings, native, stubHooks(probeOf({ suspect: 'looks like a file but is HTML' })));
    expect(native.runTask.mock.calls[1][1]).toContain('header recon');
  });

  it('Module 5: the mission runtime passes preflight_done so the URL is probed only once', async () => {
    const native = { runTask: jest.fn().mockResolvedValue('{"status":"success","summary":"ok","dataOrPath":"K","finalUrl":"u"}') };
    const probe = jest.fn(async () => null);
    await executeWebAgentTool({ start_url: 'https://a.test/', goal: 'k', preflight_done: true }, settings, native, stubHooks(probe));
    expect(probe).not.toHaveBeenCalled();
  });

  it('Module 3: native per-model call telemetry feeds the adaptive router, which reorders the ladder next time', async () => {
    const { __resetRouteTelemetry, routeTelemetryReport } = require('../src/lib/learning');
    __resetRouteTelemetry();
    const calls = (model: string, ok: boolean, ms: number, n: number) => Array.from({ length: n }, () => ({ model, ok, ms }));
    const raw = JSON.stringify({ status: 'success', summary: 'ok', dataOrPath: 'K', finalUrl: 'u',
      calls: [...calls('gemini-3.5-flash', true, 4000, 3), ...calls('gemini-3.5-flash-lite', true, 500, 3)] });
    const native = { runTask: jest.fn().mockResolvedValue(raw) };
    await executeWebAgentTool({ start_url: 'https://a.test/', goal: 'k' }, settings, native, stubHooks());
    expect(routeTelemetryReport().some((v: any) => v.model === 'gemini-3.5-flash-lite' && v.taskType === 'webagent' && v.samples === 3)).toBe(true);
    await executeWebAgentTool({ start_url: 'https://a.test/', goal: 'k' }, settings, native, stubHooks());
    expect(native.runTask.mock.calls[1][6][0]).toBe('gemini-3.5-flash-lite');   // the faster reliable model now leads the ladder
    __resetRouteTelemetry();
  });

  it('parses the /webagent debug command', () => {
    expect(parseWebAgentDebugCommand('/webagent https://a.test/x get the apk'))
      .toEqual({ start_url: 'https://a.test/x', goal: 'get the apk', target_type: 'AUTO' });
    expect(parseWebAgentDebugCommand('/WebAgent https://a.test file download the pdf'))
      .toEqual({ start_url: 'https://a.test', goal: 'download the pdf', target_type: 'FILE' });
    expect(parseWebAgentDebugCommand('/webagent https://a.test')?.goal).toMatch(/find what this page offers/);
    expect(parseWebAgentDebugCommand('webagent https://a.test x')).toBeNull();
    expect(parseWebAgentDebugCommand('/webagent notaurl')).toBeNull();
  });
});

describe('Phase 1: APK confirmation, full output and pipeline hooks', () => {
  const apk = JSON.stringify({ status: 'needs_apk_confirmation', fileName: 'tool.apk', sizeBytes: 7340032, sizeText: '7,340,032 bytes (7.00 MB)', sourceUrl: 'https://cdn.test/tool.apk' });
  const pdf = JSON.stringify({ status: 'success', summary: 'File downloaded.', dataOrPath: '/d/1700000000001_UPSC Notice.pdf', finalUrl: 'https://upsc.test/n', duplicate: false });
  const hooks = () => ({ startPdfSummary: jest.fn().mockResolvedValue('PDF summary started: job j1'), notifyTelegram: jest.fn().mockResolvedValue(true) });

  it('asks BEFORE downloading an APK: shows file name, exact size and source URL and says it is not downloaded yet', () => {
    const t = formatWebAgentResult(apk).content;
    expect(t).toContain('NEEDS CONFIRMATION');
    expect(t).toContain('has NOT been downloaded yet');
    expect(t).toContain('confirm_apk_download');
    expect(t).toContain('File name: tool.apk');
    expect(t).toContain('Exact size: 7,340,032 bytes (7.00 MB)');
    expect(t).toContain('Source URL: https://cdn.test/tool.apk');
    expect(t).toContain('Do not say it was downloaded or installed');
  });

  it('does not squeeze long answers (old limit was 1500 characters)', () => {
    const long = 'Last date 5 Jan. '.repeat(400);   // ~6800 chars
    const t = formatWebAgentResult(JSON.stringify({ status: 'success', summary: 's', dataOrPath: long, finalUrl: 'u' })).content;
    expect(t).toContain(long);
  });

  it('sends a downloaded PDF to the PDF summary pipeline and tells Telegram', async () => {
    const h = hooks();
    const extra = await runWebAgentHooks(pdf, settings, h);
    expect(h.startPdfSummary).toHaveBeenCalledWith(settings, '/d/1700000000001_UPSC Notice.pdf', 'UPSC Notice.pdf');
    expect(extra).toContain('job j1');
    expect(h.notifyTelegram).toHaveBeenCalledTimes(1);
  });

  it('a duplicate, a non-PDF file or a key does not start a summary; an APK only notifies', async () => {
    const h = hooks();
    await runWebAgentHooks(JSON.stringify({ status: 'success', summary: 'already', dataOrPath: '/d/a.pdf', finalUrl: 'u', duplicate: true }), settings, h);
    await runWebAgentHooks(JSON.stringify({ status: 'success', summary: 'ok', dataOrPath: '/d/a.zip', finalUrl: 'u' }), settings, h);
    await runWebAgentHooks(JSON.stringify({ status: 'success', summary: 'ok', dataOrPath: 'KEY-1', finalUrl: 'u' }), settings, h);
    expect(h.startPdfSummary).not.toHaveBeenCalled();
    expect(h.notifyTelegram).toHaveBeenCalledTimes(1);          // only the .zip download
    await runWebAgentHooks(apk, settings, h);
    expect(h.startPdfSummary).not.toHaveBeenCalled();
    expect(h.notifyTelegram).toHaveBeenCalledTimes(2);
    expect(h.notifyTelegram.mock.calls[1][1]).toContain('7,340,032 bytes');
  });

  it('a failing hook never breaks the result', async () => {
    const h = { startPdfSummary: jest.fn().mockRejectedValue(new Error('no gemini')), notifyTelegram: jest.fn().mockRejectedValue(new Error('tg down')) };
    const native = { runTask: jest.fn().mockResolvedValue(pdf) };
    const r = await executeWebAgentTool({ start_url: 'https://a.test/', goal: 'pdf', target_type: 'FILE' }, settings, native, h);
    expect(r.content).toContain('SUCCESS');
    expect(r.content).toContain('The PDF summary could not start: no gemini');
  });
});

describe('Phase 2: model ladder, (key, model) cooldowns and the approved-APK download', () => {
  it('parses the editable ladder: order kept, models/ prefix and junk dropped, defaults when empty', () => {
    const { parseModelLadder, DEFAULT_MODEL_LADDER } = require('../src/lib/modelLadder');
    expect(parseModelLadder('Gemini-2.5-Flash\nmodels/gemini-2.0-flash, bad name!\n\ngemini-2.5-flash')).toEqual(['gemini-2.5-flash', 'gemini-2.0-flash']);
    expect(parseModelLadder('')).toEqual(DEFAULT_MODEL_LADDER);
    expect(parseModelLadder('a\nb\nc\nd\ne\nf\ng')).toHaveLength(6);
  });

  it('rests one (key, model) pair and leaves the key usable on other models', async () => {
    const kp = require('../src/lib/keyPool');
    const keys = ['AIzaKeyAAAA1111', 'AIzaKeyBBBB2222'];
    await kp.resetKeyPool();
    await kp.markPairCooldown('model-a', keys[0], kp.COOLDOWN_429_MS);
    const snap = await kp.pairCooldownSnapshot(keys, ['model-a', 'model-b']);
    expect(snap['model-a'][0]).toBeGreaterThan(40_000);
    expect(snap['model-a'][0]).toBeLessThanOrEqual(45_000);
    expect(snap['model-a'][1]).toBe(0);
    expect(snap['model-b']).toEqual([0, 0]);
    expect(kp.COOLDOWN_503_MS).toBe(20_000);
    await kp.markPairCooldown('model-a', keys[0], 1_000);                       // never shortens a longer rest
    expect((await kp.pairCooldownSnapshot(keys, ['model-a']))['model-a'][0]).toBeGreaterThan(40_000);
    await kp.resetKeyPool();
  });

  it('runTask gets the ladder + cooldown snapshot, and the cooldowns native set are saved back', async () => {
    const kp = require('../src/lib/keyPool');
    await kp.resetKeyPool();
    const raw = JSON.stringify({ status: 'success', summary: 'ok', dataOrPath: 'K', finalUrl: 'u', cooldowns: [{ keyIndex: 1, model: 'gemini-2.5-flash', status: 429, ms: 45000 }] });
    const native = { runTask: jest.fn().mockResolvedValue(raw) };
    await executeWebAgentTool({ start_url: 'https://a.test/', goal: 'key' }, { ...settings, webAgentModels: 'gemini-2.5-flash\ngemini-2.0-flash' }, native);
    const [, , , , , , models, snapJson] = native.runTask.mock.calls[0];
    expect(models).toEqual(['gemini-2.5-flash', 'gemini-2.0-flash']);
    expect(Object.keys(JSON.parse(snapJson))).toEqual(['gemini-2.5-flash', 'gemini-2.0-flash']);
    const after = await kp.pairCooldownSnapshot(['AIzaPrimaryKey1', 'AIzaSecondKey22', 'AIzaThirdKey333'], ['gemini-2.5-flash']);
    expect(after['gemini-2.5-flash'][1]).toBeGreaterThan(40_000);                  // key #1 rests on that model only
    expect(after['gemini-2.5-flash'][0]).toBe(0);
    await kp.resetKeyPool();
  });

  it('confirm_apk_download downloads only the URL the user confirmed and reports it as saved, not installed', async () => {
    const ok = JSON.stringify({ status: 'success', summary: 'APK downloaded and verified. It is saved on the phone and was NOT installed.', dataOrPath: '/d/1_tool.apk', finalUrl: 'https://cdn.test/tool.apk' });
    const native = { runTask: jest.fn(), downloadApprovedApk: jest.fn().mockResolvedValue(ok) };
    const h = { startPdfSummary: jest.fn(), notifyTelegram: jest.fn().mockResolvedValue(true) };
    const r = await executeWebAgentTool({ url: 'https://cdn.test/tool.apk' }, settings, native, h, 'confirm_apk_download');
    expect(native.downloadApprovedApk).toHaveBeenCalledWith('https://cdn.test/tool.apk', '');
    expect(native.runTask).not.toHaveBeenCalled();
    expect(r.content).toContain('SUCCESS');
    expect(r.content).toContain('/d/1_tool.apk');
    await expect(executeWebAgentTool({ url: 'not a url' }, settings, native, h, 'confirm_apk_download')).rejects.toThrow();
  });

  it('declares the web tools (agent, APK confirm, watcher) for Live', () => {
    const decl: any = toGeminiFunctionDeclarations(WEB_AGENT_TOOL_DEFS);
    expect(decl[0].functionDeclarations.map((d: any) => d.name)).toEqual(['autonomous_web_task', 'confirm_apk_download', 'watch_website']);
  });
});

describe('web agent default ladder', () => {
  it('defaults to Gemini 3.5 flash, 3.5 flash lite and 3.1 flash lite', () => {
    const { DEFAULT_MODEL_LADDER } = require('../src/lib/modelLadder');
    expect(DEFAULT_MODEL_LADDER).toEqual(['gemini-3.5-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite']);
  });
});
