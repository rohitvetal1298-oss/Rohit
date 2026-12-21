import AsyncStorage from '@react-native-async-storage/async-storage';
import { FindResult, TgFile, formatFindResult } from './telegramCore';
import { beginResearch, endResearch } from './researchKeepAlive';

/**
 * Background PDF-scan jobs. A scan never blocks one chat reply for minutes:
 * telegram_find_files starts a job, waits a short while, and otherwise hands
 * back a job_id that telegram_job_status can poll. The job keeps the Android
 * foreground service alive (same keep-alive the research tools use). Progress
 * is saved after each page, so if the app is killed the job shows as
 * "interrupted" and can be resumed from its last offset.
 */

export type JobState = 'running' | 'done' | 'stopped' | 'failed' | 'cancelled' | 'interrupted';

export interface FindJob {
  id: string;
  chat: string;
  label?: string;
  query?: string;
  since?: string;
  until?: string;
  max_files: number;
  state: JobState;
  pages: number;
  messages: number;
  found: number;
  next_offset: number | null;
  files: TgFile[];
  result?: FindResult;
  error?: string;
  startedAt: number;
  updatedAt: number;
}

export interface FindRunner {
  (a: {
    chat: string; query?: string; since?: string; until?: string; max_files?: number;
    startOffset?: number; seed?: TgFile[]; isCancelled: () => boolean;
    onProgress: (p: { pages: number; messages: number; found: number; next_offset: number | null; files: TgFile[] }) => void;
  }): Promise<{ label: string; result: FindResult }>;
}

const KEY = 'amitai:telegram:jobs:v1';
const KEEP = 5;
const jobs = new Map<string, FindJob>();
const runners = new Map<string, Promise<void>>();
const cancelled = new Set<string>();
let loaded = false;
let seq = 0;

async function persist(): Promise<void> {
  try {
    const list = [...jobs.values()].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, KEEP);
    await AsyncStorage.setItem(KEY, JSON.stringify(list));
  } catch {}
}

async function ensureLoaded(): Promise<void> {
  if (loaded) return;
  loaded = true;
  try {
    const raw = await AsyncStorage.getItem(KEY);
    for (const j of raw ? (JSON.parse(raw) as FindJob[]) : []) {
      if (!j?.id || jobs.has(j.id)) continue;
      // A job still marked running with no runner in this process died with the app.
      jobs.set(j.id, j.state === 'running' ? { ...j, state: 'interrupted' } : j);
    }
  } catch {}
}

const snapshot = (j: FindJob): FindJob => ({ ...j, files: [...j.files] });

export async function startFindJob(
  run: FindRunner,
  a: { chat: string; query?: string; since?: string; until?: string; max_files?: number; resume_job_id?: string },
): Promise<FindJob> {
  await ensureLoaded();
  let startOffset: number | undefined;
  let seed: TgFile[] = [];
  let base = { chat: a.chat, query: a.query, since: a.since, until: a.until, max_files: a.max_files ?? 50 };
  if (a.resume_job_id) {
    const prev = jobs.get(a.resume_job_id);
    if (!prev) throw new Error(`No job ${a.resume_job_id}. Start a new scan instead.`);
    if (prev.state === 'running') throw new Error('That job is still running. Check it with telegram_job_status.');
    if (prev.next_offset == null) throw new Error('That job already reached the end; there is nothing to resume.');
    startOffset = prev.next_offset;
    seed = prev.files;
    base = { chat: prev.chat, query: prev.query, since: prev.since, until: prev.until, max_files: prev.max_files };
  }
  if ([...jobs.values()].some(j => j.state === 'running')) {
    throw new Error('A Telegram scan is already running. Wait for it or check telegram_job_status. Only one scan runs at a time.');
  }
  const id = `tgjob-${Date.now().toString(36)}-${++seq}`;
  const job: FindJob = {
    id, ...base, state: 'running', pages: 0, messages: 0, found: seed.length,
    next_offset: startOffset ?? null, files: seed, startedAt: Date.now(), updatedAt: Date.now(),
  };
  jobs.set(id, job);
  beginResearch(id);
  const p = (async () => {
    try {
      const { label, result } = await run({
        ...base, startOffset, seed, isCancelled: () => cancelled.has(id),
        onProgress: pr => {
          job.pages = pr.pages; job.messages = pr.messages; job.found = pr.found;
          job.next_offset = pr.next_offset; job.files = pr.files; job.updatedAt = Date.now();
          void persist();
        },
      });
      job.label = label;
      job.result = result;
      job.files = result.files;
      job.found = result.files.length;
      job.pages = result.scanned_pages;
      job.messages = result.scanned_messages;
      job.next_offset = result.next_offset;
      job.state = cancelled.has(id) ? 'cancelled'
        : result.stopped_reason === 'error' || result.stopped_reason === 'history_unavailable' ? 'failed'
        : result.next_offset == null || result.stopped_reason === 'max_files' ? 'done' : 'stopped';
      if (result.stopped_reason === 'error' || result.stopped_reason === 'history_unavailable') job.error = result.detail;
    } catch (e: any) {
      job.state = 'failed';
      job.error = String(e?.message ?? e);
    } finally {
      job.updatedAt = Date.now();
      endResearch(id);
      runners.delete(id);
      await persist();
    }
  })();
  runners.set(id, p);
  return job;
}

