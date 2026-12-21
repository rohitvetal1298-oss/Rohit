/**
 * Skydive mode (Android): live screen frames for Gemini Live, the pen, and the
 * async tool-call delivery. Native Android is faked; what is tested is the
 * contract the JavaScript side keeps: no frame is sent twice, nothing is sent
 * while disconnected, private screens stop the stream, and coordinates the
 * model reads off the picture land on the right pixels.
 */

import { NativeModules } from 'react-native';

jest.mock('../src/lib/geminiLiveContext', () => ({
  buildGeminiLiveSystemInstruction: jest.fn(async (base: string) => base),
}));

import {
  ScreenFrameStreamer,
  annotationMarksFromArgs,
  explainCaptureFailure,
  nextFrameDelayMs,
  normalizedToPixels,
  schedulingForResult,
  setLastScreenSize,
  SKYDIVE_TOOL_DEFS,
  SKYDIVE_SYSTEM_PROMPT,
} from '../src/lib/screenVision';
import { buildGeminiLiveVideoInput } from '../src/lib/geminiLiveProtocol';
import { toGeminiFunctionResponse } from '../src/lib/geminiLiveTools';
import {
  buildGeminiLiveSetup,
  GEMINI_LIVE_DEFAULT_MODEL,
  GEMINI_LIVE_SKYDIVE_MODEL,
} from '../src/lib/geminiLiveSetup';

const frame = (hash: string, extra: any = {}) => ({
  ok: true,
  error_code: null,
  message: 'Frame captured.',
  data: {
    base64: `jpeg-${hash}`,
    hash,
    unchanged: false,
    width: 460,
    height: 1024,
    screen_width: 1080,
    screen_height: 2400,
    ...extra,
  },
});
const same = (hash: string) => ({
  ok: true,
  error_code: null,
  message: 'Screen unchanged.',
  data: { hash, unchanged: true, screen_width: 1080, screen_height: 2400 },
});
const refused = (code: string) => ({ ok: false, error_code: code, message: code, data: {} });

/** Run the streamer's loop against scripted captures, with sleep() as the clock. */
async function runStreamer(
  script: any[],
  opts: { canStream?: () => boolean; send?: (b: string) => boolean } = {},
) {
  const sent: string[] = [];
  const hashesSeen: Array<string | undefined> = [];
  const statuses: string[] = [];
  const sleeps: number[] = [];
  let i = 0;
  let streamer!: ScreenFrameStreamer;
  streamer = new ScreenFrameStreamer({
    capture: async lastHash => {
      hashesSeen.push(lastHash);
      const next = script[Math.min(i, script.length - 1)];
      i++;
      return next;
    },
    send: opts.send ?? (b => { sent.push(b); return true; }),
    canStream: opts.canStream ?? (() => true),
    sleep: async ms => {
      sleeps.push(ms);
      if (i >= script.length) streamer.stop();
    },
    onStatus: s => statuses.push(s),
  });
  streamer.start();
  // Let the async loop drain.
  for (let n = 0; n < 50; n++) await Promise.resolve();
  return { streamer, sent, hashesSeen, statuses, sleeps };
}

describe('frame pacing', () => {
  test('a sent frame waits about one second (Gemini Live allows one picture per second)', () => {
    expect(nextFrameDelayMs({ kind: 'sent' }, 0)).toBe(1000);
  });

  test('an unchanged screen is polled again a little sooner', () => {
    expect(nextFrameDelayMs({ kind: 'unchanged' }, 0)).toBeLessThan(1000);
  });

  test('Android rate-limiting retries quickly, private screens slowly, missing permission very slowly', () => {
    expect(nextFrameDelayMs({ kind: 'error', code: 'too_fast' }, 1)).toBeLessThan(1000);
    expect(nextFrameDelayMs({ kind: 'error', code: 'sensitive_screen' }, 1)).toBe(1500);
    expect(nextFrameDelayMs({ kind: 'error', code: 'secure_window' }, 1)).toBe(1500);
    expect(nextFrameDelayMs({ kind: 'error', code: 'capability_missing' }, 1)).toBe(5000);
  });

  test('unknown errors back off exponentially and are capped', () => {
    const d = (n: number) => nextFrameDelayMs({ kind: 'error', code: 'weird' }, n);
    expect(d(1)).toBe(1000);
    expect(d(2)).toBe(2000);
    expect(d(3)).toBe(4000);
    expect(d(4)).toBe(8000);
    expect(d(20)).toBe(8000);
  });
});

