/**
 * Padhai tracker: shuddh hissa.
 *
 * Roz kitne ghante padha (aap batate ho, kyunki TV par cast karke padhne se phone ka
 * screen time padhai nahi dikhata), aur sylabus ke kaun se topic ho gaye. Topic wahi hain
 * jo upscCore.ts me GS1 se GS4 ke diye hain, isliye "kitna hissa hua" asli sylabus se naapa jata hai.
 */

import { UPSC_MAINS } from './upscCore';

export interface StudyDay {
  minutes: number;
  topics: string[];
}
export type StudyLog = Record<string, StudyDay>;
/** topic id -> jis tareekh ko poora hua */
export type DoneMap = Record<string, string>;

export interface SyllabusTopic {
  id: string;
  paper: string;
  /** chhota naam: "सामान्य अध्ययन दो" */
  paperShort: string;
  text: string;
}

const GS_IDS = ['gs1', 'gs2', 'gs3', 'gs4'];

/** Sylabus ke saare topic, GS1 se GS4, sthir id ke saath (gs2:5 = GS2 ka 6th). */
export function syllabusTopics(): SyllabusTopic[] {
  const out: SyllabusTopic[] = [];
  for (const p of UPSC_MAINS) {
    if (!GS_IDS.includes(p.id)) continue;
    const paperShort = p.name.split(':')[0].trim();
    p.topics.forEach((t, i) => out.push({ id: `${p.id}:${i}`, paper: p.id, paperShort, text: t }));
  }
  return out;
}

export function addStudy(log: StudyLog, date: string, minutes: number, topic?: string): StudyLog {
  if (!Number.isFinite(minutes) || minutes <= 0) throw new Error('समय शून्य से ज़्यादा होना चाहिए');
  if (minutes > 24 * 60) throw new Error('एक दिन में 24 घंटे से ज़्यादा नहीं हो सकते');
  const cur = log[date] ?? { minutes: 0, topics: [] };
  const topics = topic?.trim() && !cur.topics.includes(topic.trim()) ? [...cur.topics, topic.trim()] : cur.topics;
  return { ...log, [date]: { minutes: Math.min(24 * 60, cur.minutes + Math.round(minutes)), topics } };
}

/** "2 घंटे" ya "1.5" ya 90 minute: ghante aur minute ko jodkar minute me badalna. */
export function toMinutes(hours?: unknown, minutes?: unknown): number {
  const h = Number(hours);
  const m = Number(minutes);
  return Math.round((Number.isFinite(h) ? h * 60 : 0) + (Number.isFinite(m) ? m : 0));
}

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ').trim();
const PAPER_ALIAS: Record<string, string[]> = {
  gs1: ['gs1', 'gs 1', 'जीएस1', 'जीएस 1', 'सामान्य अध्ययन एक', 'सामान्य अध्ययन 1'],
  gs2: ['gs2', 'gs 2', 'जीएस2', 'जीएस 2', 'सामान्य अध्ययन दो', 'सामान्य अध्ययन 2'],
  gs3: ['gs3', 'gs 3', 'जीएस3', 'जीएस 3', 'सामान्य अध्ययन तीन', 'सामान्य अध्ययन 3'],
  gs4: ['gs4', 'gs 4', 'जीएस4', 'जीएस 4', 'सामान्य अध्ययन चार', 'सामान्य अध्ययन 4'],
};
const STOP = new Set(['का', 'की', 'के', 'में', 'और', 'से', 'पर', 'को', 'है', 'हैं', 'topic', 'टॉपिक', 'पूरा', 'हुआ', 'हो', 'गया']);

/**
 * Bole hue topic ko sylabus ki pankti se milana. Shabdon ke milan se ank dete hain;
 * paper ka naam ("GS2") ho to usi paper tak seemit. Ek saaf jeetne wala ho to wahi,
 * warna kai ummeedvaar lauta kar poochhne dete hain.
 */
export function matchTopics(query: string, topics: SyllabusTopic[] = syllabusTopics()): SyllabusTopic[] {
  const q = norm(query);
  if (!q) return [];
  let pool = topics;
  let rest = q;
  for (const [paper, aliases] of Object.entries(PAPER_ALIAS)) {
    for (const a of aliases.map(norm).sort((x, y) => y.length - x.length)) {
      if (rest.includes(a)) {
        pool = topics.filter(t => t.paper === paper);
        rest = rest.replace(a, ' ').trim();
      }
    }
  }
  const words = rest.split(/\s+/).filter(w => w.length > 1 && !STOP.has(w));
  if (!words.length) return pool === topics ? [] : pool;
  const scored = pool
    .map(t => {
      const text = norm(t.text);
      return { t, score: words.reduce((n, w) => n + (text.includes(w) ? 1 : 0), 0) };
    })
    .filter(x => x.score > 0)
    .sort((a, b) => b.score - a.score);
  if (!scored.length) return [];
  const best = scored[0].score;
  const top = scored.filter(x => x.score === best).map(x => x.t);
  return top.slice(0, 6);
}

export interface PaperProgress {
  paper: string;
  name: string;
  done: number;
  total: number;
  pct: number;
}

export function progress(done: DoneMap, topics: SyllabusTopic[] = syllabusTopics()) {
  const papers = new Map<string, PaperProgress>();
  for (const t of topics) {
    const cur = papers.get(t.paper) ?? { paper: t.paper, name: t.paperShort, done: 0, total: 0, pct: 0 };
    cur.total++;
    if (done[t.id]) cur.done++;
    papers.set(t.paper, cur);
  }
  const list = [...papers.values()].map(p => ({ ...p, pct: p.total ? Math.round((p.done / p.total) * 100) : 0 }));
  const total = topics.length;
  const doneN = topics.filter(t => done[t.id]).length;
  return { papers: list, done: doneN, total, pct: total ? Math.round((doneN / total) * 100) : 0 };
}

/** Har paper ke agle `perPaper` baaki topic. */
export function remainingTopics(done: DoneMap, perPaper = 3, topics: SyllabusTopic[] = syllabusTopics()): SyllabusTopic[] {
  const count: Record<string, number> = {};
  const out: SyllabusTopic[] = [];
  for (const t of topics) {
    if (done[t.id]) continue;
    count[t.paper] = (count[t.paper] ?? 0) + 1;
    if (count[t.paper] <= perPaper) out.push(t);
  }
  return out;
}

export const shortTopic = (t: string, max = 60): string => (t.length > max ? `${t.slice(0, max - 1)}…` : t);