/** Wait for a job, but never longer than `ms`. */
export async function waitForJob(id: string, ms: number): Promise<FindJob | undefined> {
  const p = runners.get(id);
  if (p) await Promise.race([p, new Promise<void>(r => setTimeout(() => r(), ms))]);
  return getJob(id);
}

export function getJob(id: string): FindJob | undefined {
  const j = jobs.get(id);
  return j ? snapshot(j) : undefined;
}

export async function getJobAsync(id: string): Promise<FindJob | undefined> {
  await ensureLoaded();
  return getJob(id);
}

export function cancelJob(id: string): boolean {
  if (jobs.get(id)?.state !== 'running') return false;
  cancelled.add(id);
  return true;
}

export const nextStepFor = (j: FindJob): string => {
  switch (j.state) {
    case 'running': return 'Still scanning. Check again in a little while; do not start another scan.';
    case 'done': return j.files.length ? 'Show the files to the user. Forward only the ones they pick, with telegram_forward_files.' : 'No PDFs found. Tell the user; try a different query or chat.';
    case 'stopped': return j.result?.stopped_reason === 'flood_wait'
      ? 'Telegram asked to slow down. Tell the user how long, and resume later with telegram_find_files resume_job_id. Do NOT retry now.'
      : 'Scan stopped early. Show what was found; offer to resume with telegram_find_files resume_job_id.';
    case 'interrupted': return 'The app was closed during the scan. Offer to resume with telegram_find_files resume_job_id.';
    case 'cancelled': return 'The scan was cancelled. Show what was found.';
    default: return 'The scan failed. Tell the user the reason. Do not retry automatically.';
  }
};

export function formatJob(j: FindJob): string {
  const head = [
    `job_id: ${j.id}`,
    `state: ${j.state}`,
    `progress: ${j.pages} pages, ${j.messages} messages checked`,
    `files_found: ${j.found}`,
    ...(j.error ? [`error: ${j.error}`] : []),
    `next_step: ${nextStepFor(j)}`,
  ];
  if (j.result) return `${head.join('\n')}\n\n${formatFindResult(j.result, j.id)}`;
  if (j.files.length) {
    const rows = j.files.map(f => `message_id:${f.message_id} · ${f.file_name} · ${f.size_mb} MB · ${f.date.slice(0, 10)}${f.caption ? ` · caption: ${f.caption}` : ''}`);
    return `${head.join('\n')}\nnext_offset: ${j.next_offset ?? 'none'}\nfiles so far:\n${rows.join('\n')}`;
  }
  return head.join('\n');
}

/** Test hook. */
export function _resetJobsForTests(): void {
  jobs.clear(); runners.clear(); cancelled.clear(); loaded = false; seq = 0;
}
