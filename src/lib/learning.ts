import { readKey, writeKey, uid } from '../storage/store';
import { addNote, loadNotes, updateNote } from './memory';
import { addSchedule, loadSchedules, parseWhen } from './schedules';
import { routeStats, type RouteView } from './routeStats';
import { HABITS_KEY, addAccess, habitKeyOf, type Habits } from './habitCore';

export type FeedbackRating = 'up' | 'down';
export interface LearningFeedback {
  id: string;
  messageId: string;
  rating: FeedbackRating;
  correction?: string;
  createdAt: number;
}

const FEEDBACK_KEY = 'amitai:learning-feedback:v1';
const REFLECTION_KEY = 'amitai:learning-reflection:last:v1';
const MAX_FEEDBACK = 200;
const MAX_CORRECTIONS = 5;

// Never retain credentials, one-time codes, or likely secret-bearing strings.
const SENSITIVE = /(?:password|passwd|passcode|otp|one[- ]?time(?:\s+password|\s+code)?|api[_ -]?key|access[_ -]?token|refresh[_ -]?token|secret|token|cvv|cvc|\bpin\b|पासवर्ड|ओटीपी|गुप्त कोड)\s*(?:(?:is|है)\s*)?[:=\-]?\s*\S+|\b(?:sk-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|Bearer\s+\S+|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/i;
const clean = (value: string) => value.replace(/\s+/g, ' ').trim().slice(0, 500);

export async function loadLearningFeedback(): Promise<LearningFeedback[]> {
  try {
    const raw = await readKey(FEEDBACK_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter(x => x && typeof x.messageId === 'string') : [];
  } catch {
    return [];
  }
}

export async function saveMessageFeedback(
  messageId: string,
  rating: FeedbackRating,
  correction?: string,
): Promise<void> {
  const list = await loadLearningFeedback();
  const safeCorrection = correction ? clean(correction) : undefined;
  const entry: LearningFeedback = {
    id: uid(), messageId, rating,
    ...(safeCorrection && !SENSITIVE.test(safeCorrection) ? { correction: safeCorrection } : {}),
    createdAt: Date.now(),
  };
  const next = [...list.filter(x => x.messageId !== messageId), entry].slice(-MAX_FEEDBACK);
  await writeKey(FEEDBACK_KEY, JSON.stringify(next));
  if (entry.correction) {
    await addNote(`My rule (from correction): ${entry.correction}`);
  }
}

/** Ensure Android AlarmManager has one recurring Sunday-evening reflection. */
export async function ensureWeeklyLearningSchedule(): Promise<void> {
  const schedules = await loadSchedules();
  if (schedules.some(s => s.kind === 'learning')) return;
  const parsed = parseWhen('every Sunday at 9pm');
  if (!parsed.ok) return;
  await addSchedule({
    title: 'Jarvis weekly learning reflection',
    prompt: 'Review explicit user corrections saved locally and update My Rules.',
    when: 'Every Sunday at 9:00 PM',
    parsed,
    kind: 'learning',
  });
}

/**
 * A lightweight weekly reflection. It only uses explicit user corrections,
 * never raw chat transcripts or assistant answers. Runs when the app opens or
 * returns to foreground; no hidden always-on service is required.
 */
export async function runWeeklyReflection(now = Date.now()): Promise<{ created: number; skipped: boolean }> {
  try {
    const raw = await readKey(REFLECTION_KEY);
    const last = raw ? Number(raw) : 0;
    if (Number.isFinite(last) && now - last < 7 * 24 * 60 * 60 * 1000) {
      return { created: 0, skipped: true };
    }
    const feedback = await loadLearningFeedback();
    const since = now - 7 * 24 * 60 * 60 * 1000;
    const corrections = feedback
      .filter(x => x.createdAt >= since && x.correction && !SENSITIVE.test(x.correction))
      .map(x => clean(x.correction!));
    const unique = [...new Set(corrections)].slice(-MAX_CORRECTIONS);
    if (unique.length) {
      const notes = await loadNotes();
      const existing = notes.find(n => n.text.startsWith('My rules (weekly reflection):'));
      const ruleText = `My rules (weekly reflection):\n${unique.map((x, i) => `${i + 1}. ${x}`).join('\n')}`;
      if (existing) {
        await updateNote(existing.id, ruleText);
      } else {
        await addNote(ruleText);
      }
    }
    // Do not consume the weekly window when there was nothing to learn. A
    // correction submitted later in the week can then be picked up on the
    // next foreground check instead of waiting another seven days.
    if (unique.length) await writeKey(REFLECTION_KEY, String(now));
    return { created: unique.length, skipped: false };
  } catch {
    return { created: 0, skipped: true };
  }
}


/* ------------- adaptive routing telemetry: rolling (model, taskType) latency + success (Module 3) ------------- */

const ROUTE_KEY = 'amitai:route-stats:v1';
const ROUTE_SAVE_EVERY = 5;
const ROUTE_SAVE_MIN_GAP_MS = 10_000;
let routeLoaded: Promise<void> | null = null;
let routeSince = 0;
let routeSavedAt = 0;

/** Loads the saved telemetry once (samples recorded before the load finished are kept). Never throws. */
export function loadRouteTelemetry(): Promise<void> {
  routeLoaded ??= (async () => {
    try { const raw = await readKey(ROUTE_KEY); if (raw) routeStats.restore(raw); } catch { /* telemetry is optional */ }
  })();
  return routeLoaded;
}

/** Writes the telemetry now (also called by the throttle below). Never throws. */
export async function saveRouteTelemetry(): Promise<void> {
  routeSince = 0; routeSavedAt = Date.now();
  try { await writeKey(ROUTE_KEY, routeStats.serialize()); } catch { /* ignore */ }
}

/**
 * One finished model call. Cheap and synchronous for the caller. Saving is throttled (every 5 calls AND at most every 10 s)
 * with no timers, so a burst of PDF chunks does not hammer storage and nothing keeps the JS thread alive. keyPool.noteModelCall
 * feeds the same shared object, so the hook below saves those samples too.
 */
export function recordRoute(model: string, taskType: string, ok: boolean, ms: number): void {
  routeStats.record(model, taskType, ok, ms);
}

routeStats.setOnChange(() => {
  if (++routeSince >= ROUTE_SAVE_EVERY && Date.now() - routeSavedAt >= ROUTE_SAVE_MIN_GAP_MS) void saveRouteTelemetry();
});
void loadRouteTelemetry();

/** The user's ladder, fastest reliable model first for this task type. Without enough data it returns the ladder unchanged. */
export async function preferredModels(ladder: string[], taskType: string): Promise<string[]> {
  await loadRouteTelemetry();
  return routeStats.rank(ladder, taskType);
}

export const routeTelemetryReport = (): RouteView[] => routeStats.views();
export function __resetRouteTelemetry(): void { routeStats.reset(); routeLoaded = null; routeSince = 0; routeSavedAt = 0; }


/* ------------- habit timestamps (Module 6): when does the user usually open which page? ------------- */

const HABIT_URLS_KEY = 'amitai:habits:urls:v1';

/** Records one user-initiated access to a page (a voice / share / tool mission, not an automatic watcher). Never throws. */
export async function recordHabit(url: string, now = Date.now()): Promise<void> {
  try {
    if (!/^https?:\/\//i.test(url)) return;
    const key = habitKeyOf(url);
    const habits = addAccess(await loadHabits(), key, now);
    await writeKey(HABITS_KEY, JSON.stringify(habits));
    const urls = await loadHabitUrls();
    if (urls[key] !== url) { urls[key] = url.slice(0, 500); await writeKey(HABIT_URLS_KEY, JSON.stringify(urls)); }
  } catch { /* habits are a convenience */ }
}

export async function loadHabits(): Promise<Habits> {
  try { const v = JSON.parse((await readKey(HABITS_KEY)) || '{}'); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch { return {}; }
}

export async function loadHabitUrls(): Promise<Record<string, string>> {
  try { const v = JSON.parse((await readKey(HABIT_URLS_KEY)) || '{}'); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch { return {}; }
}
