import { NativeModules } from 'react-native';
import { LaneGate, LANE_INTERACTIVE, UNKNOWN_DEVICE, type Admission, type DeviceState, type Lane } from './laneScheduler';
import { PROVIDERS, type Settings } from '../types';
import { routeStats } from './routeStats';
import { parseModelLadder } from './modelLadder';
import { deviceProfile } from './deviceGate';

/**
 * API-key rotation.
 *
 * Works ONLY at the request layer: it decides which key goes into the
 * Authorization header. Chat history, memory notes, schedules, UPSC tracker
 * and every other feature never see a key, so rotating cannot affect them.
 *
 * A key that hits a limit is put on a cooldown (per model) and the same
 * request is retried at once with the next key. Cooldowns are stored under a
 * short fingerprint, never the key itself.
 */

import { KeyMatrix, COOLDOWN_429_MS, COOLDOWN_503_MS, classifyStatus, type ReportResult } from './keyMatrix';
export { COOLDOWN_429_MS, COOLDOWN_503_MS };

const native = NativeModules.AmitVoice;
const STORE = 'amitai:keypool:v1';

/** The shared (key, model) matrix. Chat, Gemini Live, long PDFs, lecture notes and the web agent all rotate through this one object. */
const matrix = new KeyMatrix({
  log: line => { try { console.log(line); } catch {} },
  onChange: () => healthListeners.forEach(f => f()),
});

/* ------------------------------ priority lanes ------------------------------ */

let device: DeviceState = UNKNOWN_DEVICE;
let deviceAt = 0;
const DEVICE_TTL_MS = 20_000;

/** One cheap read of battery + RAM + busy foreground app (cached 20 s). Any failure leaves the state "unknown", which never pauses anything. */
export async function refreshDeviceState(force = false): Promise<DeviceState> {
  const t = Date.now();
  if (!force && t - deviceAt < DEVICE_TTL_MS) return device;
  deviceAt = t;
  const next: DeviceState = { ...UNKNOWN_DEVICE };
  try {
    const p = await deviceProfile(force);   // Module 6: deviceGate reads battery, RAM and the foreground app
    next.batteryPct = p.batteryPct; next.charging = p.charging; next.availMb = p.availMb; next.lowMemory = p.lowMemory;
    next.heavyForeground = p.heavyForeground ?? null;
  } catch {}
  device = next;
  return device;
}

/** REALTIME (Live voice) > INTERACTIVE (web agent / Shizuku step) > BACKGROUND (watchers, bulk PDFs). */
export const lanes = new LaneGate({
  matrix,
  device: () => device,
  log: line => { try { console.log(line); } catch {} },
});

/** Marks a lane busy (a Live socket is open, a step is running). Returns the function that ends it - call it once. */
export function beginLane(lane: Lane): () => void {
  return lanes.begin(lane);
}

/** How long a key took to answer (Live: connect -> setup complete). The REALTIME lane prefers the fastest healthy key. */
export function recordKeyLatency(key: string, model: string, ms: number): void {
  lanes.recordLatency(key, model, ms);
}

/** Task types the adaptive router tells apart (learning.ts keeps the numbers). */
export type TaskType = 'chat' | 'live' | 'docsum' | 'webagent' | 'background';

