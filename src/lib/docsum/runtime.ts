/**
 * React Native glue for the document summariser: file picking, reading,
 * storage, the shared key health, and the registry of running jobs.
 * Everything with logic lives in the plain-TypeScript files next to this one.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Buffer } from 'buffer';
import { Settings } from '../../types';
import { keysFor, keyStates, ladderFor, laneAdmitter, markLimited, nextLadderModel, noteModelCall } from '../keyPool';
import type { Health } from './keyScheduler';
import { openDocument } from './chunker';
import { estimateSeconds, planChunks, type Tier } from './tiers';
import {
  deleteJob,
  listJobs,
  loadJob,
  loadResult,
  newJobId,
  summarizeDocument,
  type JobMeta,
  type Progress,
  type RouteHook,
  type Store,
} from './pipeline';
import type { Detail, DocMode } from './prompts';

export const docStore: Store = {
  get: key => AsyncStorage.getItem(key),
  set: (key, value) => AsyncStorage.setItem(key, value),
  remove: key => AsyncStorage.removeItem(key),
};

export { deleteJob, listJobs, loadJob, loadResult };

/** Only Gemini keys can read PDFs natively; other providers keep their normal chat. */
export const docSumToolsEnabled = (s: Settings) =>
  /generativelanguage\.googleapis\.com/i.test(s.baseUrl) && keysFor(s).length > 0;

/** The first key is the one chat and voice use first; keep it free when there are enough keys. */
export function summaryKeys(s: Settings): string[] {
  const all = keysFor(s);
  return all.length >= 4 ? all.slice(1) : all;
}

const MAX_FILE_BYTES = 150 * 1024 * 1024;
/** Study Mode books (scanned NCERT/standard books) can be much bigger than a summary file. */
export const MAX_STUDY_FILE_BYTES = 400 * 1024 * 1024;
const SLICE = 6 * 1024 * 1024; // multiple of 3, so each base64 slice decodes on its own

/**
 * Read a local file:// or content:// uri into bytes (same XHR route the image picker uses).
 * The file is read in 6 MB slices straight into one Uint8Array; the old route built a single
 * base64 string of the whole file, which fails for a 200 MB book.
 */
export function readFileBytes(uri: string, maxBytes: number = MAX_FILE_BYTES): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('GET', uri, true);
    xhr.responseType = 'blob';
    xhr.onload = async () => {
      const blob = xhr.response;
      if (!blob) return reject(new Error('Could not read the file.'));
      if (blob.size > maxBytes) {
        return reject(new Error(`This file is ${(blob.size / 1048576).toFixed(0)} MB; the limit is ${maxBytes / 1048576} MB.`));
      }
      try {
        const out = new Uint8Array(blob.size);
        for (let at = 0; at < blob.size; at += SLICE) {
          const s: string = await new Promise((res, rej) => {
            const reader = new FileReader();
            reader.onloadend = () => res(String(reader.result ?? ''));
            reader.onerror = () => rej(new Error('Could not read the file.'));
            reader.readAsDataURL(blob.slice(at, Math.min(blob.size, at + SLICE)));
          });
          const comma = s.indexOf(',');
          if (comma < 0) throw new Error('Could not read the file.');
          out.set(Buffer.from(s.slice(comma + 1), 'base64'), at);
        }
        resolve(out);
      } catch (e: any) {
        reject(e instanceof Error ? e : new Error('Could not read the file.'));
      }
    };
    xhr.onerror = () => reject(new Error('Could not open the file.'));
    xhr.send();
  });
}

/* --------------------------------- picking -------------------------------- */

export interface PickedDoc {
  uri: string;
  name: string;
  size?: number;
  mime?: string;
  at: number;
}

let picked: PickedDoc | null = null;
export const getPickedDoc = () => picked;
export const clearPickedDoc = () => {
  picked = null;
};

/** Open Android's file chooser, copy the file into app storage, remember it. Returns null if cancelled. */
export async function pickDocument(): Promise<PickedDoc | null> {
  return (await pickDocuments(false))[0] ?? null;
}

/** Same chooser, but the person can tick several files at once (Study Mode uploads). */
export async function pickDocuments(multi = true, keepCopy = true, longTerm = false): Promise<PickedDoc[]> {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const P = require('@react-native-documents/picker');
  let res: any;
  try {
    res = await P.pick({ type: [P.types.allFiles], allowMultiSelection: multi, ...(longTerm ? { requestLongTermAccess: true } : {}) });
  } catch (e: any) {
    if (P.isErrorWithCode?.(e) && e.code === P.errorCodes.OPERATION_CANCELED) return [];
    throw e;
  }
  const out: PickedDoc[] = [];
  for (const f of res ?? []) {
    if (!f?.uri) continue;
    const name: string = f.name || 'document';
    // a content:// grant can disappear; a private copy keeps "resume" working later
    let uri: string = f.uri;
    if (keepCopy) {
      try {
        const copy = await P.keepLocalCopy({ files: [{ uri: f.uri, fileName: `${Date.now()}-${name}` }], destination: 'cachesDirectory' });
        if (copy?.[0]?.status === 'success' && copy[0].localUri) uri = copy[0].localUri;
      } catch {}
    }
    out.push({ uri, name, size: f.size ?? undefined, mime: f.type ?? undefined, at: Date.now() });
  }
  if (out.length) picked = out[out.length - 1];
  return out;
}

