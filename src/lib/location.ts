import { NativeModules, PermissionsAndroid, Platform } from 'react-native';
import { LatLng } from './mapsCore';

/**
 * The phone's live location, so “yahan se Lakhimpur kitni door hai” and
 * “yahan aaspas hotel hai kya” work without the user naming where they are.
 *
 * The position is read only when a Maps question needs it (or when the user taps
 * “Allow location” in Settings). Nothing is stored on disk and nothing is sent
 * anywhere except as the start point of the Maps request the user asked for.
 */

const native = NativeModules.AmitLocation;

export interface Fix extends LatLng {
  /** metres, or -1 when unknown */
  accuracy: number;
  /** epoch ms of the fix */
  time: number;
  provider: string;
}

export interface LiveLocation extends Fix {
  /** true when this is an older cached fix (GPS could not answer in time) */
  stale: boolean;
}

export const hasLocationModule = () => Platform.OS === 'android' && !!native?.getCurrent;

/** Newest fix we have seen this session; used when GPS is slow or the app is in the background. */
let lastFix: Fix | null = null;

const FRESH_MS = 2 * 60 * 1000;
const GIVE_UP_MS = 12 * 60 * 60 * 1000;

export async function hasLocationPermission(): Promise<boolean> {
  if (!hasLocationModule()) return false;
  try {
    return !!(await native.hasPermission());
  } catch {
    return false;
  }
}

/** Shows Android’s normal “Allow location?” box (once; later calls return at once). */
export async function ensureLocationPermission(): Promise<boolean> {
  if (!hasLocationModule()) return false;
  if (await hasLocationPermission()) return true;
  const res = await PermissionsAndroid.requestMultiple([
    PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION,
    PermissionsAndroid.PERMISSIONS.ACCESS_COARSE_LOCATION,
  ]);
  return (
    res[PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION] === PermissionsAndroid.RESULTS.GRANTED ||
    res[PermissionsAndroid.PERMISSIONS.ACCESS_COARSE_LOCATION] === PermissionsAndroid.RESULTS.GRANTED
  );
}

export const NO_LOCATION_HELP =
  'I could not read the phone’s live location. Ask the user to allow Location for प्रथम (Settings › Google Maps › Allow location) and keep the phone’s GPS switched on, or to say the place name.';

/**
 * Where the user is right now. Throws an Error with a plain explanation (meant to
 * be read back to the user) when there is no permission, GPS is off, or no fix.
 */
export async function getLiveLocation(opts: { timeoutMs?: number } = {}): Promise<LiveLocation> {
  if (!hasLocationModule()) throw new Error('This build cannot read the phone location. ' + NO_LOCATION_HELP);
  if (!(await ensureLocationPermission())) {
    throw new Error('Location permission is not allowed for प्रथम. ' + NO_LOCATION_HELP);
  }
  if (lastFix && Date.now() - lastFix.time < FRESH_MS) return { ...lastFix, stale: false };

  let fix: Fix | null = null;
  try {
    fix = (await native.getCurrent(opts.timeoutMs ?? 10000)) as Fix | null;
  } catch (e: any) {
    const code = String(e?.code ?? '');
    if (code === 'location_off') {
      throw new Error('The phone’s location (GPS) is switched off. Ask the user to turn it on. ' + NO_LOCATION_HELP);
    }
    // Any other failure: fall through to the cached fix below.
  }
  if (!fix && lastFix && Date.now() - lastFix.time < GIVE_UP_MS) fix = lastFix;
  if (!fix) throw new Error(NO_LOCATION_HELP);

  lastFix = fix;
  return { ...fix, stale: Date.now() - fix.time > FRESH_MS };
}

/** Fire-and-forget: refresh the cached fix while the app is on screen. Never asks for permission. */
export function warmLocation(): void {
  if (!hasLocationModule()) return;
  hasLocationPermission()
    .then(ok => (ok ? native.getCurrent(8000) : null))
    .then((f: Fix | null) => {
      if (f) lastFix = f;
    })
    .catch(() => {});
}

/** For tests. */
export const _resetLocationCache = () => {
  lastFix = null;
};
