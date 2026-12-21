import { addSchedule, loadSchedules, parseWhen, removeSchedule, type Schedule, type ScheduleKind } from './schedules';

/**
 * Padhai tracker ke do pakke jobs, ek saath chalu ya band hote hain:
 *  - shaam 6 baje: screen time note karna (background me, app band ho tab bhi)
 *  - ravivar subah 6 baje: saptahik report Drive par
 */
export const TRACKER_JOBS: { kind: Extract<ScheduleKind, 'screentime' | 'weekly'>; title: string; prompt: string; when: string }[] = [
  { kind: 'screentime', title: 'शाम का स्क्रीन टाइम नोट', prompt: 'शाम 6 बजे स्क्रीन टाइम के सबसे ज़्यादा चलने वाले ऐप दर्ज करो', when: 'every day at 18:00' },
  { kind: 'weekly', title: 'साप्ताहिक रिपोर्ट', prompt: 'रविवार सुबह 6 बजे साप्ताहिक पढ़ाई रिपोर्ट ड्राइव पर डालो', when: 'every sunday at 06:00' },
];

export async function trackerSchedules(): Promise<Schedule[]> {
  return (await loadSchedules()).filter(s => s.kind === 'screentime' || s.kind === 'weekly');
}

export async function trackerEnabled(): Promise<boolean> {
  const list = await trackerSchedules();
  return TRACKER_JOBS.every(j => list.some(s => s.kind === j.kind && s.enabled));
}

/** Dono job (dobara bhi dabaya to duplicate nahi bante). */
export async function enableTracker(now: number = Date.now()): Promise<Schedule[]> {
  for (const s of await trackerSchedules()) await removeSchedule(s.id);
  const out: Schedule[] = [];
  for (const j of TRACKER_JOBS) {
    const parsed = parseWhen(j.when, now);
    if (!parsed.ok) throw new Error(parsed.error ?? 'समय समझ नहीं आया');
    out.push(await addSchedule({ title: j.title, prompt: j.prompt, when: j.when, parsed, kind: j.kind, now }));
  }
  return out;
}

export async function disableTracker(): Promise<void> {
  for (const s of await trackerSchedules()) await removeSchedule(s.id);
}
