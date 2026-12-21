import { NativeModules, DeviceEventEmitter, PermissionsAndroid, Platform } from 'react-native';
import { setCallOpen } from './callKeepAlive';

/**
 * Assistant shell bridge (Kotlin: AmitAssistantModule).
 *
 * Everything is optional: a build without the native module simply reports
 * `hasAssistant === false` and the Settings section hides its controls.
 */
const A: any = NativeModules.AmitAssistant;

export const hasAssistant = !!A;

export type AssistantStatus = {
  model: boolean;
  modelBytes: number;
  listening: boolean;
  wake: boolean;
  bubble: boolean;
  policy: 'chargingOrScreenOff' | 'always' | 'appOnly';
  sensitivity?: WakeSensitivity;
  /** why the last “Hey Jarvis” attempt did or did not wake the app */
  lastWake?: string;
  overlay: boolean;
  battery: boolean;
  notifications: boolean;
};

export type WakeSensitivity = 'relaxed' | 'normal' | 'strict';

const NOOP = () => {};

async function call<T>(fn: string, ...args: any[]): Promise<T | null> {
  if (!A?.[fn]) return null;
  try {
    return (await A[fn](...args)) as T;
  } catch (e: any) {
    throw new Error(e?.message ?? `${fn} failed`);
  }
}

export const getAssistantStatus = () => call<AssistantStatus>('status');

export async function downloadWakeModel(): Promise<boolean> {
  const ok = await call<boolean>('downloadModel');
  return !!ok;
}

export async function deleteWakeModel() {
  return call<boolean>('deleteModel');
}

export async function startWake() {
  return call<boolean>('startWake');
}

export async function stopWake() {
  return call<boolean>('stopWake');
}

export async function setWakePolicy(policy: AssistantStatus['policy']) {
  return call<boolean>('setPolicy', policy);
}

export async function setWakeSensitivity(level: WakeSensitivity) {
  return call<boolean>('setSensitivity', level);
}

export async function showBubble() {
  return call<boolean>('showBubble');
}

export async function hideBubble() {
  return call<boolean>('hideBubble');
}

export async function canDrawOverlays() {
  return !!(await call<boolean>('canDrawOverlays'));
}

export async function openOverlaySettings() {
  return call<boolean>('openOverlaySettings');
}

/** Hand the mic to the wake-word engine during a hold. False = not possible, keep the call recogniser. */
export async function startHoldListening() {
  try {
    return !!(await call<boolean>('startHoldListening'));
  } catch {
    return false;
  }
}

export async function stopHoldListening() {
  try {
    await call<boolean>('stopHoldListening');
  } catch {}
}

/** The wake-word engine heard "Jarvis" during a hold. */
export const onHoldResume = (cb: () => void) => listen('AmitHoldResume', () => cb());

export async function canUseFullScreenIntent() {
  return !!(await call<boolean>('canUseFullScreenIntent'));
}

export async function openFullScreenIntentSettings() {
  return call<boolean>('openFullScreenIntentSettings');
}

export async function requestBatteryExemption() {
  return call<boolean>('requestBatteryExemption');
}

export async function openNotificationSettings() {
  return call<boolean>('openNotificationSettings');
}

export async function openAppSettings() {
  return call<boolean>('openAppSettings');
}

/** Voice mode as an ongoing call card (End / Mute) that survives leaving the app. */
export async function startVoiceCall(): Promise<boolean> {
  setCallOpen(true);
  try {
    await ensureNotifications();
    return !!(await call<boolean>('startVoiceCall'));
  } catch {
    return false;
  }
}

export async function stopVoiceCall(): Promise<boolean> {
  setCallOpen(false);
  try {
    return !!(await call<boolean>('stopVoiceCall'));
  } catch {
    return false;
  }
}

/** Send AmitAI to the background (like Home) so the wake word can bring it back. */
export async function leaveApp(): Promise<boolean> {
  try {
    return !!(await call<boolean>('leaveApp'));
  } catch {
    return false;
  }
}

export const onVoiceCallAction = (cb: (action: 'end' | 'mute' | 'unmute') => void) =>
  listen('AmitVoiceCallAction', e => cb(e?.action));

/** True once, when AmitAI was opened by the wake word or the bubble. */
export async function consumeLaunchVoice(): Promise<boolean> {
  return !!(await call<boolean>('consumeLaunchVoice'));
}

/** Android 13+ needs runtime permission before the listener can show its card. */
export async function ensureNotifications(): Promise<boolean> {
  if (Platform.OS !== 'android' || Number(Platform.Version) < 33) return true;
  const res = await PermissionsAndroid.request(
    'android.permission.POST_NOTIFICATIONS' as any,
    {
      title: 'Notifications',
      message: 'प्रथम shows a small ongoing card while “Hey Jarvis” is listening.',
      buttonPositive: 'Allow',
      buttonNegative: 'Not now',
    },
  );
  return res === PermissionsAndroid.RESULTS.GRANTED;
}

/* -------------------------------- events --------------------------------- */

const listen = (name: string, cb: (...a: any[]) => void) => {
  const sub = DeviceEventEmitter.addListener(name, cb);
  return () => sub.remove();
};

export const onWake = (cb: (phrase: string) => void) =>
  listen('AmitAssistantWake', e => cb(e?.phrase ?? 'amit'));

export const onAssistantState = (cb: (key: string, value: string) => void) =>
  listen('AmitAssistantState', e => cb(e?.key ?? '', e?.value ?? ''));

export const onAssistantError = (cb: (msg: string) => void) =>
  listen('AmitAssistantError', e => cb(e?.message ?? 'Assistant error'));

export const onModelProgress = (cb: (phase: string, pct: number) => void) =>
  listen('AmitAssistantModel', e => cb(e?.phase ?? '', Number(e?.pct ?? -1)));

export { NOOP };
