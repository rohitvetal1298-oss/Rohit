/**
 * Module 8 - the YouTube self-learning store (separate from learning.ts, which is untouched).
 * AsyncStorage key amitai:yt:learning:v1 = { avoidHookStyles[], sharpenBeat1, followUpQueue[], lastSyncedAt }.
 * The cloud analytics job writes learning_feedback.json; analyticsLoop merges it in here with mergeLearning().
 */
import { defaultKv, ytLog, type YtKV, type YtLog } from './ytGuard';

export const YT_LEARNING_KEY = 'amitai:yt:learning:v1';
export const MAX_AVOID_STYLES = 30;
export const MAX_FOLLOW_UPS = 20;
const MAX_TEXT = 120;

export interface YtLearning {
  avoidHookStyles: string[];
  sharpenBeat1: boolean;
  followUpQueue: string[];
  lastSyncedAt: number;
}

export const emptyLearning = (): YtLearning => ({ avoidHookStyles: [], sharpenBeat1: false, followUpQueue: [], lastSyncedAt: 0 });

const cleanList = (v: unknown, max: number): string[] => {
  if (!Array.isArray(v)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const x of v) {
    const s = String(x ?? '').trim().slice(0, MAX_TEXT);
    const key = s.toLowerCase();
    if (!s || seen.has(key)) continue;
    seen.add(key);
    out.push(s);
    if (out.length >= max) break;
  }
  return out;
};

/** Pure: anything stored or downloaded becomes a valid, bounded YtLearning. */
export function normalizeLearning(raw: unknown): YtLearning {
  const o: any = raw && typeof raw === 'object' ? raw : {};
  const ts = Number(o.lastSyncedAt);
  return {
    avoidHookStyles: cleanList(o.avoidHookStyles, MAX_AVOID_STYLES),
    sharpenBeat1: o.sharpenBeat1 === true,
    followUpQueue: cleanList(o.followUpQueue, MAX_FOLLOW_UPS),
    lastSyncedAt: Number.isFinite(ts) && ts > 0 ? ts : 0,
  };
}

/** Pure: cloud entries come first (newest information), then what the phone already had. */
export function mergeLearning(local: YtLearning, cloud: unknown, now: number): YtLearning {
  const c = normalizeLearning(cloud);
  return {
    avoidHookStyles: cleanList([...c.avoidHookStyles, ...local.avoidHookStyles], MAX_AVOID_STYLES),
    sharpenBeat1: local.sharpenBeat1 || c.sharpenBeat1,
    followUpQueue: cleanList([...local.followUpQueue, ...c.followUpQueue], MAX_FOLLOW_UPS),
    lastSyncedAt: Math.max(local.lastSyncedAt, c.lastSyncedAt, now),
  };
}

export function addAvoidHookStyle(l: YtLearning, style: string): YtLearning {
  return { ...l, avoidHookStyles: cleanList([style, ...l.avoidHookStyles], MAX_AVOID_STYLES), sharpenBeat1: true };
}

/** Takes the next follow-up topic off the queue. */
export function popFollowUp(l: YtLearning): { next: string | null; learning: YtLearning } {
  const [next, ...rest] = l.followUpQueue;
  return { next: next ?? null, learning: { ...l, followUpQueue: rest } };
}

/** Plain-text hint for the script writer. Empty string = nothing learned yet. */
export function learningPromptHint(l: YtLearning): string {
  const parts: string[] = [];
  if (l.avoidHookStyles.length) parts.push(`Do not open with these hook styles (they lost viewers): ${l.avoidHookStyles.slice(0, 8).join('; ')}.`);
  if (l.sharpenBeat1) parts.push('Beat 1 must be sharper: a single bizarre action in the first 2 seconds, zero explanation.');
  return parts.join(' ');
}

export async function loadLearning(kv?: YtKV): Promise<YtLearning> {
  try {
    const raw = await (kv ?? defaultKv()).get(YT_LEARNING_KEY);
    return raw ? normalizeLearning(JSON.parse(raw)) : emptyLearning();
  } catch { return emptyLearning(); }
}

export async function saveLearning(l: YtLearning, kv?: YtKV, log: YtLog = ytLog): Promise<boolean> {
  try {
    await (kv ?? defaultKv()).set(YT_LEARNING_KEY, JSON.stringify(normalizeLearning(l)));
    return true;
  } catch {
    log('[JarvisYT] could not save the learning store');
    return false;
  }
}
