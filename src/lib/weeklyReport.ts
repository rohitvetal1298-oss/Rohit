import { readKey, writeKey } from '../storage/store';
import { Settings } from '../types';
import { driveLooksConnected, warmDrive } from './drive';
import { createDriveNote } from './driveNotes';
import { BRIEF_DAYS_KEY } from './briefCore';
import { buildWeeklyReport } from './reportCore';
import { loadDone, loadStudy } from './studyStore';
import { datesBefore, localDate, type DayUsage } from './usageCore';
import { finalizeDay, loadUsageDays, usageAllowed } from './screenTime';
import { upscNoteTitle } from './upscCore';
import { countRevisions, loadRevisions } from './revisionStore';

export const LAST_REPORT_KEY = 'amitai:report:last:v1';

export interface ReportResult {
  ok: boolean;
  summary: string;
  text: string;
  driveSaved: boolean;
}

async function briefDays(): Promise<string[]> {
  try {
    const raw = await readKey(BRIEF_DAYS_KEY);
    const v = raw ? JSON.parse(raw) : [];
    return Array.isArray(v) ? v.filter(x => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * Pichhle 7 din (kal tak) ki report banakar Drive ke "Prathama Notes" me note rakhna.
 * Ravivar subah 6 baje chalti hai, isliye pichhla ravivar se shanivar tak ka hafta aata hai.
 */
export async function runWeeklyReport(_settings?: Settings, now: number = Date.now()): Promise<ReportResult> {
  const today = localDate(now);
  const dates = datesBefore(today, 7);

  const allowed = await usageAllowed();
  if (allowed) await finalizeDay(dates[dates.length - 1], now); // kal ka poora din pakka

  const usageMap = await loadUsageDays();
  const usage = dates.map(d => usageMap[d]).filter((d): d is DayUsage => !!d);
  const [study, done, briefs] = await Promise.all([loadStudy(), loadDone(), briefDays()]);

  const revItems = await loadRevisions().catch(() => []);
  const revision = countRevisions(revItems, dates, today);
  const text = buildWeeklyReport({ dates, study, done, usage, usageAllowed: allowed, briefDays: briefs, revision });
  try {
    await writeKey(LAST_REPORT_KEY, JSON.stringify({ at: now, text }));
  } catch {
    /* report ka ek nakal na rakh paana kaam nahi rokta */
  }

  await warmDrive().catch(() => {});
  if (!driveLooksConnected()) {
    return { ok: false, summary: 'रिपोर्ट बनी, पर ड्राइव जुड़ा नहीं है, इसलिए अपलोड नहीं हुई।', text, driveSaved: false };
  }
  try {
    await createDriveNote({ title: upscNoteTitle(today, 'साप्ताहिक रिपोर्ट', `${dates[0]} से ${dates[dates.length - 1]}`), text });
    return { ok: true, summary: 'साप्ताहिक रिपोर्ट ड्राइव में अपलोड हो गई।', text, driveSaved: true };
  } catch (e: any) {
    return { ok: false, summary: `रिपोर्ट बनी, पर ड्राइव में नहीं गई: ${e?.message ?? 'अज्ञात गड़बड़'}`, text, driveSaved: false };
  }
}

export async function lastReportText(): Promise<string> {
  try {
    const raw = await readKey(LAST_REPORT_KEY);
    return raw ? String(JSON.parse(raw)?.text ?? '') : '';
  } catch {
    return '';
  }
}
