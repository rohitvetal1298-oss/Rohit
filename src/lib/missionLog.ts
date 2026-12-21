import { NativeModules, Platform } from 'react-native';

/**
 * Web agent mission log: every background web task with its steps, URL redirects, (key, model) switches,
 * verification status and final result. The native side (MissionLog.kt) keeps the last 30 tasks in a small
 * JSON file; this module only reads, parses and formats them.
 */
export interface MissionEvent { ts: number; kind: string; text: string }
export interface Mission {
  id: string; startedAt: number; finishedAt: number; startUrl: string; goal: string; targetType: string;
  status: string; verification: string; finalText: string; events: MissionEvent[];
}

const str = (x: unknown) => (typeof x === 'string' ? x : x == null ? '' : String(x));
const num = (x: unknown) => (typeof x === 'number' && isFinite(x) ? x : 0);

/** Tolerant parse: bad JSON or odd rows never crash the screen. */
export function parseMissions(raw: string | null | undefined): Mission[] {
  let arr: any;
  try { arr = JSON.parse(raw || '[]'); } catch { return []; }
  if (!Array.isArray(arr)) return [];
  return arr.filter(m => m && typeof m === 'object').map((m: any) => ({
    id: str(m.id), startedAt: num(m.startedAt), finishedAt: num(m.finishedAt), startUrl: str(m.startUrl),
    goal: str(m.goal), targetType: str(m.targetType), status: str(m.status) || 'failure',
    verification: str(m.verification) || 'n/a', finalText: str(m.finalText),
    events: (Array.isArray(m.events) ? m.events : []).map((e: any) => ({ ts: num(e?.ts), kind: str(e?.kind) || 'info', text: str(e?.text) })),
  }));
}

export async function loadMissions(nativeOverride?: any): Promise<Mission[]> {
  const native = nativeOverride ?? (NativeModules as any).AmitWebAgent;
  if (Platform.OS !== 'android' || !native?.getMissions) return [];
  return parseMissions(await native.getMissions());
}

/** Silent native history deduplication used by the charging + idle nightly consolidation. */
export async function consolidateMissions(nativeOverride?: any): Promise<number> {
  const native = nativeOverride ?? (NativeModules as any).AmitWebAgent;
  if (Platform.OS !== 'android' || !native?.consolidateMissions) return 0;
  const removed = Number(await native.consolidateMissions());
  return Number.isFinite(removed) ? Math.max(0, removed) : 0;
}

export async function clearMissions(nativeOverride?: any): Promise<void> {
  const native = nativeOverride ?? (NativeModules as any).AmitWebAgent;
  if (native?.clearMissions) await native.clearMissions();
}

export type Tone = 'ok' | 'warn' | 'bad' | 'run';
const STATUS: Record<string, { label: string; tone: Tone }> = {
  success: { label: 'Success', tone: 'ok' },
  running: { label: 'Running', tone: 'run' },
  needs_user_input: { label: 'Needs you', tone: 'warn' },
  needs_apk_confirmation: { label: 'APK waiting for yes', tone: 'warn' },
  cancelled: { label: 'Cancelled', tone: 'warn' },
  failure: { label: 'Failed', tone: 'bad' },
};
export const statusInfo = (status: string) => STATUS[status] ?? { label: status || 'Unknown', tone: 'bad' as Tone };

export const KIND_LABEL: Record<string, string> = {
  start: 'START', step: 'STEP', redirect: 'REDIRECT', model: 'KEY/MODEL', verify: 'VERIFY', popup: 'POPUP',
  playbook: 'PLAYBOOK', apk: 'APK', duplicate: 'DUPLICATE', handoff: 'HANDOFF', result: 'RESULT', info: 'INFO',
};

export function formatDuration(m: Pick<Mission, 'startedAt' | 'finishedAt'>): string {
  if (!m.finishedAt || m.finishedAt < m.startedAt) return '';
  const s = Math.round((m.finishedAt - m.startedAt) / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

/** Counts shown on the collapsed card: steps, redirects, key/model switches. */
export function missionCounts(m: Mission) {
  const c = (k: string) => m.events.filter(e => e.kind === k).length;
  return { steps: c('step'), redirects: c('redirect'), switches: c('model'), handoffs: c('handoff') };
}

export function hostOf(url: string): string {
  const m = /^https?:\/\/([^/?#]+)/i.exec(url || '');
  return m ? m[1].replace(/^www\./, '') : url || 'website';
}

/** Plain-text export for copy/paste when reporting a failure. */
export function missionToText(m: Mission): string {
  const t = (ts: number) => (ts ? new Date(ts).toLocaleTimeString() : '');
  const head = [
    `Goal: ${m.goal}`, `Start: ${m.startUrl}`, `Type: ${m.targetType}`, `Status: ${statusInfo(m.status).label}`,
    `Verification: ${m.verification}`, m.finalText ? `Result: ${m.finalText}` : '', '',
  ].filter((x, i) => x !== '' || i > 6);
  return [...head, ...m.events.map(e => `${t(e.ts)} [${KIND_LABEL[e.kind] ?? e.kind}] ${e.text}`)].join('\n');
}
