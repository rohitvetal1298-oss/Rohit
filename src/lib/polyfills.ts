/**
 * Globals the Telegram client library (GramJS) expects from a browser/Node
 * runtime. Imported first in index.js. Everything here is guarded, so it is a
 * no-op for code that does not need it.
 */
import 'react-native-get-random-values'; // crypto.getRandomValues

/**
 * Install the small browser surface GramJS reads in React Native.
 *
 * React Native may expose `globalThis` and `window` as different objects.
 * Defining only globalThis.location is insufficient: GramJS reads
 * `window.location.protocol` while constructing its connection.
 */
export function installTelegramRuntimeGlobals(target: any): void {
  const g = target;
  if (typeof g.Buffer === 'undefined') {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    g.Buffer = require('buffer').Buffer;
  }
  if (typeof g.process === 'undefined') g.process = { env: {} };
  if (typeof g.process.nextTick !== 'function') {
    g.process.nextTick = (fn: (...a: any[]) => void, ...args: any[]) =>
      Promise.resolve().then(() => fn(...args));
  }
  if (!g.process.env) g.process.env = {};

  // In React Native, `window` is not guaranteed to alias globalThis.
  const w: any =
    g.window && (typeof g.window === 'object' || typeof g.window === 'function')
      ? g.window
      : g;
  if (!g.window) g.window = w;

  // Reuse whichever location object already exists, and expose it on both
  // globals. GramJS specifically dereferences window.location.protocol.
  const location =
    w.location ||
    g.location || {
      protocol: 'https:',
      href: 'https://localhost/',
      origin: 'https://localhost',
      host: 'localhost',
      hostname: 'localhost',
      pathname: '/',
      search: '',
      hash: '',
    };
  // A partially implemented location object is also possible in RN shells.
  if (typeof location.protocol !== 'string' || !location.protocol) {
    try {
      location.protocol = 'https:';
    } catch {
      // Fall back to a mutable minimal object if the host object is read-only.
      const fallbackLocation = { protocol: 'https:', href: 'https://localhost/' };
      w.location = fallbackLocation;
      g.location = fallbackLocation;
    }
  }
  if (!w.location) w.location = location;
  if (!g.location) g.location = location;

  // GramJS installs browser lifecycle listeners. RN has no browser events;
  // harmless no-op fallbacks prevent import/connect-time TypeErrors.
  if (typeof w.addEventListener !== 'function') w.addEventListener = () => {};
  if (typeof w.removeEventListener !== 'function') w.removeEventListener = () => {};
  if (w !== g) {
    if (typeof g.addEventListener !== 'function') g.addEventListener = w.addEventListener.bind(w);
    if (typeof g.removeEventListener !== 'function') g.removeEventListener = w.removeEventListener.bind(w);
  }
}

/**
 * GramJS turns every WebSocket frame into bytes with
 * `new Response(frame).arrayBuffer()`. React Native's fetch polyfill does not
 * reliably do that for binary bodies (it can throw "undefined is not a
 * function"), and then Telegram never answers the sign-in. Binary bodies are
 * answered directly here; every other Response behaves exactly as before.
 */
export function installBinaryResponse(target: any): void {
  const Original = target.Response;
  if (typeof Original !== 'function' || Original.__amitBinary) return;
  const isBinary = (b: any) => b instanceof ArrayBuffer || ArrayBuffer.isView(b);
  const toBuffer = (b: any): ArrayBuffer =>
    b instanceof ArrayBuffer
      ? b.slice(0)
      : (b.buffer as ArrayBuffer).slice(b.byteOffset, b.byteOffset + b.byteLength);
  class BinaryResponse extends Original {
    __bin?: ArrayBuffer;
    constructor(body?: any, init?: any) {
      if (isBinary(body)) {
        super(undefined, init);
        this.__bin = toBuffer(body);
      } else {
        super(body, init);
      }
    }
    arrayBuffer(): Promise<ArrayBuffer> {
      return this.__bin ? Promise.resolve(this.__bin) : super.arrayBuffer();
    }
  }
  (BinaryResponse as any).__amitBinary = true;
  target.Response = BinaryResponse;
}

installTelegramRuntimeGlobals(globalThis as any);
installBinaryResponse(globalThis as any);
