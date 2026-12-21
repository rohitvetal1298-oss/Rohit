/**
 * Sovereign · Module 6 — habit timestamps and the predictive pre-fetch window (pure TypeScript).
 *
 * learning.ts keeps one JSON value: for every URL the user usually opens, the last timestamps of that access.
 * From them we learn a "usual access time" (minutes after midnight, clustered over several days) and the
 * pre-fetcher runs the approved recon / watcher check shortly BEFORE that time, so the answer is already cached.
 */
export const HABITS_KEY = 'amitai:habits:v1';
export const MAX_KEYS = 40;
export const MAX_STAMPS = 60;
const DAY = 86_400_000;
export const HISTORY_DAYS = 28;
/** a cluster must come from at least this many different days to count as a habit */
export const MIN_DAYS = 3;
/** accesses within this many minutes of each other belong to the same usual time */
export const CLUSTER_MIN = 25;
/** the pre-fetch happens this long (at most / at least) before the usual time */
export const LEAD_MAX_MIN = 15;
export const LEAD_MIN_MIN = 10;

export type Habits = Record<string, number[]>;

export const habitKeyOf = (url: string): string => {
  try { const u = new URL(url); return `${u.hostname.replace(/^www\./, '').toLowerCase()}${u.pathname.replace(/\/+$/, '')}`; }
  catch { return String(url || '').toLowerCase(); }
};

/** Pure: adds one access. Old stamps, and the least recently used keys, are dropped. */
export function addAccess(h: Habits, key: string, ts: number): Habits {
  if (!key || !(ts > 0)) return h;
  const next: Habits = { ...h, [key]: [...(h[key] ?? []), ts].filter(t => ts - t <= HISTORY_DAYS * DAY).slice(-MAX_STAMPS) };
  const keys = Object.keys(next);
  if (keys.length > MAX_KEYS) {
    keys.sort((a, b) => Math.max(...next[b]) - Math.max(...next[a]));
    for (const k of keys.slice(MAX_KEYS)) delete next[k];
  }
  return next;
}

const minuteOfDay = (ts: number) => { const d = new Date(ts); return d.getHours() * 60 + d.getMinutes(); };
const dayId = (ts: number) => { const d = new Date(ts); return d.getFullYear() * 400 + d.getMonth() * 32 + d.getDate(); };

export interface UsualTime { minuteOfDay: number; days: number; samples: number }

/** Pure: the usual access times of one key (can be several: morning and evening). Most frequent first. */
export function usualTimes(stamps: number[], now: number): UsualTime[] {
  const recent = stamps.filter(t => now - t <= HISTORY_DAYS * DAY && t <= now + DAY);
  const pts = recent.map(t => ({ m: minuteOfDay(t), d: dayId(t) })).sort((a, b) => a.m - b.m);
  const clusters: Array<typeof pts> = [];
  for (const p of pts) {
    const last = clusters[clusters.length - 1];
    if (last && p.m - last[last.length - 1].m <= CLUSTER_MIN) last.push(p); else clusters.push([p]);
  }
  return clusters
    .map(c => ({ minuteOfDay: c[Math.floor(c.length / 2)].m, days: new Set(c.map(x => x.d)).size, samples: c.length }))
    .filter(u => u.days >= MIN_DAYS)
    .sort((a, b) => b.days - a.days);
}

/** ms until the next occurrence of [minuteOfDay] from [now] (today if still ahead, else null: tomorrow is another tick's job). */
export function msUntilToday(minute: number, now: number): number | null {
  const d = new Date(now); d.setHours(0, 0, 0, 0);
  const at = d.getTime() + minute * 60_000;
  return at > now ? at - now : null;
}

export interface DueKey { key: string; minuteOfDay: number; inMin: number; days: number }

/**
 * Pure: keys whose usual time is within the next LEAD_MAX_MIN minutes (and not already in the past).
 * `inMin` >= LEAD_MIN_MIN is the ideal window; a tick that arrives later still runs it (better late than never),
 * and `lastRun` (key -> ts) stops it from running twice for the same usual time.
 */
export function dueForPrefetch(h: Habits, now: number, lastRun: Record<string, number> = {}): DueKey[] {
  const out: DueKey[] = [];
  for (const [key, stamps] of Object.entries(h)) {
    for (const u of usualTimes(stamps, now)) {
      const ms = msUntilToday(u.minuteOfDay, now);
      if (ms == null || ms > LEAD_MAX_MIN * 60_000) continue;
      const ran = lastRun[`${key}@${u.minuteOfDay}`];
      if (ran && now - ran < 20 * 60_000) continue;
      out.push({ key, minuteOfDay: u.minuteOfDay, inMin: Math.round(ms / 60_000), days: u.days });
    }
  }
  return out.sort((a, b) => a.inMin - b.inMin);
}
