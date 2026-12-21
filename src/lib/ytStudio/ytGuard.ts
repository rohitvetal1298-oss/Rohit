/**
 * Module 8 (YouTube Studio) - global kill-switch.
 *
 * One AsyncStorage flag, `sovereign_paused`. Every phone-side YouTube job (scout, script, critic, dispatch,
 * analytics sync) calls isPaused() / pausedGuard() first and aborts when it is "true".
 * The cloud workflows have their own gate (repo variable YT_PAUSED); setPaused() mirrors to it through an
 * injectable hook that githubBridge registers in a later part, so this file imports nothing from the bridge.
 *
 * Fail-closed: if the flag cannot be read, the job is treated as paused (pausing is always the safe side).
 */
export const PAUSED_KEY = 'sovereign_paused';

export interface YtKV { get(k: string): Promise<string | null>; set(k: string, v: string): Promise<void> }
export type YtLog = (line: string) => void;
export type PauseSync = (paused: boolean) => Promise<void>;

export const ytLog: YtLog = l => { try { console.log(l); } catch { /* ignore */ } };

let cachedKv: YtKV | null = null;
/** AsyncStorage, loaded lazily so pure-logic tests never need the native module. */
export function defaultKv(): YtKV {
  if (cachedKv) return cachedKv;
  const AS = require('@react-native-async-storage/async-storage').default;
  cachedKv = { get: (k: string) => AS.getItem(k), set: (k: string, v: string) => AS.setItem(k, v) };
  return cachedKv;
}

let remoteSync: PauseSync | null = null;
/** githubBridge registers the YT_PAUSED variable sync here (pass null to unregister). */
export function registerPauseSync(fn: PauseSync | null): void { remoteSync = fn; }

export async function isPaused(kv?: YtKV, log: YtLog = ytLog): Promise<boolean> {
  try {
    return (await (kv ?? defaultKv()).get(PAUSED_KEY)) === 'true';
  } catch {
    log('[JarvisYT] pause flag unreadable, treating as paused');
    return true;
  }
}

/** True (and logs) when the job must stop. Usage: if (await pausedGuard('topic scout')) return; */
export async function pausedGuard(label: string, kv?: YtKV, log: YtLog = ytLog): Promise<boolean> {
  if (!(await isPaused(kv, log))) return false;
  log(`[JarvisYT] paused, skipping ${label}`);
  return true;
}

export interface SetPausedResult { ok: boolean; remote: 'synced' | 'skipped' | 'failed' }

export async function setPaused(paused: boolean, kv?: YtKV, log: YtLog = ytLog): Promise<SetPausedResult> {
  try {
    await (kv ?? defaultKv()).set(PAUSED_KEY, paused ? 'true' : 'false');
  } catch {
    log('[JarvisYT] could not save the pause flag');
    return { ok: false, remote: 'skipped' };
  }
  log(`[JarvisYT] kill-switch ${paused ? 'ON (paused)' : 'OFF (running)'}`);
  if (!remoteSync) return { ok: true, remote: 'skipped' };
  try {
    await remoteSync(paused);
    return { ok: true, remote: 'synced' };
  } catch {
    log('[JarvisYT] YT_PAUSED cloud variable not updated (check PAT Variables permission); local flag is set');
    return { ok: true, remote: 'failed' };
  }
}
