/**
 * Screen time: shuddh hissa (bina Android ke, Jest me jaanchne layak).
 * Android se sirf top apps ka samay aata hai; yahan use din ke hisaab se jodna,
 * hafte me samet-na aur Devanagari me likhna hota hai.
 */

export interface AppUse {
  pkg: string;
  label: string;
  ms: number;
}

export interface DayUsage {
  /** local tareekh YYYY-MM-DD */
  date: string;
  totalMs: number;
  apps: AppUse[];
  /** true = poora din dekh liya gaya; false = shaam 6 baje tak ka adhura ankda */
  final: boolean;
}

const pad = (n: number) => String(n).padStart(2, '0');

export const localDate = (ms: number): string => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

/** Ek local din ki seema: aadhi raat se agli aadhi raat tak (epoch ms). */
export function dayBounds(date: string): { start: number; end: number } {
  const [y, m, d] = date.split('-').map(Number);
  return { start: new Date(y, m - 1, d, 0, 0, 0, 0).getTime(), end: new Date(y, m - 1, d + 1, 0, 0, 0, 0).getTime() };
}

/** `end` se pehle ke n din (end khud shamil nahi), purane se naye kram me. */
export function datesBefore(endDate: string, n: number): string[] {
  const { start } = dayBounds(endDate);
  const out: string[] = [];
  for (let i = n; i >= 1; i--) {
    const d = new Date(start);
    d.setDate(d.getDate() - i);
    out.push(localDate(d.getTime()));
  }
  return out;
}

export function parseNativeUsage(json: string): { totalMs: number; apps: AppUse[] } {
  try {
    const j = JSON.parse(json);
    const apps: AppUse[] = (Array.isArray(j?.apps) ? j.apps : [])
      .map((a: any) => ({ pkg: String(a?.pkg ?? ''), label: String(a?.label ?? a?.pkg ?? ''), ms: Number(a?.ms) || 0 }))
      .filter((a: AppUse) => a.pkg && a.ms > 0);
    return { totalMs: Number(j?.totalMs) || apps.reduce((n, a) => n + a.ms, 0), apps };
  } catch {
    return { totalMs: 0, apps: [] };
  }
}

/** Kai dinon ka ek hi app ka samay jodkar, sabse zyada wale pehle. */
export function sumApps(days: DayUsage[]): AppUse[] {
  const by = new Map<string, AppUse>();
  for (const d of days) {
    for (const a of d.apps) {
      const cur = by.get(a.pkg);
      by.set(a.pkg, { pkg: a.pkg, label: cur?.label ?? a.label, ms: (cur?.ms ?? 0) + a.ms });
    }
  }
  return [...by.values()].sort((a, b) => b.ms - a.ms);
}

export const topApps = (days: DayUsage[], n = 5): AppUse[] => sumApps(days).slice(0, n);

/** "2 घंटे 15 मिनट", "45 मिनट", "1 मिनट से कम". */
export function fmtDur(ms: number): string {
  const mins = Math.round(ms / 60_000);
  if (mins < 1) return ms > 0 ? '1 मिनट से कम' : '0 मिनट';
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (!h) return `${m} मिनट`;
  return m ? `${h} घंटे ${m} मिनट` : `${h} घंटे`;
}

/** Itne din rakhna; usse purane hata do. */
export function pruneDays(map: Record<string, DayUsage>, keep = 60): Record<string, DayUsage> {
  const keys = Object.keys(map).sort().slice(-keep);
  const out: Record<string, DayUsage> = {};
  for (const k of keys) out[k] = map[k];
  return out;
}

/** Shaam ke notification ke liye chhota saar. */
export function usageSummary(day: DayUsage, n = 5): string {
  if (!day.apps.length) return 'आज अब तक कोई ऐप इस्तेमाल दर्ज नहीं हुआ।';
  const lines = day.apps.slice(0, n).map((a, i) => `${i + 1}. ${a.label} ${fmtDur(a.ms)}`);
  return `आज अब तक कुल ${fmtDur(day.totalMs)}। ${lines.join(' · ')}`;
}
