import { readKey, writeKey } from '../storage/store';
import { Settings } from '../types';
import { calendarLooksConnected, createEvent, warmCalendar } from './calendar';
import { driveLooksConnected, warmDrive } from './drive';
import { upsertDriveNote } from './driveNotes';
import { addSchedule, loadSchedules, parseWhen, removeSchedule, type Schedule } from './schedules';
import { createTask, tasksLooksConnected, warmTasks } from './tasks';
import { localDate } from './usageCore';
import {
  Card,
  NOTEBOOK_TITLE,
  RevItem,
  buildMistake,
  buildTopic,
  dueOn,
  dueSummary,
  entryText,
  entryTitle,
  eventTimes,
  findMistake,
  renderNotebook,
  restartMistake,
} from './revisionCore';

export const REV_KEY = 'amitai:revision:items:v1';

export async function loadRevisions(): Promise<RevItem[]> {
  try {
    const raw = await readKey(REV_KEY);
    const v = raw ? JSON.parse(raw) : [];
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

const saveRevisions = (items: RevItem[]) => writeKey(REV_KEY, JSON.stringify(items.slice(-1500)));

export type Where = 'auto' | 'tasks' | 'calendar' | 'both';

/** Kaun si Google service chalu aur jodi hui hai (settings ka switch aur sign-in dono). */
export function targets(settings: Settings, where: Where = 'auto'): { tasks: boolean; calendar: boolean } {
  const t = !!settings.toolsTasks && tasksLooksConnected();
  const c = !!settings.toolsCalendar && calendarLooksConnected();
  if (where === 'tasks') return { tasks: t, calendar: false };
  if (where === 'calendar') return { tasks: false, calendar: c };
  if (where === 'both') return { tasks: t, calendar: c };
  return t ? { tasks: true, calendar: false } : { tasks: false, calendar: c };
}

export interface PushResult {
  created: number;
  /** bache hue padav jo abhi nahi ban paye */
  pending: number;
  where: string;
  errors: string[];
}

/**
 * Item ke jin padavon ki entry abhi nahi bani, unki Tasks/Calendar me banana.
 * Beete hue din ki entry nahi banti (Tasks me purani due bekaar hai). Jo nahi ban paya
 * wo pending rehta hai aur roz subah ka job dobara koshish karta hai.
 */
export async function pushItem(settings: Settings, item: RevItem, where: Where = 'auto', today: string = localDate(Date.now())): Promise<{ item: RevItem; result: PushResult }> {
  await Promise.all([warmTasks().catch(() => {}), warmCalendar().catch(() => {})]);
  const tg = targets(settings, where);
  const res: PushResult = { created: 0, pending: 0, where: [tg.tasks ? 'Tasks' : '', tg.calendar ? 'Calendar' : ''].filter(Boolean).join(' और ') || 'कहीं नहीं', errors: [] };
  const steps = [...item.steps];
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i];
    if (s.due < today) continue;
    const needTask = tg.tasks && !s.task;
    const needEvent = tg.calendar && !s.event;
    if (!needTask && !needEvent) continue;
    const title = entryTitle(item, s);
    const text = entryText(item, i);
    let next = { ...s };
    if (needTask) {
      try {
        const t = await createTask({ title, notes: text, due: s.due });
        next = { ...next, task: t.id ?? 'ok' };
        res.created++;
      } catch (e: any) {
        res.errors.push(`Tasks: ${e?.message ?? 'नहीं बना'}`);
        res.pending++;
      }
    }
    if (needEvent) {
      try {
        const { start, end } = eventTimes(s.due, new Date().getTimezoneOffset());
        const ev = await createEvent({ title, description: text, start, end });
        next = { ...next, event: ev.id ?? 'ok' };
        res.created++;
      } catch (e: any) {
        res.errors.push(`Calendar: ${e?.message ?? 'नहीं बना'}`);
        res.pending++;
      }
    }
    steps[i] = next;
  }
  if (!tg.tasks && !tg.calendar) res.pending = steps.filter(s => s.due >= today).length;
  return { item: { ...item, steps }, result: res };
}

export async function saveTopic(
  settings: Settings,
  a: { title: string; paper?: string; cards: Card[]; where?: Where },
  now: number = Date.now(),
): Promise<{ item: RevItem; result: PushResult }> {
  const created = localDate(now);
  const built = buildTopic({ title: a.title, paper: a.paper, cards: a.cards, now, created });
  const { item, result } = await pushItem(settings, built, a.where, created);
  await saveRevisions([...(await loadRevisions()), item]);
  return { item, result };
}

