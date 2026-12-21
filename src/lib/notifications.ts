import { NativeModules } from 'react-native';
import { NotifItem, parseItems } from './notificationsCore';

/**
 * Notification access bridge (Kotlin: AmitAssistantModule + AmitNotificationListener).
 *
 * Android only delivers other apps' notifications after the user turns on
 * "Notification access" for this app in system settings. Everything captured
 * stays on the phone, in the app's private storage, for at most 48 hours.
 */
const A: any = NativeModules.AmitAssistant;

export const hasNotificationBridge = () => !!A?.notifAccess;

let accessCached = false;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach(f => f());

export function onNotificationAccessChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** Last known state; cheap enough to call while building the tool list. */
export const notificationsLooksEnabled = () => accessCached;

export async function refreshNotificationAccess(): Promise<boolean> {
  let ok = false;
  try {
    ok = !!(await A?.notifAccess?.());
  } catch {}
  const changed = ok !== accessCached;
  accessCached = ok;
  if (changed) emit();
  return ok;
}

export async function openNotificationAccessSettings(): Promise<void> {
  if (!A?.notifOpenSettings) throw new Error('This build cannot open notification access settings');
  await A.notifOpenSettings();
}

/** Mirrors the Settings switch into Kotlin: while off, nothing new is stored. */
export async function setNotificationCapture(on: boolean): Promise<void> {
  try {
    await A?.notifSetCapture?.(on);
  } catch {}
}

export async function recentNotifications(opts: {
  max?: number;
  hours?: number;
  app?: string;
}): Promise<NotifItem[]> {
  if (!A?.notifRecent) throw new Error('This build has no notification access module');
  const hours = Math.min(Math.max(opts.hours ?? 12, 0.05), 48);
  const json: string = await A.notifRecent(
    Math.min(Math.max(Math.round(opts.max ?? 40), 1), 100),
    Date.now() - hours * 3600_000,
    (opts.app ?? '').trim(),
  );
  return parseItems(json);
}

export async function clearNotifications(): Promise<void> {
  try {
    await A?.notifClear?.();
  } catch {}
}
