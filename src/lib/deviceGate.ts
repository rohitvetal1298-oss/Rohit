/**
 * Sovereign · Module 6 — device-aware throttling for LANE_BACKGROUND (pure policy + two tiny native readers).
 *
 * laneScheduler already pauses background work on battery < 20 % (not charging) and low RAM. This adds:
 *  - a high-load FOREGROUND app (game, video call, camera, navigation): background work waits, the phone is busy;
 *  - "idle + charging" = boost: pending watchers and file parsing go first (they may run a bit earlier than due).
 * The heavy-app list is editable JSON (no UI): amitai:device:heavyApps:v1 = ["regex", ...] of package names.
 * Unknown readings (no usage permission, no native module) never pause anything.
 */
import { BATTERY_PAUSE_PCT, LOW_RAM_MB, backgroundPauseReason, type DeviceState } from './laneScheduler';

export const HEAVY_APPS_KEY = 'amitai:device:heavyApps:v1';

/** package-name patterns of apps that need the whole phone: games, video calls, camera, navigation. */
export const DEFAULT_HEAVY_APPS: string[] = [
  'pubg|krafton|tencent|garena|freefire|activision|callofduty|supercell|miHoYo|genshin|mojang|roblox|epicgames|riotgames|netmarble|nianticlabs|ea\\.gp|king\\.com',
  'us\\.zoom|apps\\.meetings|apps\\.tachyon|microsoft\\.teams|skype|webex|whatsapp\\.w4b\\.video',
  'camera|\\.snap|snapchat\\.android|instagram\\.android\\.live',
  'google\\.android\\.apps\\.maps|waze|mapmyindia|here\\.app\\.maps',
];

export interface DeviceProfile extends DeviceState {
  foregroundPkg: string | null;
  /** screen off or the user has not touched anything: filled by the reader when it knows. */
  idle: boolean;
}

export const UNKNOWN_PROFILE: DeviceProfile = { batteryPct: null, charging: false, availMb: null, lowMemory: false, foregroundPkg: null, idle: false, heavyForeground: null };

export function compilePatterns(list: string[]): RegExp[] {
  const out: RegExp[] = [];
  for (const p of list) { try { if (p && p.length < 400) out.push(new RegExp(p, 'i')); } catch { /* a bad pattern is ignored */ } }
  return out;
}

/** Pure: the matching heavy package, or null. */
export function heavyApp(pkg: string | null | undefined, patterns: RegExp[]): string | null {
  if (!pkg) return null;
  return patterns.some(r => r.test(pkg)) ? pkg : null;
}

export type Verdict =
  | { run: false; reason: string }
  | { run: true; boost: boolean; reason: string };

/** Pure: may LANE_BACKGROUND work run now, and should it hurry (charging + idle)? */
export function backgroundVerdict(p: DeviceProfile | DeviceState | null | undefined): Verdict {
  const pause = backgroundPauseReason(p);   // battery < 20 %, low RAM, heavy foreground app
  if (pause) return { run: false, reason: pause };
  const d = p as Partial<DeviceProfile> | null | undefined;
  const boost = !!d && d.charging === true && d.idle === true;
  return { run: true, boost, reason: boost ? 'charging and idle: watchers and file parsing first' : 'normal' };
}

/** Pure: due-time factor for watchers. While boosted a watcher that is 50 % through its interval may run. */
export const boostDueFactor = (v: Verdict): number => (v.run && v.boost ? 0.5 : 1);

/** Which background source belongs to LANE_BACKGROUND (everything the user is not waiting for). */
export const isBackgroundSource = (s: string): boolean => s === 'schedule' || s === 'notification';

export { BATTERY_PAUSE_PCT, LOW_RAM_MB };

/* ------------------------------------------------------------ readers (native, best effort) */

export interface DeviceReaders {
  battery(): Promise<{ percent: number; charging: boolean } | null>;
  memory(): Promise<{ availMb: number; lowMemory: boolean } | null>;
  /**
   * The app that had the screen in the last 90 s (UsageStats; needs the usage-access permission the screen-time job already asks for).
   * `null` = nobody used the phone in that time (= idle); `undefined` = unknown (no permission / no module).
   */
  foreground(): Promise<string | null | undefined>;
  heavyPatterns(): Promise<RegExp[]>;
}

export async function readProfile(r: DeviceReaders): Promise<DeviceProfile> {
  const p: DeviceProfile = { ...UNKNOWN_PROFILE };
  try { const b = await r.battery(); if (b) { p.batteryPct = Number(b.percent); p.charging = !!b.charging; } } catch { /* unknown */ }
  try { const m = await r.memory(); if (m) { p.availMb = Number(m.availMb); p.lowMemory = !!m.lowMemory; } } catch { /* unknown */ }
  try {
    const fg = await r.foreground();
    p.foregroundPkg = fg ?? null;
    p.idle = fg === null;                       // known and empty: screen off / nobody touched the phone for 90 s
    p.heavyForeground = heavyApp(p.foregroundPkg, await r.heavyPatterns());
  } catch { /* unknown */ }
  return p;
}

let cached: { at: number; p: DeviceProfile } | null = null;

export function realReaders(): DeviceReaders {
  const { NativeModules } = require('react-native');
  const research = () => (NativeModules as any).AmitResearch;
  const usage = () => (NativeModules as any).AmitUsage;
  return {
    async battery() { const b = await research()?.battery?.(); return b ? { percent: Number(b.percent), charging: !!b.charging } : null; },
    async memory() { const m = await research()?.memoryInfo?.(); return m ? { availMb: Number(m.availMb), lowMemory: !!m.lowMemory } : null; },
    async foreground() {
      const u = usage();
      if (!u?.topApps || !(await u.hasAccess?.())) return undefined;
      const now = Date.now();
      const raw = JSON.parse(String(await u.topApps(now - 90_000, now, 1)) || '{}');
      return raw?.apps?.[0]?.pkg ? String(raw.apps[0].pkg) : null;
    },
    async heavyPatterns() {
      let list = DEFAULT_HEAVY_APPS;
      try {
        const AsyncStorage = require('@react-native-async-storage/async-storage').default;
        const raw = await AsyncStorage.getItem(HEAVY_APPS_KEY);
        const v = raw ? JSON.parse(raw) : null;
        if (Array.isArray(v) && v.every(x => typeof x === 'string')) list = v;
      } catch { /* defaults */ }
      return compilePatterns(list);
    },
  };
}

/** One cheap read (cached 20 s). Never throws; an unreadable phone is "unknown" = nothing pauses. */
export async function deviceProfile(force = false, readers?: DeviceReaders, now = Date.now()): Promise<DeviceProfile> {
  if (!force && !readers && cached && now - cached.at < 20_000) return cached.p;
  let p: DeviceProfile;
  try { p = await readProfile(readers ?? realReaders()); } catch { p = { ...UNKNOWN_PROFILE }; }
  if (!readers) cached = { at: now, p };
  return p;
}

export async function backgroundMayRun(readers?: DeviceReaders): Promise<Verdict> {
  return backgroundVerdict(await deviceProfile(false, readers));
}