export interface MistakeSaved {
  item: RevItem;
  result: PushResult;
  repeat: boolean;
  notebook: 'updated' | string;
}

export async function saveMistake(
  settings: Settings,
  a: { question: string; options: string[]; yours?: string; correct: string; why?: string; paper?: string; topic?: string; where?: Where },
  now: number = Date.now(),
): Promise<MistakeSaved> {
  const created = localDate(now);
  const fresh = buildMistake({ ...a, now, created });
  const all = await loadRevisions();
  const idx = findMistake(all, fresh.mistake!.question);
  const base = idx >= 0 ? restartMistake(all[idx], fresh) : fresh;
  const { item, result } = await pushItem(settings, base, a.where, created);
  const next = idx >= 0 ? all.map((x, i) => (i === idx ? item : x)) : [...all, item];
  await saveRevisions(next);
  const notebook = await updateNotebook(settings, next, created);
  return { item, result, repeat: idx >= 0, notebook };
}

/** "गलती की कॉपी" ko Drive me naye sire se likhna. Sach ka srot ye ऐप hai, Drive uski copy hai. */
export async function updateNotebook(_settings: Settings, items?: RevItem[], today: string = localDate(Date.now())): Promise<'updated' | string> {
  await warmDrive().catch(() => {});
  if (!driveLooksConnected()) return 'ड्राइव जुड़ा नहीं है';
  try {
    await upsertDriveNote(NOTEBOOK_TITLE, renderNotebook(items ?? (await loadRevisions()), today));
    return 'updated';
  } catch (e: any) {
    return e?.message ?? 'ड्राइव में नहीं गया';
  }
}

/** Roz subah: jo entry nahi ban paayi unhe banana, phir aaj ke dohrav ka saar. */
export async function runRevisionDaily(settings: Settings, now: number = Date.now()): Promise<{ ok: boolean; summary: string; synced: number }> {
  const today = localDate(now);
  let items = await loadRevisions();
  let synced = 0;
  const next: RevItem[] = [];
  for (const it of items) {
    if (it.steps.some(s => s.due >= today && (!s.task && !s.event))) {
      const r = await pushItem(settings, it, 'auto', today);
      synced += r.result.created;
      next.push(r.item);
    } else next.push(it);
  }
  items = next;
  if (synced) await saveRevisions(items);
  const due = dueOn(items, today);
  return { ok: true, summary: `${dueSummary(due)}${synced ? ` (${synced} नई एंट्री बनाई)` : ''}`, synced };
}

export interface RevCounts {
  topicsAdded: number;
  mistakesAdded: number;
  mistakesTotal: number;
  dueToday: number;
}

export function countRevisions(items: RevItem[], dates: string[], today: string): RevCounts {
  const set = new Set(dates);
  return {
    topicsAdded: items.filter(i => i.kind === 'topic' && set.has(i.created)).length,
    mistakesAdded: items.filter(i => i.kind === 'mistake' && set.has(i.created)).length,
    mistakesTotal: items.filter(i => i.kind === 'mistake').length,
    dueToday: dueOn(items, today).length,
  };
}

/* --------------------------- roz subah 7 baje ka job --------------------------- */


export const REVISION_JOB = {
  title: 'आज का दोहराव',
  prompt: 'रोज़ सुबह 7 बजे आज दोहराने वाले विषय और गलत प्रश्न बताओ',
  when: 'every day at 07:00',
};

export async function findRevisionSchedule(): Promise<Schedule | undefined> {
  return (await loadSchedules()).find(s => s.kind === 'revision');
}

export async function enableRevisionJob(now: number = Date.now()): Promise<Schedule> {
  const parsed = parseWhen(REVISION_JOB.when, now);
  if (!parsed.ok) throw new Error(parsed.error ?? 'समय समझ नहीं आया');
  const old = await findRevisionSchedule();
  if (old) await removeSchedule(old.id);
  return addSchedule({ title: REVISION_JOB.title, prompt: REVISION_JOB.prompt, when: REVISION_JOB.when, parsed, kind: 'revision', now });
}

export async function disableRevisionJob(): Promise<void> {
  const old = await findRevisionSchedule();
  if (old) await removeSchedule(old.id);
}
