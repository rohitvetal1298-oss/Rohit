import {
  isRotatable,
  keyPoolRetryAfterMs,
  markGood,
  markLimited,
  pickKey,
} from './keyPool';
import * as KeyPool from './keyPool';
import { geminiLiveFrameToText } from './geminiLiveProtocol';
import { classifyLiveClose } from './liveClose';
import { prewarmRealtimeKey } from './intentPrewarm';

export type GeminiLiveConnectionState =
  | 'connecting'
  | 'connected'
  | 'waiting'
  | 'disconnected'
  | 'error';

export interface GeminiLiveSetupContext {
  /** Number of reconnects after the first connection. */
  reconnectCount: number;
  /** Never expose this value in UI/log callbacks. */
  apiKey: string;
}

export interface GeminiLiveSessionOptions {
  apiKeys: string[];
  model: string;
  /** Build a fresh setup payload on every connection. */
  buildSetup: (context: GeminiLiveSetupContext) => Record<string, unknown> | Promise<Record<string, unknown>>;
  onState?: (state: GeminiLiveConnectionState, message?: string) => void;
  onMessage?: (message: any) => void;
  onError?: (message: string) => void;
  /** Test seam; production uses React Native's global WebSocket. */
  createSocket?: (url: string) => WebSocket;
  /** Test seam; production uses the normal timer. */
  schedule?: (callback: () => void, delayMs: number) => ReturnType<typeof setTimeout>;
  cancelSchedule?: (timer: ReturnType<typeof setTimeout>) => void;
}

const LIVE_ENDPOINT =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

const MAX_NETWORK_BACKOFF_MS = 5_000;
const INITIAL_NETWORK_BACKOFF_MS = 500;
// Separate watchdogs: network handshake and Google's setup acknowledgement.
const WEBSOCKET_OPEN_TIMEOUT_MS = 15_000;
const SETUP_COMPLETE_TIMEOUT_MS = 20_000;

function parseStatus(value: any): number {
  const candidates = [
    value?.error?.code,
    value?.error?.statusCode,
    value?.statusCode,
    value?.code,
  ];
  for (const candidate of candidates) {
    const n = Number(candidate);
    if (Number.isFinite(n) && n >= 400 && n <= 599) return n;
  }
  const raw = typeof value === 'string' ? value : JSON.stringify(value ?? {});
  if (/\b429\b|RESOURCE_EXHAUSTED|quota exceeded|exceeded your (current )?quota|rate.?limit/i.test(raw)) return 429;
  if (/\b401\b|API_KEY_INVALID|API key not valid|unauthenticated/i.test(raw)) return 401;
  if (/\b403\b|permission denied|forbidden/i.test(raw)) return 403;
  return 0;
}

function errorText(value: any): string {
  if (typeof value === 'string') return value;
  return value?.error?.message ?? value?.message ?? value?.reason ?? JSON.stringify(value ?? {});
}

/**
 * Owns exactly one Gemini Live WebSocket at a time.
 *
 * 429 / invalid-key responses rotate through the existing AmitAI key pool.
 * Ordinary network failures retry the current healthy candidate with bounded
 * backoff. If every key is cooling down, it sleeps until the earliest key is
 * eligible instead of hammering Google with repeated 429s.
 */
export class GeminiLiveSessionManager {
  private readonly keys: string[];
  private readonly model: string;
  private readonly options: GeminiLiveSessionOptions;
  private socket: WebSocket | null = null;
  private activeKey: string | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private connectionTimer: ReturnType<typeof setTimeout> | null = null;
  private triedKeys = new Set<string>();
  private reconnectCount = 0;
  private networkBackoffMs = INITIAL_NETWORK_BACKOFF_MS;
  private started = false;
  private endLane: (() => void) | null = null;
  private connectStartedAt = 0;
  private intentionallyStopped = false;
  private retryScheduled = false;
  private setupReady = false;
  // Frames can need an async decode (Blob); handle them strictly in arrival order.
  private frameChain: Promise<void> = Promise.resolve();
  private pendingFrames = 0;

