/**
 * Pure helpers for the Shizuku-first layer (no React Native imports, so they
 * can be unit-tested anywhere).
 *
 * Roles, on purpose:
 *   - Accessibility = EYES only (read text / elements / bounds).
 *   - Shizuku       = HANDS (tap, swipe, keys) and SYSTEM INFO (CPU, memory).
 */

/* ------------------------------- CPU usage ------------------------------- */

export type CpuApp = {
  /** Total CPU share of this process, percent of the whole device. */
  percent: number;
  user: number;
  kernel: number;
  pid: number;
  /** Process name as Android prints it, e.g. com.google.android.gms.persistent */
  process: string;
  /** Package part of the process name (text before the first ':'). */
  package: string;
};

export type CpuReport = {
  load: string | null;
  totalPercent: number | null;
  window: string | null;
  apps: CpuApp[];
};

/** Parse `dumpsys cpuinfo`. Lines look like: `  23% 1234/com.foo: 15% user + 8.2% kernel / faults: ...` */
export function parseCpuInfo(text: string, limit = 8): CpuReport {
  const apps: CpuApp[] = [];
  let load: string | null = null;
  let totalPercent: number | null = null;
  let window: string | null = null;
  const row = /^\s*[+-]?(\d+(?:\.\d+)?)%\s+(\d+)\/([^:]+):\s*(\d+(?:\.\d+)?)%\s+user\s*\+\s*(\d+(?:\.\d+)?)%\s+kernel/;
  const total = /^\s*(\d+(?:\.\d+)?)%\s+TOTAL:/;
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const loadMatch = /^Load:\s*(.+)$/.exec(line.trim());
    if (loadMatch) load = loadMatch[1].trim();
    const win = /^CPU usage from\s+(.+?):?\s*$/.exec(line.trim());
    if (win) window = win[1];
    const t = total.exec(line);
    if (t) {
      totalPercent = Number(t[1]);
      continue;
    }
    const m = row.exec(line);
    if (!m) continue;
    const process = m[3].trim();
    apps.push({
      percent: Number(m[1]),
      pid: Number(m[2]),
      process,
      package: process.split(':')[0],
      user: Number(m[4]),
      kernel: Number(m[5]),
    });
  }
  apps.sort((a, b) => b.percent - a.percent);
  return { load, totalPercent, window, apps: apps.slice(0, Math.max(1, Math.min(30, Math.floor(limit) || 8))) };
}

/* ------------------------------ memory usage ----------------------------- */

export type MemApp = { memoryMb: number; process: string; package: string; pid: number };
export type MemReport = {
  totalRamMb: number | null;
  freeRamMb: number | null;
  usedRamMb: number | null;
  apps: MemApp[];
};

const kbToMb = (kb: string) => Math.round((Number(kb.replace(/,/g, '')) / 1024) * 10) / 10;

/** Parse `dumpsys meminfo -s` ("Total PSS by process" section plus the RAM totals). */
export function parseMemInfo(text: string, limit = 8): MemReport {
  const apps: MemApp[] = [];
  let totalRamMb: number | null = null;
  let freeRamMb: number | null = null;
  let usedRamMb: number | null = null;
  let inProcessSection = false;
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (/^Total PSS by process/i.test(trimmed)) {
      inProcessSection = true;
      continue;
    }
    if (/^Total PSS by (OOM|category)/i.test(trimmed)) {
      inProcessSection = false;
    }
    const ram = /^(Total RAM|Free RAM|Used RAM):\s*([\d,]+)K/i.exec(trimmed);
    if (ram) {
      const mb = kbToMb(ram[2]);
      const key = ram[1].toLowerCase();
      if (key === 'total ram') totalRamMb = mb;
      else if (key === 'free ram') freeRamMb = mb;
      else usedRamMb = mb;
      continue;
    }
    if (!inProcessSection) continue;
    const m = /^([\d,]+)K:\s+(.+?)\s+\(pid\s+(\d+)/.exec(trimmed);
    if (m) {
      const process = m[2].trim();
      apps.push({ memoryMb: kbToMb(m[1]), process, package: process.split(':')[0], pid: Number(m[3]) });
    }
  }
  apps.sort((a, b) => b.memoryMb - a.memoryMb);
  return { totalRamMb, freeRamMb, usedRamMb, apps: apps.slice(0, Math.max(1, Math.min(30, Math.floor(limit) || 8))) };
}

/* --------------------------------- taps ---------------------------------- */

export type Bounds = { l: number; t: number; r: number; b: number };

