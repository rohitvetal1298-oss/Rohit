import AsyncStorage from '@react-native-async-storage/async-storage';

/** One remembered deadline + calendar event PER notice, and which sites need the real browser. */
const DEADLINES = 'amitai:notice-deadlines:v1';
const NATIVE = 'amitai:native-hosts:v1';
const NATIVE_TTL = 7 * 24 * 3600_000;

export interface NoticeRecord { date: string; eventId?: string; ts: number }

async function read(key: string): Promise<Record<string, any>> {
  try { return JSON.parse((await AsyncStorage.getItem(key)) || '{}') || {}; } catch { return {}; }
}

export const getNotice = async (id: string): Promise<NoticeRecord | undefined> => (await read(DEADLINES))[id];

export async function saveNotice(id: string, date: string, eventId?: string): Promise<void> {
  const all = await read(DEADLINES);
  all[id] = { date, eventId: eventId ?? all[id]?.eventId, ts: Date.now() };
  const newest = Object.entries(all).sort((a: any, b: any) => b[1].ts - a[1].ts).slice(0, 100);
  await AsyncStorage.setItem(DEADLINES, JSON.stringify(Object.fromEntries(newest)));
}

const host = (url: string) => (/^https?:\/\/(?:www\.)?([^/?#]+)/i.exec(url)?.[1] ?? '').toLowerCase();

export async function prefersNative(url: string): Promise<boolean> {
  const at = (await read(NATIVE))[host(url)];
  return !!at && Date.now() - at < NATIVE_TTL;
}

export async function noteNative(url: string, worked: boolean): Promise<void> {
  const all = await read(NATIVE);
  if (worked) all[host(url)] = Date.now(); else delete all[host(url)];
  await AsyncStorage.setItem(NATIVE, JSON.stringify(all));
}
