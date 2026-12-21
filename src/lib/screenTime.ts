import { NativeModules } from 'react-native';
import { readKey, writeKey } from '../storage/store';
import {
  DayUsage,
  dayBounds,
  datesBefore,
  localDate,
  parseNativeUsage,
  pruneDays,
  usageSummary,
} from './usageCore';

/**
 * Screen time ka Android se milan. Shaam 6 baje ka job `recordScreenTime` chalata hai:
 * kal ka poora din pakka karta hai (Android ke events kuch hi din rakhte hain) aur aaj ka
 * ab tak ka ankda likhta hai. Hafte ki report inhi dinon ko jodti hai.
 */

const native = (): any => {
  try {
    return NativeModules.AmitUsage;
  } catch {
    return null;
  }
};

export const USAGE_KEY = 'amitai:usage:days:v1';
export const hasUsageModule = () => !!native()?.topApps;

export async function usageAllowed(): Promise<boolean> {
  try {
    return !!(await native()?.hasAccess?.());
  } catch {
    return false;
  }
}

export async function openUsageSettings(): Promise<void> {
  try {
    await native()?.openSettings?.();
  } catch {
    /* system screen could not open: nothing to do */
  }
}

export async function loadUsageDays(): Promise<Record<string, DayUsage>> {
  try {
    const raw = await readKey(USAGE_KEY);
    const v = raw ? JSON.parse(raw) : {};
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}

async function queryDay(date: string, upTo: number, final: boolean): Promise<DayUsage> {
  const { start, end } = dayBounds(date);
  const raw: string = await native().topApps(start, Math.min(end, upTo), 15);
  const { totalMs, apps } = parseNativeUsage(raw);
  return { date, totalMs, apps, final };
}

/** Pichhle din ka poora ankda pakka karna, agar pehle se pakka na ho. */
export async function finalizeDay(date: string, now: number = Date.now()): Promise<DayUsage | null> {
  if (!hasUsageModule() || !(await usageAllowed())) return null;
  const days = await loadUsageDays();
  if (days[date]?.final) return days[date];
  try {
    const d = await queryDay(date, now, true);
    // Android ne itna purana ankda ab nahi rakha: khali ayega. Adhura mila ho to wahi rahne do.
    if (!d.apps.length && days[date]) return days[date];
    await writeKey(USAGE_KEY, JSON.stringify(pruneDays({ ...days, [date]: d })));
    return d;
  } catch {
    return days[date] ?? null;
  }
}

export interface RecordResult {
  ok: boolean;
  summary: string;
  today?: DayUsage;
}

/** Shaam 6 baje: kal poora, aaj ab tak. Saar notification ke liye. */
export async function recordScreenTime(now: number = Date.now()): Promise<RecordResult> {
  if (!hasUsageModule()) return { ok: false, summary: 'इस बिल्ड में स्क्रीन टाइम का मॉड्यूल नहीं है।' };
  if (!(await usageAllowed())) {
    return { ok: false, summary: 'स्क्रीन टाइम के लिए फ़ोन में "यूसेज एक्सेस" चालू करें (शेड्यूल पन्ने पर बटन है)।' };
  }
  const today = localDate(now);
  await finalizeDay(datesBefore(today, 1)[0], now);
  try {
    const d = await queryDay(today, now, false);
    const days = await loadUsageDays();
    await writeKey(USAGE_KEY, JSON.stringify(pruneDays({ ...days, [today]: d })));
    return { ok: true, summary: usageSummary(d), today: d };
  } catch (e: any) {
    return { ok: false, summary: `स्क्रीन टाइम नहीं पढ़ पाया: ${e?.message ?? 'अज्ञात गड़बड़'}` };
  }
}