export function validBounds(b: any): b is Bounds {
  return (
    !!b &&
    [b.l, b.t, b.r, b.b].every((v: any) => typeof v === 'number' && Number.isFinite(v)) &&
    b.r > b.l &&
    b.b > b.t
  );
}

export function centerOf(b: Bounds): { x: number; y: number } {
  return { x: Math.round((b.l + b.r) / 2), y: Math.round((b.t + b.b) / 2) };
}

/**
 * Finger path for a vertical scroll. "down" means: show content further down
 * (the finger moves UP). Horizontal scrolls return null so the caller keeps
 * using the accessibility path for them.
 */
export function swipeFor(
  direction: string,
  width: number,
  height: number,
): { x1: number; y1: number; x2: number; y2: number; durationMs: number } | null {
  const d = direction.toLowerCase();
  if (!(width > 0 && height > 0)) return null;
  const x = Math.round(width / 2);
  const hi = Math.round(height * 0.72);
  const lo = Math.round(height * 0.28);
  if (d === 'down' || d === 'forward') return { x1: x, y1: hi, x2: x, y2: lo, durationMs: 350 };
  if (d === 'up' || d === 'backward') return { x1: x, y1: lo, x2: x, y2: hi, durationMs: 350 };
  return null;
}

export { isProtectedPackage } from './shizukuPolicy';

/** Android keycodes used by the Shizuku "hands". */
export const KEY = { back: 4, home: 3, recents: 187 } as const;

/* ------------------------------ device health ----------------------------- */

export type BatteryReport = {
  levelPercent: number | null;
  temperatureC: number | null;
  charging: boolean | null;
  pluggedIn: boolean;
  health: string | null;
};

const BATTERY_HEALTH: Record<string, string> = {
  '1': 'unknown', '2': 'good', '3': 'overheat', '4': 'dead', '5': 'over voltage', '6': 'unspecified failure', '7': 'cold',
};

/** Parse `dumpsys battery`. */
export function parseBattery(text: string): BatteryReport {
  const get = (key: string): string | null => {
    const m = new RegExp(`^\\s*${key}:\\s*(.+)$`, 'mi').exec(String(text ?? ''));
    return m ? m[1].trim() : null;
  };
  const level = get('level');
  const temp = get('temperature');
  const status = get('status');
  const health = get('health');
  const on = (k: string) => get(k)?.toLowerCase() === 'true';
  return {
    levelPercent: level != null && /^\d+$/.test(level) ? Number(level) : null,
    temperatureC: temp != null && /^-?\d+$/.test(temp) ? Number(temp) / 10 : null,
    charging: status != null ? status === '2' || status === '5' : null,
    pluggedIn: on('AC powered') || on('USB powered') || on('Wireless powered'),
    health: health != null ? BATTERY_HEALTH[health] ?? health : null,
  };
}

export type StorageReport = { totalGb: number; usedGb: number; freeGb: number; usedPercent: number };

/** Parse `df /data` (1K blocks, last line wins). */
export function parseDf(text: string): StorageReport | null {
  const lines = String(text ?? '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = /\s(\d+)\s+(\d+)\s+(\d+)\s+(\d+)%/.exec(lines[i]);
    if (!m) continue;
    const gb = (kb: string) => Math.round((Number(kb) / 1024 / 1024) * 10) / 10;
    return { totalGb: gb(m[1]), usedGb: gb(m[2]), freeGb: gb(m[3]), usedPercent: Number(m[4]) };
  }
  return null;
}

export type CrashEntry = { process: string; problem: string };

/** Parse `logcat -b crash -d`: Java crashes (FATAL EXCEPTION) and native signals. */
export function parseCrashLog(text: string, limit = 5): CrashEntry[] {
  const out: CrashEntry[] = [];
  let cur: CrashEntry | null = null;
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const rt = /AndroidRuntime:\s*(.*)$/.exec(raw);
    if (rt) {
      const body = rt[1].trim();
      const proc = /^Process:\s*([^,\s]+)/.exec(body);
      if (proc) {
        cur = { process: proc[1], problem: '' };
        out.push(cur);
      } else if (cur && !cur.problem && body && !/^FATAL EXCEPTION/.test(body) && !/^Caused by/.test(body)) {
        cur.problem = body.slice(0, 200);
        cur = null;
      }
      continue;
    }
    const nat = /Fatal signal (\d+) \((\w+)\).*pid (\d+) \(([^)]+)\)/.exec(raw);
    if (nat) out.push({ process: nat[4], problem: `native crash, signal ${nat[2]}` });
  }
  return out.slice(-Math.max(1, Math.min(15, Math.floor(limit) || 5))).reverse();
}
