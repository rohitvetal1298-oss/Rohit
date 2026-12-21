jest.mock('../src/lib/keyPool', () => ({
  isRotatable: (status: number) => [401, 403, 429].includes(status),
  keyPoolRetryAfterMs: jest.fn(async () => 0),
  markGood: jest.fn(),
  markLimited: jest.fn(async () => {}),
  pickKey: jest.fn(async (keys: string[], _model: string, tried: Set<string>) =>
    keys.find(key => !tried.has(key)) ?? null
  ),
}));

import {
  GeminiLiveSessionManager,
  GEMINI_LIVE_ENDPOINT,
} from '../src/lib/GeminiLiveSessionManager';
import {
  keyPoolRetryAfterMs,
  markLimited,
  pickKey,
} from '../src/lib/keyPool';

class FakeSocket {
  readyState = 0;
  onopen: any = null;
  onmessage: any = null;
  onerror: any = null;
  onclose: any = null;
  sent: string[] = [];
  closed = false;
  constructor(public url: string) {}
  send(data: string) { this.sent.push(data); }
  close(code = 1000, reason = '') {
    this.closed = true;
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }
  open() { this.readyState = 1; this.onopen?.(); }
  message(data: any) { this.onmessage?.({ data: JSON.stringify(data) }); }
}

const KEY_A = 'AIzaTestKey000001';
const KEY_B = 'AIzaTestKey000002';
const MODEL = 'gemini-live-test';