  constructor(options: GeminiLiveSessionOptions) {
    this.options = options;
    this.keys = [...new Set(options.apiKeys.map(k => k.trim()).filter(Boolean))];
    this.model = options.model.trim();
  }

  async connect(): Promise<void> {
    if (this.started) return;
    this.started = true;
    this.intentionallyStopped = false;
    this.endLane?.();
    this.endLane = KeyPool.beginLane?.('realtime') ?? null;   // background work keeps off the voice key while the call is open
    if (!this.keys.length) {
      this.emitState('error', 'Gemini Live API Key उपलब्ध नहीं है। Settings में API Key जोड़ें।');
      return;
    }
    await this.openNextSocket();
  }

  disconnect(): void {
    this.intentionallyStopped = true;
    this.started = false;
    this.endLane?.();
    this.endLane = null;
    this.retryScheduled = false;
    this.setupReady = false;
    if (this.retryTimer) {
      this.cancelTimer(this.retryTimer);
      this.retryTimer = null;
    }
    this.clearConnectionTimer();
    const current = this.socket;
    this.socket = null;
    if (current) {
      current.onopen = null;
      current.onmessage = null;
      current.onerror = null;
      current.onclose = null;
      try {
        current.close(1000, 'User disconnected');
      } catch {}
    }
    this.activeKey = null;
    this.emitState('disconnected');
  }

  isConnected(): boolean {
    return this.setupReady && !!this.socket && this.socket.readyState === 1;
  }

  /** Send an already-formed Gemini Live client message. */
  send(message: Record<string, unknown>): boolean {
    if (!this.isConnected() || !this.socket) return false;
    try {
      this.socket.send(JSON.stringify(message));
      return true;
    } catch (error: any) {
      this.options.onError?.(error?.message ?? 'Gemini Live message भेजा नहीं जा सका।');
      return false;
    }
  }