describe('ScreenFrameStreamer', () => {
  test('sends a new frame, skips an unchanged one, and passes the last hash back to native', async () => {
    const r = await runStreamer([frame('h1'), same('h1'), frame('h2')]);
    expect(r.sent).toEqual(['jpeg-h1', 'jpeg-h2']);
    expect(r.hashesSeen).toEqual([undefined, 'h1', 'h1']);
  });

  test('takes no pictures while the session is not connected', async () => {
    let allowed = false;
    const capture = jest.fn(async () => frame('h1'));
    const streamer = new ScreenFrameStreamer({
      capture,
      send: () => true,
      canStream: () => allowed,
      sleep: async () => {
        await Promise.resolve();
      },
    });
    streamer.start();
    for (let n = 0; n < 20; n++) await Promise.resolve();
    expect(capture).not.toHaveBeenCalled();
    allowed = true;
    for (let n = 0; n < 20; n++) await Promise.resolve();
    expect(capture).toHaveBeenCalled();
    streamer.stop();
  });

  test('a frame that could not be sent is not remembered, so it is retried', async () => {
    let ready = false;
    const r = await runStreamer([frame('h1'), frame('h1')], {
      send: () => {
        const was = ready;
        ready = true;
        return was;
      },
    });
    expect(r.hashesSeen[1]).toBeUndefined();
  });

  test('reports when the screen is private and when the user must grant something', async () => {
    const a = await runStreamer([refused('sensitive_screen')]);
    expect(a.statuses).toContain('screen_private');
    const b = await runStreamer([refused('capability_missing')]);
    expect(b.statuses).toContain('unavailable');
    const c = await runStreamer([frame('x')]);
    expect(c.statuses).toContain('streaming');
  });

  test('stop() ends the loop; nothing is captured afterwards', async () => {
    const capture = jest.fn(async () => frame('h1'));
    const streamer = new ScreenFrameStreamer({
      capture,
      send: () => true,
      canStream: () => true,
      sleep: async () => {
        streamer.stop();
      },
    });
    streamer.start();
    for (let n = 0; n < 30; n++) await Promise.resolve();
    const calls = capture.mock.calls.length;
    for (let n = 0; n < 30; n++) await Promise.resolve();
    expect(capture.mock.calls.length).toBe(calls);
    expect(streamer.isRunning()).toBe(false);
  });

  test('captureNow always sends, even if the screen looks unchanged, and retries Android rate limiting', async () => {
    const sent: string[] = [];
    const script = [refused('too_fast'), frame('h9')];
    let i = 0;
    const streamer = new ScreenFrameStreamer({
      capture: async () => script[i++],
      send: b => { sent.push(b); return true; },
      canStream: () => true,
      sleep: async () => {},
    });
    const r = await streamer.captureNow();
    expect(r.sent).toBe(true);
    expect(sent).toEqual(['jpeg-h9']);
    expect(r.size).toEqual({ width: 1080, height: 2400 });
  });

  test('captureNow explains a private screen instead of pretending', async () => {
    const streamer = new ScreenFrameStreamer({
      capture: async () => refused('sensitive_screen'),
      send: () => true,
      canStream: () => true,
      sleep: async () => {},
    });
    const r = await streamer.captureNow();
    expect(r.sent).toBe(false);
    expect(r.message).toMatch(/private/i);
  });
});

