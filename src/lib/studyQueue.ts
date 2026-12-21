/**
 * Study Mode upload queue: pick many files for many subjects, tap start once, and
 * leave the phone (screen off, charging). Files are read and transcribed one after
 * another in a foreground service, so it keeps going overnight.
 *
 * The queue is saved, so if Android still kills the app, opening the drawer and
 * tapping "Shuru karo" carries on from the pieces already saved.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { NativeModules } from 'react-native';
import type { Settings } from '../types';
import { beginResearch, endResearch } from './researchKeepAlive';
import { ingest, listMaterials, type Material } from './studyMode';
import { sameFile } from './studySubjects';
import { pickDocuments, summaryKeys } from './docsum/runtime';
import { notify } from './native';

export type QItemStatus = 'pending' | 'running' | 'done' | 'failed';
export interface QItem {
  id: string; subject: string; kind: Material['kind']; name: string; size?: number; uri: string; mime?: string;
  status: QItemStatus; error?: string; tries: number; at: number;
}
export interface QState { items: QItem[]; running: boolean; line: string }

const KEY = 'study.queue.v1';
const HOURS = 12;           // foreground service time limit for one run
const FILE_TRIES = 3;       // a file is retried this many times (it resumes, never restarts)
const TRY_WAIT_MS = 2 * 60_000;

let items: QItem[] = [];
let running = false, line = '', stop = false;
const loaded = AsyncStorage.getItem(KEY).then(v => {
  items = (v ? JSON.parse(v) : []).map((i: QItem) => (i.status === 'running' ? { ...i, status: 'pending' } : i));
}).catch(() => {});
const listeners = new Set<(s: QState) => void>();
const snapshot = (): QState => ({ items: [...items], running, line });
const emit = () => listeners.forEach(f => f(snapshot()));
const persist = async () => { await AsyncStorage.setItem(KEY, JSON.stringify(items)).catch(() => {}); emit(); };

export function onQueue(fn: (s: QState) => void): () => void {
  listeners.add(fn);
  loaded.then(() => fn(snapshot()));
  return () => { listeners.delete(fn); };
}
export const queueState = async () => { await loaded; return snapshot(); };

let seq = 0;
/** Open the file chooser (many files at once) and add them to the queue for this subject. */
export async function enqueueFiles(subject: string, kind: Material['kind']): Promise<{ added: string[]; skipped: string[] }> {
  await loaded;
  const files = await pickDocuments(true, false, true);
  const mats = await listMaterials();
  const added: string[] = [], skipped: string[] = [];
  for (const f of files) {
    const dup = items.some(i => i.subject === subject && i.kind === kind && i.status !== 'failed' && sameFile(i, f))
      || mats.some(m => m.subject === subject && m.kind === kind && !m.partial && sameFile(m, f));
    if (dup) { skipped.push(f.name); continue; }
    // a failed copy of the same file is replaced by the fresh pick (it also has a fresh access grant)
    items = items.filter(i => !(i.subject === subject && i.kind === kind && sameFile(i, f)));
    items.push({ id: `${Date.now()}-${seq++}`, subject, kind, name: f.name, size: f.size, uri: f.uri, mime: f.mime, status: 'pending', tries: 0, at: Date.now() });
    added.push(f.name);
  }
  await persist();
  return { added, skipped };
}

export async function retryFailed() { await loaded; items = items.map(i => (i.status === 'failed' ? { ...i, status: 'pending', tries: 0, error: undefined } : i)); await persist(); }
export async function clearFinished() { await loaded; items = items.filter(i => i.status !== 'done'); await persist(); }
export async function removeQueued(id: string) { await loaded; if (!running) { items = items.filter(i => i.id !== id); await persist(); } }
export const stopQueue = () => { stop = true; };

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** Run every pending item, one after another. Safe to call twice: the second call does nothing. */
export async function runQueue(settings: Settings): Promise<{ done: number; failed: number }> {
  await loaded;
  if (running) return { done: 0, failed: 0 };
  running = true; stop = false; emit();
  // foreground service + wake lock (headless task) so the work goes on with the screen off
  beginResearch('study-queue');
  try { NativeModules.AmitResearch?.startLong?.('📚 Study material upload chal raha hai', HOURS); } catch {}
  // the service has a time limit; ask for a fresh one well before it ends
  const beat = setInterval(() => { try { NativeModules.AmitResearch?.startLong?.('📚 Study material upload chal raha hai', HOURS); } catch {} }, 5 * 3600_000);
  let done = 0, failed = 0;
  try {
    for (;;) {
      const it = items.find(i => i.status === 'pending');
      if (!it || stop) break;
      it.status = 'running'; it.tries++; it.error = undefined;
      const n = items.filter(i => i.status === 'done').length + 1;
      line = `${n}/${items.length}: ${it.name}`;
      await persist();
      try {
        const old = (await listMaterials()).find(x => x.subject === it.subject && x.kind === it.kind && sameFile(x, it));
        await ingest(settings, summaryKeys(settings), it.subject, it.kind, { uri: it.uri, name: it.name, size: it.size, mime: it.mime, at: it.at }, old,
          p => { line = `${n}/${items.length}: ${p}`; emit(); });
        it.status = 'done'; done++;
      } catch (e: any) {
        it.error = String(e?.message ?? e);
        if (it.tries < FILE_TRIES && !stop) { it.status = 'pending'; await persist(); line = `${it.name}: ${TRY_WAIT_MS / 60000} min ruk kar dobara…`; emit(); await sleep(TRY_WAIT_MS); continue; }
        it.status = 'failed'; failed++;
      }
      await persist();
    }
  } finally {
    clearInterval(beat);
    running = false; line = '';
    endResearch('study-queue');
    await persist();
  }
  if (done || failed) await notify('📚 Study upload', `${done} file taiyar${failed ? `, ${failed} fail (drawer me dekhein)` : ''}.`, 'study-queue').catch(() => {});
  return { done, failed };
}
