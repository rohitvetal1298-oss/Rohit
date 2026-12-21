import { readKey, writeKey } from '../storage/store';
import { addStudy, matchTopics, progress, remainingTopics, shortTopic, syllabusTopics, type DoneMap, type StudyLog, type SyllabusTopic } from './studyCore';
import { fmtDur, localDate, datesBefore } from './usageCore';

export const STUDY_KEY = 'amitai:study:log:v1';
export const DONE_KEY = 'amitai:study:done:v1';

async function readJson<T>(key: string, fallback: T): Promise<T> {
  try {
    const raw = await readKey(key);
    const v = raw ? JSON.parse(raw) : null;
    return v && typeof v === 'object' ? (v as T) : fallback;
  } catch {
    return fallback;
  }
}

export const loadStudy = () => readJson<StudyLog>(STUDY_KEY, {});
export const loadDone = () => readJson<DoneMap>(DONE_KEY, {});

/** Aaj (ya di hui tareekh) ke liye padhai ka samay jodna. Naya kul samay lautata hai. */
export async function logStudy(minutes: number, topic?: string, date: string = localDate(Date.now())): Promise<number> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('तारीख़ 2026-12-14 की तरह दें');
  const next = addStudy(await loadStudy(), date, minutes, topic);
  await writeKey(STUDY_KEY, JSON.stringify(next));
  return next[date].minutes;
}

export type MarkResult =
  | { kind: 'done'; topics: SyllabusTopic[] }
  | { kind: 'ambiguous'; options: SyllabusTopic[] }
  | { kind: 'none' };

/** Bole hue topic ko sylabus se milakar "poora hua" chinhit karna. Saaf na ho to kuchh nahi badalta. */
export async function markTopicDone(query: string, date: string = localDate(Date.now())): Promise<MarkResult> {
  const hits = matchTopics(query);
  if (!hits.length) return { kind: 'none' };
  if (hits.length > 1) return { kind: 'ambiguous', options: hits };
  const done = await loadDone();
  await writeKey(DONE_KEY, JSON.stringify({ ...done, [hits[0].id]: date }));
  return { kind: 'done', topics: hits };
}

export async function unmarkTopic(query: string): Promise<boolean> {
  const hits = matchTopics(query);
  if (hits.length !== 1) return false;
  const done = await loadDone();
  if (!done[hits[0].id]) return false;
  const { [hits[0].id]: _gone, ...rest } = done;
  await writeKey(DONE_KEY, JSON.stringify(rest));
  return true;
}

/** Chat me dikhane layak sthiti: aaj, is hafte, sylabus, baaki topic. */
export async function studyStatusText(now: number = Date.now()): Promise<string> {
  const [log, done] = await Promise.all([loadStudy(), loadDone()]);
  const today = localDate(now);
  const week = [...datesBefore(today, 6), today];
  const wk = week.reduce((n, d) => n + (log[d]?.minutes ?? 0), 0);
  const p = progress(done);
  const left = remainingTopics(done, 2);
  return [
    `आज: ${fmtDur((log[today]?.minutes ?? 0) * 60_000)}`,
    `पिछले 7 दिन: ${fmtDur(wk * 60_000)}`,
    `सिलेबस: ${p.total} में से ${p.done} विषय पूरे (${p.pct} प्रतिशत)`,
    ...p.papers.map(x => `  ${x.name}: ${x.done}/${x.total}`),
    left.length ? `आगे के बाक़ी: ${left.map(t => `${shortTopic(t.text, 40)} (${t.paperShort})`).join('; ')}` : 'सब विषय पूरे हैं।',
  ].join('\n');
}