describe('coordinates read off the picture', () => {
  test('0..1000 maps onto the real screen, corners included', () => {
    const size = { width: 1080, height: 2400 };
    expect(normalizedToPixels(0, 0, size)).toEqual({ x: 0, y: 0 });
    expect(normalizedToPixels(1000, 1000, size)).toEqual({ x: 1079, y: 2399 });
    expect(normalizedToPixels(500, 250, size)).toEqual({ x: 540, y: 600 });
  });

  test('out-of-range numbers are clamped, never off-screen', () => {
    const size = { width: 1080, height: 2400 };
    expect(normalizedToPixels(-50, 4000, size)).toEqual({ x: 0, y: 2399 });
  });

  test('annotation marks: normalized numbers become pixels, pixel numbers pass through', () => {
    const size = { width: 1000, height: 2000 };
    const n = annotationMarksFromArgs(
      { normalized: true, marks: [{ left: 100, top: 100, right: 300, bottom: 200, label: 'यहाँ' }] },
      size,
    );
    expect(n.marks[0]).toMatchObject({ l: 100, t: 200, kind: 'box', label: 'यहाँ' });
    expect(n.marks[0].r).toBeGreaterThan(290);

    const p = annotationMarksFromArgs({ marks: [{ left: 10, top: 20, right: 30, bottom: 40 }] }, null);
    expect(p.marks[0]).toMatchObject({ l: 10, t: 20, r: 30, b: 40, kind: 'box' });
  });

  test('a mark with no right/bottom is a ring; junk marks are dropped; no usable mark is an error', () => {
    const ring = annotationMarksFromArgs({ marks: [{ left: 50, top: 60 }] }, null);
    expect(ring.marks[0].kind).toBe('point');
    const mixed = annotationMarksFromArgs({ marks: [{ left: 'x', top: 1 }, { left: 5, top: 5 }] }, null);
    expect(mixed.marks).toHaveLength(1);
    expect(annotationMarksFromArgs({ marks: [] }, null).error).toBeTruthy();
    expect(annotationMarksFromArgs({ normalized: true, marks: [{ left: 1, top: 1 }] }, null).error)
      .toMatch(/screen size/i);
  });

  test('at most 12 marks and short labels', () => {
    const marks = Array.from({ length: 30 }, (_, i) => ({ left: i, top: i, label: 'x'.repeat(200) }));
    const r = annotationMarksFromArgs({ marks }, null);
    expect(r.marks).toHaveLength(12);
    expect(r.marks[0].label!.length).toBeLessThanOrEqual(60);
  });
});

describe('tap_at with normalized coordinates', () => {
  let T: typeof import('../src/lib/automationTools');
  let tapAt: jest.Mock;

  beforeEach(() => {
    jest.resetModules();
    tapAt = jest.fn(async () =>
      JSON.stringify({ status: 'success', ok: true, action: 'tap_at', message: 'ok', error_code: null, data: {} }),
    );
    (NativeModules as any).AmitAutomation = {
      tapAt,
      captureScreen: jest.fn(async () =>
        JSON.stringify({ ok: true, error_code: null, message: '', data: { screen_width: 1000, screen_height: 2000 } }),
      ),
    };
    require('../src/lib/automation');
    T = require('../src/lib/automationTools');
  });
  afterEach(() => {
    delete (NativeModules as any).AmitAutomation;
  });

  test('converts 0..1000 picture coordinates to the pixel the gesture needs', async () => {
    await T.executeAutomationTool('tap_at', { x: 500, y: 500, normalized: true });
    expect(tapAt).toHaveBeenCalledWith(500, 1000, false);
  });

  test('plain pixels are untouched', async () => {
    await T.executeAutomationTool('tap_at', { x: 321, y: 654 });
    expect(tapAt).toHaveBeenCalledWith(321, 654, false);
  });

  test('normalized values above 1000 are refused before touching the phone', async () => {
    const r = JSON.parse((await T.executeAutomationTool('tap_at', { x: 1500, y: 10, normalized: true })).content);
    expect(r.ok).toBe(false);
    expect(tapAt).not.toHaveBeenCalled();
  });
});