/* --------------------------------- running -------------------------------- */

interface Active {
  id: string;
  name: string;
  signal: { aborted: boolean };
  progress: Progress | null;
}

const active = new Map<string, Active>();
const listeners = new Set<(id: string, p: Progress) => void>();

export function onDocProgress(fn: (id: string, p: Progress) => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
export const activeJob = (id: string) => active.get(id) ?? null;
export const runningJobs = () => [...active.values()];
export function stopJob(id: string): void {
  const a = active.get(id);
  if (a) a.signal.aborted = true;
}

const healthFor = (model: string): Health => ({
  // 2D: the scheduler names the model of each request; `model` here is only the default
  coolingMs: async (key, m) => (await keyStates([key], m ?? model))[0]?.coolingMs ?? 0,
  limited: (key, status, raw, m) => markLimited(m ?? model, key, status, raw),
});

/** Adaptive routing for bulk summaries: telemetry per model + a 503 fast-switch along the user's ladder (Settings). */
const routeFor = (settings: Settings, keys: string[]): RouteHook => ({
  record: (model, ok, ms) => noteModelCall(model, 'docsum', ok, ms),
  next: model => nextLadderModel(ladderFor(settings, 'docsum'), model.replace(/^models\//, ''), keys),
});

export interface StartOptions {
  mode?: DocMode;
  detail?: Detail;
  language?: string;
  focus?: string;
  /** continue an earlier job with this id */
  resumeId?: string;
}

export interface Started {
  id: string;
  name: string;
  kind: string;
  units: number;
  unit: string;
  parts: number;
  keys: number;
  /** rough minutes, for the first sentence shown to the user */
  etaMin: number;
  /** the same estimate in seconds (fast jobs take well under a minute) */
  etaSec: number;
  tier: Tier;
  /** true when there are fewer keys than parts, so the estimate has extra rounds */
  keyLimited: boolean;
}

/**
 * Read the file, plan the job and run it in the background. Resolves as soon as
 * the plan is known; progress arrives through onDocProgress.
 */
export async function startSummary(
  settings: Settings,
  src: { uri: string; name: string; mime?: string },
  o: StartOptions = {},
): Promise<Started> {
  if (!docSumToolsEnabled(settings)) {
    throw new Error('Document summary needs a Gemini endpoint with at least one API key (Settings › Provider).');
  }
  const keys = summaryKeys(settings);
  const bytes = await readFileBytes(src.uri);
  const doc = await openDocument(bytes, src.name, { mime: src.mime, plan: planChunks });
  const tier: Tier = doc.tier ?? 'deep';
  const id = o.resumeId ?? newJobId();
  const signal = { aborted: false };
  const entry: Active = { id, name: src.name, signal, progress: null };
  active.set(id, entry);

  const est = estimateSeconds({
    tier,
    parts: doc.chunks.length,
    totalTokens: doc.chunks.reduce((n, c) => n + c.estTokens, 0),
    keys: keys.length,
  });
  const etaSec = est.seconds;
  const etaMin = Math.max(1, Math.round(etaSec / 60));

  summarizeDocument({
    id,
    bytes,
    doc,
    name: src.name,
    uri: src.uri,
    store: docStore,
    signal,
    onProgress: p => {
      entry.progress = p;
      listeners.forEach(fn => fn(id, p));
    },
    options: {
      keys,
      model: settings.model,
      baseUrl: settings.baseUrl,
      mode: o.mode,
      detail: o.detail,
      language: o.language,
      focus: o.focus,
      tier,
      health: healthFor(settings.model),
      admit: laneAdmitter(settings.model),
      route: routeFor(settings, keys),
    },
  })
    .catch(() => undefined)
    .finally(() => {
      active.delete(id);
      listeners.forEach(fn => fn(id, entry.progress ?? { stage: 'done', done: 0, total: 0, message: '', keys: { ready: 0, cooling: 0, dead: 0, total: 0 }, calls: 0 }));
    });

  return { id, name: src.name, kind: doc.kind, units: doc.totalUnits, unit: doc.unit, parts: doc.chunks.length, keys: keys.length, etaMin, etaSec, tier, keyLimited: est.keyLimited };
}

/** Continue a paused job: the file is read again from its saved location. */
export async function resumeSummary(settings: Settings, id: string): Promise<Started> {
  const meta = await loadJob(docStore, id);
  if (!meta) throw new Error('That summary job no longer exists.');
  if (!meta.uri) throw new Error('The original file location was not saved; pick the file again.');
  if (active.has(id)) throw new Error('That job is already running.');
  return startSummary(settings, { uri: meta.uri, name: meta.name }, { resumeId: id });
}

export type { JobMeta, Progress };