  private async openNextSocket(): Promise<void> {
    if (!this.started || this.intentionallyStopped || this.socket) return;

    const key = await pickKey(this.keys, this.model, this.triedKeys, 'realtime');
    if (!this.started || this.intentionallyStopped) return;

    if (!key) {
      const waitMs = await keyPoolRetryAfterMs(this.keys, this.model);
      if (!this.started || this.intentionallyStopped) return;
      if (waitMs === null) {
        this.emitState('error', 'Gemini Live के लिए कोई API Key उपलब्ध नहीं है।');
        return;
      }
      // All keys have been attempted in this rotation cycle. Wait for the
      // earliest cooldown, then allow the pool to select them again.
      this.triedKeys.clear();
      this.scheduleRetry(Math.max(250, waitMs), 'waiting', 'सभी API Keys की सीमा पूरी है; उपलब्ध होते ही दोबारा जुड़ेंगे।');
      return;
    }

    this.activeKey = key;
    this.connectStartedAt = Date.now();
    this.setupReady = false;
    this.emitState('connecting', this.reconnectCount ? 'Gemini Live दोबारा कनेक्ट हो रहा है…' : 'Gemini Live से कनेक्ट हो रहा है…');

    // Prepare the first setup payload while the WebSocket handshake is in
    // flight. Previously this work started only after onopen, so the user paid
    // for memory/settings preparation *after* the network connection was ready.
    // Resolve into a value instead of leaving a rejected promise unobserved
    // while the socket is still connecting.
    const setupPromise = Promise.resolve()
      .then(() => this.options.buildSetup({
        reconnectCount: this.reconnectCount,
        apiKey: key,
      }))
      .then(setup => ({ setup, error: null as any }))
      .catch(error => ({ setup: null, error }));

    const url = `${LIVE_ENDPOINT}?key=${encodeURIComponent(key)}`;
    let ws: WebSocket;
    try {
      ws = this.options.createSocket
        ? this.options.createSocket(url)
        : new WebSocket(url);
    } catch (error: any) {
      this.handleConnectionFailure(0, error?.message ?? 'WebSocket शुरू नहीं हो सका।');
      return;
    }
    this.socket = ws;
    this.clearConnectionTimer();
    this.connectionTimer = this.schedule(() => {
      if (this.socket === ws && this.started && !this.setupReady) {
        this.handleConnectionFailure(0, 'Gemini Live WebSocket connection timeout.');
      }
    }, WEBSOCKET_OPEN_TIMEOUT_MS);

    ws.onopen = () => {
      if (this.socket !== ws || !this.started || this.intentionallyStopped) return;
      this.clearConnectionTimer();
      this.connectionTimer = this.schedule(() => {
        if (this.socket === ws && this.started && !this.setupReady) {
          this.handleConnectionFailure(0, 'Gemini Live setupComplete timeout.');
        }
      }, SETUP_COMPLETE_TIMEOUT_MS);
      // Memory/Notes are read asynchronously before setup. Do not block the
      // WebSocket event loop, and never send a late setup on a replaced socket.
      void (async () => {
        if (this.socket !== ws || !this.started || this.intentionallyStopped) {
          try { ws.close(1000, 'Stale connection'); } catch {}
          return;
        }
        try {
          const prepared = await setupPromise;
          if (this.socket !== ws || !this.started || this.intentionallyStopped) {
            try { ws.close(1000, 'Stale setup'); } catch {}
            return;
          }
          if (prepared.error) {
            throw prepared.error;
          }
          ws.send(JSON.stringify(prepared.setup));
        } catch (error: any) {
          if (this.socket === ws) {
            this.handleConnectionFailure(0, error?.message ?? 'Gemini Live setup भेजा नहीं जा सका।');
          }
        }
      })();
    };

    try { (ws as any).binaryType = 'arraybuffer'; } catch {}

    const handlePayload = (payload: any) => {
      if (this.socket !== ws || !this.started) return;
      // Module 7.6: the user started speaking -> warm the key pool (key only, throttled, never throws).
      try { if (payload?.serverContent?.inputTranscription || payload?.serverContent?.interimInputTranscription) prewarmRealtimeKey('partial transcript'); } catch { /* optional */ }
      if (payload?.error) {
        const status = parseStatus(payload);
        const raw = errorText(payload);
        if (status && isRotatable(status, raw)) {
          void this.handleConnectionFailure(status, raw);
          return;
        }
        // Invalid setup/model/payload errors are not network failures. Stop
        // instead of retrying the same bad request forever.
        this.clearConnectionTimer();
        this.options.onError?.(raw);
        this.started = false;
        this.endLane?.();
        this.endLane = null;
        this.intentionallyStopped = true;
        this.setupReady = false;
        this.retryScheduled = false;
        const failed = this.socket;
        this.socket = null;
        if (failed) {
          failed.onopen = null;
          failed.onmessage = null;
          failed.onerror = null;
          failed.onclose = null;
          try { failed.close(1000, 'Non-retryable Gemini Live error'); } catch {}
        }
        this.activeKey = null;
        this.emitState('error', raw);
        return;
      }

      if (payload?.setupComplete) {
        this.clearConnectionTimer();
        this.setupReady = true;
        this.reconnectCount = Math.max(0, this.reconnectCount);
        this.networkBackoffMs = INITIAL_NETWORK_BACKOFF_MS;
        this.triedKeys.clear();
        markGood(this.model, key);
        if (this.connectStartedAt) KeyPool.recordKeyLatency?.(key, this.model, Date.now() - this.connectStartedAt);
        if (this.connectStartedAt) KeyPool.noteModelCall?.(this.model, 'live', true, Date.now() - this.connectStartedAt);
        this.emitState('connected');
      }
      this.options.onMessage?.(payload);
    };

    ws.onmessage = event => {
      if (this.socket !== ws || !this.started) return;
      const data = event.data;
      // Plain text with nothing queued ahead of it is handled immediately.
      if (typeof data === 'string' && this.pendingFrames === 0) {
        let payload: any;
        try {
          payload = JSON.parse(data);
        } catch {
          this.options.onError?.('Gemini Live से अमान्य संदेश मिला।');
          return;
        }
        handlePayload(payload);
        return;
      }
      this.pendingFrames++;
      this.frameChain = this.frameChain
        .then(async () => {
          if (this.socket !== ws || !this.started) return;
          let payload: any;
          try {
            const text = await geminiLiveFrameToText(data);
            payload = JSON.parse(text);
          } catch {
            this.options.onError?.('Gemini Live से अमान्य संदेश मिला।');
            return;
          }
          handlePayload(payload);
        })
        .catch(() => {})
        .finally(() => { this.pendingFrames--; });
    };

    ws.onerror = () => {
      if (this.socket !== ws || !this.started) return;
      // RN may not follow onerror with onclose. Fail over immediately, but do
      // not mark the key as limited because the handshake status is unknown.
      this.options.onError?.('Gemini Live नेटवर्क कनेक्शन में समस्या आई; दोबारा प्रयास होगा।');
      void this.handleConnectionFailure(0, 'Gemini Live WebSocket network error.');
    };

    ws.onclose = event => {
      if (this.socket !== ws || !this.started || this.intentionallyStopped) return;
      this.clearConnectionTimer();
      this.socket = null;
      this.setupReady = false;
      const raw = event?.reason || `WebSocket बंद हुआ (code ${event?.code ?? 0})`;
      // quota / policy / server close codes rotate to the next healthy key too (only that (key, model) pair rests)
      const status = parseStatus(raw) || classifyLiveClose(event?.code, event?.reason);
      void this.handleConnectionFailure(status, raw);
    };
  }