describe('Gemini Live wire format', () => {
  test('a frame is one JPEG in realtimeInput.video', () => {
    expect(buildGeminiLiveVideoInput('AAAA')).toEqual({
      realtimeInput: { video: { mimeType: 'image/jpeg', data: 'AAAA' } },
    });
  });

  test('scheduling travels inside response, next to result, and only when asked for', () => {
    const withIt: any = toGeminiFunctionResponse({ id: '1', name: 'tap_at' }, { content: 'x' }, 'WHEN_IDLE');
    expect(withIt.response).toEqual({ result: 'x', scheduling: 'WHEN_IDLE' });
    const without: any = toGeminiFunctionResponse({ id: '1', name: 'tap_at' }, { content: 'x' });
    expect(without.response).toEqual({ result: 'x' });
  });

  test('urgent results interrupt, ordinary progress waits for the model to be idle', () => {
    const env = (status: string) => JSON.stringify({ status });
    expect(schedulingForResult('tap_at', env('success'))).toBe('WHEN_IDLE');
    expect(schedulingForResult('tap_at', env('failed'))).toBe('INTERRUPT'); // a miss must be reported at once, never as "done"
    expect(schedulingForResult('open_url', env('timeout'))).toBe('INTERRUPT');
    expect(schedulingForResult('tap_at', env('blocked'))).toBe('INTERRUPT');
    expect(schedulingForResult('tap_at', env('needs_confirmation'))).toBe('INTERRUPT');
    expect(schedulingForResult('request_user_confirmation', env('success'))).toBe('INTERRUPT');
    expect(schedulingForResult('web_search', 'plain text answer')).toBe('WHEN_IDLE');
  });

  test('video sessions get a sliding window; Skydive uses the newer model; no thinking/proactivity flags', async () => {
    const withVideo: any = await buildGeminiLiveSetup({
      model: GEMINI_LIVE_SKYDIVE_MODEL,
      systemInstruction: 'AmitAI',
      video: true,
    });
    expect(withVideo.setup.model).toBe('models/gemini-3.8-live');
    expect(withVideo.setup.contextWindowCompression).toEqual({ slidingWindow: {} });
    expect(JSON.stringify(withVideo)).not.toMatch(/thinking|proactiv/i);

    const plain: any = await buildGeminiLiveSetup({ systemInstruction: 'AmitAI' });
    expect(plain.setup.model).toBe(`models/${GEMINI_LIVE_DEFAULT_MODEL}`);
    expect(plain.setup.contextWindowCompression).toBeUndefined();
  });
});

describe('what the model is told', () => {
  test('exposes exactly the three Skydive tools, each with an object schema', () => {
    expect(SKYDIVE_TOOL_DEFS.map(t => t.function.name)).toEqual([
      'look_at_screen',
      'annotate_screen',
      'clear_annotations',
    ]);
    for (const t of SKYDIVE_TOOL_DEFS) expect((t.function.parameters as any).type).toBe('object');
  });

  test('the prompt teaches the 0..1000 convention, silence when not addressed, and stop on command', () => {
    expect(SKYDIVE_SYSTEM_PROMPT).toMatch(/0 to 1000/);
    expect(SKYDIVE_SYSTEM_PROMPT).toMatch(/silent/i);
    expect(SKYDIVE_SYSTEM_PROMPT).toMatch(/stop_automation/);
    expect(SKYDIVE_SYSTEM_PROMPT).toMatch(/annotate_screen/);
  });

  test('every refusal code has a plain explanation the model can relay', () => {
    for (const code of ['sensitive_screen', 'own_app', 'secure_window', 'capability_missing', 'needs_android_11', 'permission_missing']) {
      expect(explainCaptureFailure(code, '')).not.toBe('');
    }
    expect(explainCaptureFailure('weird', 'native says no')).toBe('native says no');
  });
});

afterAll(() => setLastScreenSize(null));