/** One finished call for the adaptive router: how long it took and whether it worked. Never throws, never blocks. */
export function noteModelCall(model: string, taskType: TaskType, ok: boolean, ms: number): void {
  try { routeStats.record(model.replace(/^models\//, ''), taskType, ok, ms); } catch {}
}

/** The model ladder from Settings (one editable list for every Gemini task), ordered fastest reliable first for this task type. */
export function ladderFor(settings: Pick<Settings, 'webAgentModels'>, taskType: TaskType): string[] {
  const ladder = parseModelLadder(settings.webAgentModels);
  try { return routeStats.rank(ladder, taskType); } catch { return ladder; }
}

/** For bulk schedulers: may a background request start now, and which keys must it leave to voice? */
export async function backgroundAdmit(keys: string[], model: string): Promise<Admission> {
  await ensureLoaded();
  await refreshDeviceState();
  return lanes.admitBackground(keys, model);
}
export const laneAdmitter = (model: string) => (keys: string[]) => backgroundAdmit(keys, model);

let loaded = false;
let loading: Promise<void> | null = null;

/** Preload persisted cooldown state while other startup work is running. */
export async function warmKeyPool(): Promise<void> {
  await ensureLoaded();
}

async function ensureLoaded(): Promise<void> {
  if (loaded) return;
  if (loading) return loading;
  loading = (async () => {
    try {
      const raw = await native?.loadJson?.(STORE);
      if (raw) matrix.restore(raw);
    } catch {
      // Storage failure must not prevent voice from starting; the in-memory
      // pool remains usable and a later process start can retry the read.
    } finally {
      loaded = true;
      loading = null;
    }
  })();
  return loading;
}

function persist(): void {
  try {
    native?.saveJson?.(STORE, matrix.serialize());
  } catch {}
}

const healthListeners = new Set<() => void>();
/** Fires whenever a key is benched or cleared (by a chat request or a test). */
export function onKeyHealthChange(fn: () => void): () => void {
  healthListeners.add(fn);
  return () => {
    healthListeners.delete(fn);
  };
}

/** "key1, key2\nkey3" → ['key1','key2','key3'] (trimmed, de-duplicated). */
export function parseKeys(text: string | undefined): string[] {
  if (!text) return [];
  const seen = new Set<string>();
  for (const k of text.split(/[\s,;]+/)) {
    const t = k.trim();
    if (t.length >= 8) seen.add(t);
  }
  return [...seen];
}

/** Vault slot of the endpoint in use (same naming as the Settings screen). */
export const providerNameOf = (baseUrl: string) =>
  PROVIDERS.find(p => p.url === baseUrl)?.name ?? 'custom';

/** The key in the main field first, then the extra ones for this endpoint. */
export function keysFor(settings: Settings): string[] {
  const providerName = providerNameOf(settings.baseUrl);
  const extra = parseKeys(settings.extraKeys?.[providerName]);
  return [...new Set([settings.apiKey, ...extra].filter(Boolean))];
}

/** Next usable key for `model` (round-robin), skipping `tried`, invalid keys and (key, model) pairs that are resting. */
export async function pickKey(
  keys: string[],
  model: string,
  tried: Set<string>,
  lane: Lane = LANE_INTERACTIVE,
): Promise<string | null> {
  await ensureLoaded();
  if (lane === LANE_INTERACTIVE) return matrix.pick(keys, model, tried);   // unchanged round-robin for chat / web agent
  await refreshDeviceState();
  return lanes.pick(lane, keys, model, tried).key;
}

export function markGood(model: string, key: string): void {
  matrix.markGood(model, key);
}

/** Errors that mean "this key is spent, bad or the model is busy — try another", not "request is wrong". */
export function isRotatable(status: number, text: string): boolean {
  if (status === -1) return false; // user pressed stop
  if (status === 429 || status === 401 || status === 403 || status === 503) return true;
  return classifyStatus(status, text) !== 'other';
}

/**
 * Learns from one failed call and tells the caller what to do next: 429 rests only that (key, model) for 45 s (or Google's hint),
 * 503 rests it 20 s and says `switchModel` once two keys were busy, 401/403 flags the key invalid for every model.
 */
export async function reportKeyOutcome(
  model: string,
  key: string,
  status: number,
  raw: string,
  keyCount?: number,
): Promise<ReportResult> {
  await ensureLoaded();
  const r = matrix.report(model, key, status, raw, keyCount);
  persist();
  return r;
}

export async function markLimited(
  model: string,
  key: string,
  status: number,
  raw: string,
): Promise<void> {
  await reportKeyOutcome(model, key, status, raw);
}

/** First model after `current` in the ladder that has a ready key (the 503 fast-switch), or null. */
export async function nextLadderModel(ladder: string[], current: string, keys: string[]): Promise<string | null> {
  await ensureLoaded();
  return matrix.nextModel(ladder, current, keys);
}

/**
 * How long a live connection should wait before retrying when every key is
 * cooling down. Returns 0 when at least one key is ready, null when no keys
 * were configured. This deliberately does not probe a cooling key early:
 * Live WebSocket reconnects must not create a rapid 429 loop.
 */
export async function keyPoolRetryAfterMs(
  keys: string[],
  model: string,
): Promise<number | null> {
  await ensureLoaded();
  return matrix.retryAfterMs(keys, model);
}

/** For the settings screen: how many of these keys are usable right now. */
export async function readyCount(keys: string[], model: string): Promise<number> {
  await ensureLoaded();
  return matrix.readyCount(keys, model);
}

/* ---------------------- (key, model) pair cooldowns (web agent) ---------------------- */

/** Rests ONE (key, model) pair for `ms`; the key stays usable on every other model. Never shortens a longer rest. */
export async function markPairCooldown(model: string, key: string, ms: number): Promise<void> {
  await ensureLoaded();
  matrix.restPair(model, key, ms);
  persist();
}

/** For the native web agent: per model, the milliseconds each key (by index in `keys`) still has to rest; 0 = ready. */
export async function pairCooldownSnapshot(keys: string[], models: string[]): Promise<Record<string, number[]>> {
  await ensureLoaded();
  return matrix.snapshot(keys, models);
}

/** Saves the cooldowns the native agent set during a task ([{keyIndex, model, ms}]) back into the shared pool. */
export async function applyNativeCooldowns(keys: string[], events: unknown): Promise<void> {
  if (!Array.isArray(events)) return;
  for (const e of events) {
    const key = keys[Number((e as any)?.keyIndex)];
    const model = String((e as any)?.model ?? '');
    const ms = Number((e as any)?.ms);
    if (key && model && ms > 0) await markPairCooldown(model, key, ms);
  }
}

export async function resetKeyPool(): Promise<void> {
  matrix.reset();
  persist();
}

/** After a live test: teach the pool what the test just learned. */
export async function recordHealth(
  model: string,
  key: string,
  state: 'ok' | 'bad' | 'limited' | 'error',
  raw = '',
): Promise<void> {
  await ensureLoaded();
  if (state === 'ok') {
    matrix.clear(model, key);
    persist();
  } else if (state === 'bad') {
    await markLimited(model, key, 401, raw);
  } else if (state === 'limited') {
    await markLimited(model, key, 429, raw);
  }
}

export interface KeyLive {
  key: string;
  /** ms still to wait before this key is used again; 0 = ready */
  coolingMs: number;
  /** the key the next request will use */
  active: boolean;
}

/** For the settings screen: what the pool would do right now. */
export async function keyStates(keys: string[], model: string): Promise<KeyLive[]> {
  await ensureLoaded();
  return matrix.states(keys, model);
}