  private async handleConnectionFailure(status: number, raw: string): Promise<void> {
    if (!this.started || this.intentionallyStopped || this.retryScheduled) return;
    this.retryScheduled = true;
    this.clearConnectionTimer();
    const failedSocket = this.socket;
    this.socket = null;
    this.setupReady = false;
    if (failedSocket) {
      failedSocket.onopen = null;
      failedSocket.onmessage = null;
      failedSocket.onerror = null;
      failedSocket.onclose = null;
      try { failedSocket.close(); } catch {}
    }

    const key = this.activeKey;
    this.activeKey = null;
    if (key) raw = String(raw).split(key).join('***');
    const rotate = status > 0 && isRotatable(status, raw) && !!key;
    if (rotate && key) {
      this.triedKeys.add(key);
      KeyPool.noteModelCall?.(this.model, 'live', false, 0);   // a rejected key counts against the model's success rate
      await markLimited(this.model, key, status, raw);
      this.reconnectCount++;
      this.emitState('waiting', status === 429
        ? 'एक API Key की सीमा पूरी हुई; अगली Key से तुरंत जुड़ रहे हैं…'
        : 'API Key में समस्या है; अगली Key से जुड़ रहे हैं…');
      this.retryScheduled = false;
      await this.openNextSocket();
      return;
    }

    this.reconnectCount++;
    const delay = this.networkBackoffMs;
    this.networkBackoffMs = Math.min(MAX_NETWORK_BACKOFF_MS, this.networkBackoffMs * 2);
    this.scheduleRetry(delay, 'waiting', `Gemini Live दोबारा जुड़ेगा। कारण: ${String(raw).slice(0, 160)}`);
  }

  private scheduleRetry(delayMs: number, state: GeminiLiveConnectionState, message: string): void {
    if (!this.started || this.intentionallyStopped || this.retryTimer) {
      this.retryScheduled = false;
      return;
    }
    this.retryScheduled = true;
    this.emitState(state, message);
    this.retryTimer = this.schedule(() => {
      this.retryTimer = null;
      this.retryScheduled = false;
      if (!this.started || this.intentionallyStopped) return;
      void this.openNextSocket();
    }, delayMs);
  }

  private clearConnectionTimer(): void {
    if (!this.connectionTimer) return;
    this.cancelTimer(this.connectionTimer);
    this.connectionTimer = null;
  }

  private schedule(callback: () => void, delayMs: number): ReturnType<typeof setTimeout> {
    return this.options.schedule
      ? this.options.schedule(callback, delayMs)
      : setTimeout(callback, delayMs);
  }

  private cancelTimer(timer: ReturnType<typeof setTimeout>): void {
    if (this.options.cancelSchedule) this.options.cancelSchedule(timer);
    else clearTimeout(timer);
  }

  private emitState(state: GeminiLiveConnectionState, message?: string): void {
    this.options.onState?.(state, message);
  }
}

export const GEMINI_LIVE_ENDPOINT = LIVE_ENDPOINT;