describe('GeminiLiveSessionManager reconnect policy', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (pickKey as jest.Mock).mockImplementation(async (keys, _model, tried) =>
      keys.find((key: string) => !tried.has(key)) ?? null
    );
    (keyPoolRetryAfterMs as jest.Mock).mockResolvedValue(0);
  });

  test('awaits asynchronous setup generation before sending the setup message', async () => {
    const sockets: FakeSocket[] = [];
    let resolveSetup!: (value: Record<string, unknown>) => void;
    const manager = new GeminiLiveSessionManager({
      apiKeys: [KEY_A],
      model: MODEL,
      buildSetup: () => new Promise(resolve => { resolveSetup = resolve; }),
      createSocket: url => {
        const socket = new FakeSocket(url);
        sockets.push(socket);
        return socket as any;
      },
    });

    await manager.connect();
    sockets[0].open();
    await Promise.resolve();
    expect(sockets[0].sent).toHaveLength(0);
    resolveSetup({ setup: { systemInstruction: { parts: [{ text: 'fresh memory' }] } } });
    await new Promise(r => setImmediate(r));   // let the whole async chain settle (independent of how many awaits the manager uses)
    expect(JSON.parse(sockets[0].sent[0]).setup.systemInstruction.parts[0].text).toBe('fresh memory');
    manager.disconnect();
  });

  test('connects with the selected key and sends setup only after WebSocket opens', async () => {
    const sockets: FakeSocket[] = [];
    const buildSetup = jest.fn(() => ({ setup: { model: 'models/gemini-live' } }));
    const manager = new GeminiLiveSessionManager({
      apiKeys: [KEY_A],
      model: MODEL,
      buildSetup,
      createSocket: url => {
        const socket = new FakeSocket(url);
        sockets.push(socket);
        return socket as any;
      },
    });

    await manager.connect();
    expect(sockets).toHaveLength(1);
    expect(sockets[0].url).toContain(GEMINI_LIVE_ENDPOINT);
    expect(sockets[0].url).toContain(encodeURIComponent(KEY_A));
    expect(buildSetup).toHaveBeenCalledTimes(1);
    expect(sockets[0].sent).toHaveLength(0);

    sockets[0].open();
    await Promise.resolve();
    await Promise.resolve();
    expect(JSON.parse(sockets[0].sent[0])).toEqual({ setup: { model: 'models/gemini-live' } });
    manager.disconnect();
  });

  test('rotates to the next key immediately after a 429 error message', async () => {
    const sockets: FakeSocket[] = [];
    const manager = new GeminiLiveSessionManager({
      apiKeys: [KEY_A, KEY_B],
      model: MODEL,
      buildSetup: () => ({ setup: {} }),
      createSocket: url => {
        const socket = new FakeSocket(url);
        sockets.push(socket);
        return socket as any;
      },
    });

    await manager.connect();
    sockets[0].open();
    sockets[0].message({ error: { code: 429, message: 'RESOURCE_EXHAUSTED' } });

    await Promise.resolve();
    await Promise.resolve();
    expect(markLimited).toHaveBeenCalledWith(MODEL, KEY_A, 429, 'RESOURCE_EXHAUSTED');
    expect(sockets).toHaveLength(2);
    expect(sockets[1].url).toContain(encodeURIComponent(KEY_B));
    manager.disconnect();
  });

  test('does not start a second socket when connect is called twice', async () => {
    const sockets: FakeSocket[] = [];
    const manager = new GeminiLiveSessionManager({
      apiKeys: [KEY_A],
      model: MODEL,
      buildSetup: () => ({ setup: {} }),
      createSocket: url => {
        const socket = new FakeSocket(url);
        sockets.push(socket);
        return socket as any;
      },
    });

    await manager.connect();
    await manager.connect();
    expect(sockets).toHaveLength(1);
    manager.disconnect();
  });


  test('retries when the WebSocket handshake never opens', async () => {
    const sockets: FakeSocket[] = [];
    const scheduled: { callback: () => void; delay: number; cancelled: boolean }[] = [];
    const states: string[] = [];
    const manager = new GeminiLiveSessionManager({
      apiKeys: [KEY_A],
      model: MODEL,
      buildSetup: () => ({ setup: {} }),
      createSocket: url => {
        const socket = new FakeSocket(url);
        sockets.push(socket);
        return socket as any;
      },
      schedule: (callback, delay) => {
        scheduled.push({ callback, delay, cancelled: false });
        return scheduled.length as any;
      },
      cancelSchedule: timer => {
        const item = scheduled[Number(timer) - 1];
        if (item) item.cancelled = true;
      },
      onState: state => states.push(state),
    });

    await manager.connect();
    const openWatchdog = scheduled.find(item => item.delay === 15_000 && !item.cancelled);
    expect(openWatchdog).toBeDefined();
    openWatchdog!.callback();
    await Promise.resolve();

    expect(sockets[0].closed).toBe(true);
    expect(states).toContain('waiting');
    manager.disconnect();
  });

  test('retries when setupComplete never arrives after WebSocket opens', async () => {
    const sockets: FakeSocket[] = [];
    const scheduled: { callback: () => void; delay: number; cancelled: boolean }[] = [];
    const states: string[] = [];
    const manager = new GeminiLiveSessionManager({
      apiKeys: [KEY_A],
      model: MODEL,
      buildSetup: () => ({ setup: {} }),
      createSocket: url => {
        const socket = new FakeSocket(url);
        sockets.push(socket);
        return socket as any;
      },
      schedule: (callback, delay) => {
        scheduled.push({ callback, delay, cancelled: false });
        return scheduled.length as any;
      },
      cancelSchedule: timer => {
        const item = scheduled[Number(timer) - 1];
        if (item) item.cancelled = true;
      },
      onState: state => states.push(state),
    });

    await manager.connect();
    sockets[0].open();
    await Promise.resolve();
    await Promise.resolve();
    const setupWatchdog = scheduled.find(item => item.delay === 20_000 && !item.cancelled);
    expect(setupWatchdog).toBeDefined();
    setupWatchdog!.callback();
    await Promise.resolve();

    expect(sockets[0].closed).toBe(true);
    expect(states).toContain('waiting');
    manager.disconnect();
  });

  test('waits for the key pool cooldown when all keys have been tried', async () => {
    (pickKey as jest.Mock).mockResolvedValue(null);
    (keyPoolRetryAfterMs as jest.Mock).mockResolvedValue(12_000);
    const scheduled: { callback: () => void; delay: number }[] = [];
    const manager = new GeminiLiveSessionManager({
      apiKeys: [KEY_A, KEY_B],
      model: MODEL,
      buildSetup: () => ({ setup: {} }),
      createSocket: url => new FakeSocket(url) as any,
      schedule: (callback, delay) => {
        scheduled.push({ callback, delay });
        return 1 as any;
      },
      cancelSchedule: () => {},
    });

    await manager.connect();
    expect(scheduled.some(item => item.delay === 12_000)).toBe(true);
    manager.disconnect();
  });
});
