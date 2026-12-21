/**
 * Map → merge → final → verify, over every key at once.
 *
 *  1. MAP      each chunk (≈20 PDF pages) → structured notes, in parallel, one
 *              request per free key; every note is saved the moment it exists.
 *  2. MERGE    notes are merged in groups, level by level, until they fit the
 *              final budget. Page citations survive every level.
 *  3. FINAL    one request writes the summary from the merged notes.
 *  4. VERIFY   a second request checks the summary against the notes and fixes
 *              errors / omissions.
 *
 * Progress is checkpointed after each request. If every key is at its limit, or
 * the app is closed, the job is saved as "paused" and a later call with the same
 * id continues exactly where it stopped, without repeating finished work.
 */
import {
  AbortedError,
  AllKeysBusyError,
  classifyError,
  KeyScheduler,
  NoUsableKeysError,
  type Health,
  type KeyLimits,
  type SchedulerOptions,
} from './keyScheduler';
import { generate, GeminiError, nativeBaseFrom, type GenOutput, type Part } from './geminiNative';
import { openDocument, type DocKind, type DocSource, type UnitName } from './chunker';
import { planFor, type Tier } from './tiers';
import {
  FINAL_BUDGET_CHARS,
  WORDS_PER_UNIT,
  directSystem,
  directUser,
  finalSystem,
  finalUser,
  mapSystem,
  mapUser,
  reduceSystem,
  reduceUser,
  verifySystem,
  verifyUser,
  type Detail,
  type DocMode,
  type StyleOptions,
} from './prompts';

/* ---------------------------------- types --------------------------------- */

export interface Store {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

export interface JobOptions {
  keys: string[];
  /** model for the many "notes" requests */
  model: string;
  /** model for merge / final / verify (defaults to `model`) */
  finalModel?: string;
  /** OpenAI-compatible base URL from Settings, or the native one; both work */
  baseUrl?: string;
  mode?: DocMode;
  detail?: Detail;
  language?: string;
  focus?: string;
  /**
   * Speed tier (see tiers.ts). When it is set, the tier decides the notes
   * length, the parallelism and whether the slow checking pass runs. The
   * caller normally gets it from `doc.tier`; without a tier the original
   * full-quality pipeline runs unchanged.
   */
  tier?: Tier;
  /** second pass that fixes errors and omissions (default on, skipped for "brief") */
  verify?: boolean;
  limits?: Partial<KeyLimits>;
  perKey?: number;
  maxWaitMs?: number;
  pagesPerChunk?: number;
  health?: Health;
  /** BACKGROUND lane gate (see KeyScheduler) */
  admit?: SchedulerOptions['admit'];
  /** adaptive routing (Module 3): learns speed / success per model and offers the next ladder model when one is overloaded */
  route?: RouteHook;
  fetchImpl?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export type Stage = 'reading' | 'notes' | 'merging' | 'final' | 'verify' | 'done' | 'paused' | 'error';

export interface Progress {
  stage: Stage;
  done: number;
  total: number;
  message: string;
  etaMs?: number;
  keys: { ready: number; cooling: number; dead: number; total: number };
  calls: number;
}

export type JobStatus = 'running' | 'paused' | 'done' | 'error';

export interface JobMeta {
  id: string;
  name: string;
  uri?: string;
  kind: DocKind;
  unit: UnitName;
  totalUnits: number;
  chunks: { s: number; e: number; label: string }[];
  style: StyleOptions;
  model: string;
  finalModel: string;
  verify: boolean;
  tier?: Tier;
  pagesPerChunk?: number;
  status: JobStatus;
  stage: Stage;
  message: string;
  pausedUntil?: number;
  error?: string;
  failed: number[];
  calls: number;
  createdAt: number;
  updatedAt: number;
}

export interface JobResult {
  meta: JobMeta;
  /** the finished summary (only when status is "done") */
  text?: string;
}

export interface RunArgs {
  /** pass an existing id to resume that job */
  id?: string;
  bytes: Uint8Array;
  /** already opened by the caller (saves opening a big PDF twice) */
  doc?: DocSource;
  name: string;
  /** where the file can be read again after a restart */
  uri?: string;
  options: JobOptions;
  store: Store;
  onProgress?: (p: Progress) => void;
  signal?: { aborted: boolean };
}

/* --------------------------------- storage -------------------------------- */

const k = {
  index: 'docsum:index',
  meta: (id: string) => `docsum:${id}:meta`,
  note: (id: string, level: number, i: number) => `docsum:${id}:n:${level}:${i}`,
  draft: (id: string) => `docsum:${id}:draft`,
  result: (id: string) => `docsum:${id}:result`,
};

async function readJson<T>(store: Store, key: string): Promise<T | null> {
  const raw = await store.get(key);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export const loadJob = (store: Store, id: string) => readJson<JobMeta>(store, k.meta(id));
export const loadResult = (store: Store, id: string) => store.get(k.result(id));

export async function listJobs(store: Store): Promise<JobMeta[]> {
  const ids = (await readJson<string[]>(store, k.index)) ?? [];
  const metas = await Promise.all(ids.map(id => loadJob(store, id)));
  return metas.filter((m): m is JobMeta => !!m).sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function deleteJob(store: Store, id: string): Promise<void> {
  const meta = await loadJob(store, id);
  if (meta) {
    for (let i = 0; i < meta.chunks.length; i++) await store.remove(k.note(id, 0, i));
    for (let level = 1; level <= 8; level++) for (let i = 0; i < 64; i++) await store.remove(k.note(id, level, i));
  }
  await store.remove(k.draft(id));
  await store.remove(k.result(id));
  await store.remove(k.meta(id));
  const ids = ((await readJson<string[]>(store, k.index)) ?? []).filter(x => x !== id);
  await store.set(k.index, JSON.stringify(ids));
}

/** The detailed per-chunk notes that overlap a page range (for follow-up questions). */
export async function notesForRange(store: Store, id: string, from: number, to: number): Promise<string> {
  const meta = await loadJob(store, id);
  if (!meta) return '';
  const out: string[] = [];
  for (let i = 0; i < meta.chunks.length; i++) {
    const c = meta.chunks[i];
    if (c.e < from || c.s > to) continue;
    const n = await store.get(k.note(id, 0, i));
    if (n) out.push(n);
  }
  return out.join('\n\n');
}

export const newJobId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/* ---------------------------------- errors -------------------------------- */

class ChunkFailure extends Error {
  constructor(msg: string, public permanent = true) {
    super(msg);
    Object.setPrototypeOf(this, ChunkFailure.prototype);
  }
}
class TransientExhausted extends Error {
  constructor(msg: string) {
    super(msg);
    Object.setPrototypeOf(this, TransientExhausted.prototype);
  }
}

/* ------------------------------- the runner ------------------------------- */

interface Ctx {
  sched: KeyScheduler;
  opts: JobOptions;
  meta: JobMeta;
  store: Store;
  base: string;
  sleep: (ms: number) => Promise<void>;
  signal?: { aborted: boolean };
  calls: number;
  /** requests made by earlier runs of a resumed job */
  baseCalls: number;
  emit: (p: Partial<Progress> & { stage: Stage; message: string }) => void;
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const wordsOf = (s: string) => (s.match(/\S+/g) ?? []).length;
const sumChars = (a: string[]) => a.reduce((n, s) => n + s.length, 0);

/** Optional bridge to keyPool + learning.ts; the pipeline itself stays free of React Native imports. */
export interface RouteHook {
  record(model: string, ok: boolean, ms: number): void;
  /** the next model of the user's ladder that has a ready key; null = stay on this one */
  next(model: string): Promise<string | null> | string | null;
}

const isBusy503 = (status: number, raw: string) => status === 503 || /\bUNAVAILABLE\b|overloaded|high demand/i.test(raw);

async function callModel(
  ctx: Ctx,
  req: { model: string; system: string; parts: Part[]; est: number; maxOut: number },
): Promise<GenOutput> {
  let transient = 0;
  let rotations = 0;
  let maxOut = req.maxOut;
  let grew = false;
  let model = req.model;
  let busy = 0;

  for (;;) {
    if (ctx.signal?.aborted) throw new AbortedError();
    const lease = await ctx.sched.acquire(req.est + maxOut, model);
    let out: GenOutput;
    const startedAt = Date.now();
    try {
      ctx.calls++;
      out = await generate({
        key: lease.key,
        model,
        system: req.system,
        parts: req.parts,
        maxOutputTokens: maxOut,
        baseUrl: ctx.base,
        signal: ctx.signal,
        fetchImpl: ctx.opts.fetchImpl,
      });
    } catch (e: any) {
      const status = e instanceof GeminiError ? e.status : 0;
      const raw: string = e?.raw ?? e?.message ?? String(e);
      const kind = await ctx.sched.release(lease, { error: { status, raw } });
      if (kind === 'abort') throw new AbortedError();
      const overloaded = kind === 'retry' && isBusy503(status, raw);
      if (kind === 'rate' || kind === 'daily' || overloaded) ctx.opts.route?.record(model, false, 0);
      if (overloaded && ++busy >= 2 && ctx.opts.route) {
        // two busy answers in a row: the MODEL is overloaded, not the key -> the next model of the ladder takes over
        const alt = await ctx.opts.route.next(model);
        if (alt && alt !== model) { model = alt; busy = 0; continue; }
      }
      if (kind === 'rate' || kind === 'daily' || kind === 'bad') {
        // another key will take it; the scheduler has benched this one
        if (++rotations > 400) throw new TransientExhausted('Too many rate-limit retries');
        continue;
      }
      if (kind === 'retry') {
        if (++transient >= 5) throw new TransientExhausted(raw.slice(0, 200));
        await ctx.sleep(Math.min(30_000, 1500 * 2 ** transient));
        continue;
      }
      throw new ChunkFailure(raw.slice(0, 300));
    }

    await ctx.sched.release(lease, { tokens: out.promptTokens + out.outTokens });
    ctx.opts.route?.record(model, true, Date.now() - startedAt);
    busy = 0;

    if (out.finishReason === 'MAX_TOKENS' && !grew && maxOut < 16_000) {
      grew = true;
      maxOut = 16_000;
      continue;
    }
    if (!out.text.trim()) {
      if (out.blocked) throw new ChunkFailure(`blocked by the model (${out.blocked})`);
      if (++transient >= 3) throw new ChunkFailure('the model returned an empty answer');
      continue;
    }
    return out;
  }
}

/** @internal exported only for the unit test of the 503 fast-switch */
export const __callModelForTest = callModel;

/** Run `fn` for each id with up to `conc` at a time. Chunk-level failures are collected, others abort. */
async function runPool(
  ids: number[],
  conc: number,
  fn: (id: number) => Promise<void>,
  onFail: (id: number, e: ChunkFailure) => Promise<void>,
): Promise<void> {
  let next = 0;
  let fatal: unknown = null;
  const worker = async () => {
    while (!fatal) {
      const at = next++;
      if (at >= ids.length) return;
      try {
        await fn(ids[at]);
      } catch (e) {
        if (e instanceof ChunkFailure) {
          try {
            await onFail(ids[at], e);
          } catch (e2) {
            fatal = fatal ?? e2;
          }
        } else {
          fatal = fatal ?? e;
        }
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(conc, ids.length)) }, worker));
  if (fatal) throw fatal;
}

async function saveMeta(ctx: Ctx, patch: Partial<JobMeta> = {}): Promise<void> {
  Object.assign(ctx.meta, patch, { updatedAt: Date.now(), calls: ctx.baseCalls + ctx.calls });
  await ctx.store.set(k.meta(ctx.meta.id), JSON.stringify(ctx.meta));
}

/* ---- merge planning: deterministic, so a resumed job rebuilds the same groups ---- */

const GROUP_MAX_NOTES = 6;
const GROUP_MAX_CHARS = 45_000;

export function planGroups(notes: string[]): number[][] {
  const groups: number[][] = [];
  let cur: number[] = [];
  let chars = 0;
  for (let i = 0; i < notes.length; i++) {
    if (cur.length && (cur.length >= GROUP_MAX_NOTES || chars + notes[i].length > GROUP_MAX_CHARS)) {
      groups.push(cur);
      cur = [];
      chars = 0;
    }
    cur.push(i);
    chars += notes[i].length;
  }
  if (cur.length) groups.push(cur);
  // a lone trailing note joins the previous group instead of passing through unmerged
  if (groups.length > 1 && groups[groups.length - 1].length === 1) {
    const last = groups.pop() as number[];
    groups[groups.length - 1].push(...last);
  }
  return groups;
}

/* ---------------------------------- main ---------------------------------- */

export async function summarizeDocument(args: RunArgs): Promise<JobResult> {
  const { store, options: opts } = args;
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)));
  const style: StyleOptions = {
    mode: opts.mode ?? 'general',
    detail: opts.detail ?? 'standard',
    language: opts.language ?? 'same as the document',
    focus: opts.focus,
  };

  const keys = [...new Set(opts.keys.filter(Boolean))];
  if (!keys.length) throw new Error('No Gemini API key is set. Add at least one key in Settings.');

  const emitRaw = args.onProgress;
  let sched!: KeyScheduler;
  let calls = 0;
  const startedAt = now();
  const emit: Ctx['emit'] = p => {
    emitRaw?.({
      done: 0,
      total: 0,
      keys: sched?.snapshot() ?? { ready: 0, cooling: 0, dead: 0, total: keys.length },
      calls,
      ...p,
    });
  };

  emit({ stage: 'reading', message: 'Reading the file…' });
  const doc: DocSource = args.doc ?? (await openDocument(args.bytes, args.name, { pagesPerChunk: opts.pagesPerChunk }));

  const tier: Tier | undefined = opts.tier ?? doc.tier;
  const plan = tier ? planFor(tier) : null;

  // resume if the id is known and the file produces the same plan
  let meta = args.id ? await loadJob(store, args.id) : null;
  if (meta && (meta.chunks.length !== doc.chunks.length || meta.totalUnits !== doc.totalUnits)) {
    // the file is not the one this job was made from: old notes must not leak into the new run
    await deleteJob(store, meta.id);
    meta = null;
  }
  if (!meta) {
    meta = {
      id: args.id ?? newJobId(),
      name: args.name,
      uri: args.uri,
      kind: doc.kind,
      unit: doc.unit,
      totalUnits: doc.totalUnits,
      chunks: doc.chunks.map(c => ({ s: c.start, e: c.end, label: c.label })),
      style,
      model: opts.model,
      finalModel: opts.finalModel ?? opts.model,
      verify: opts.verify ?? (plan ? plan.verifyByDefault || (style.detail === 'detailed' && tier === 'deep') : true),
      tier,
      pagesPerChunk: opts.pagesPerChunk,
      status: 'running',
      stage: 'notes',
      message: 'Starting…',
      failed: [],
      calls: 0,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    const ids = (await readJson<string[]>(store, k.index)) ?? [];
    await store.set(k.index, JSON.stringify([meta.id, ...ids.filter(x => x !== meta!.id)]));
  } else {
    // a resumed job keeps the style it started with, so notes and final match
    meta.status = 'running';
    meta.error = undefined;
    meta.pausedUntil = undefined;
  }
  const job = meta;
  const finalStyle = job.style;

  sched = new KeyScheduler(keys, {
    limits: opts.limits,
    perKey: opts.perKey ?? plan?.perKey ?? 1,
    health: opts.health,
    admit: opts.admit,
    maxWaitMs: opts.maxWaitMs ?? 5 * 60_000,
    now,
    sleep,
    signal: args.signal,
  });

  const ctx: Ctx = {
    sched,
    opts,
    meta: job,
    store,
    base: nativeBaseFrom(opts.baseUrl),
    sleep,
    signal: args.signal,
    calls: 0,
    baseCalls: job.calls,
    emit: p => {
      calls = ctx.calls;
      emit(p);
    },
  };

  const unit = doc.unit;
  const total = doc.chunks.length;

  const footerFor = () =>
    `\n\n---\n*Processed ${doc.totalUnits} ${unit}${doc.totalUnits === 1 ? '' : 's'} in ${total} part${total === 1 ? '' : 's'} with ${ctx.baseCalls + ctx.calls} request${ctx.baseCalls + ctx.calls === 1 ? '' : 's'} over ${sched.size} key${sched.size === 1 ? '' : 's'}.*` +
    (job.failed.length ? `\n*Not covered: ${job.failed.map(i => job.chunks[i].label).join(', ')}.*` : '');

  const finish = async (body: string): Promise<JobResult> => {
    const text = body + footerFor();
    await store.set(k.result(job.id), text);
    await saveMeta(ctx, { status: 'done', stage: 'done', message: 'Done' });
    ctx.emit({ stage: 'done', done: 1, total: 1, message: `Done in ${Math.round((now() - startedAt) / 1000)} s` });
    return { meta: job, text };
  };

  try {
    /* ------------- fast tier: one request reads the file and writes the summary ------------- */
    if (tier === 'fast' && total === 1) {
      let direct = await store.get(k.draft(job.id));
      if (!direct) {
        const c = doc.chunks[0];
        ctx.emit({ stage: 'final', done: 0, total: 1, message: 'Reading the file and writing the summary…' });
        await saveMeta(ctx, { stage: 'final', message: 'Reading the file and writing the summary…' });
        const content = await doc.payload(c);
        const out = await callModel(ctx, {
          model: job.finalModel,
          system: directSystem(finalStyle),
          parts: [
            ...content,
            { text: directUser(job.name, `${unit}s 1-${doc.totalUnits} of ${doc.totalUnits}.`, finalStyle, { exec: { brief: 120, standard: 300, detailed: 500 }[finalStyle.detail] }) },
          ],
          est: c.estTokens + 2500,
          maxOut: 16_000,
        });
        direct = out.text.trim();
        await store.set(k.draft(job.id), direct);
        // follow-up questions read from these notes, so keep the summary there too
        await store.set(k.note(job.id, 0, 0), direct);
      }
      return await finish(direct);
    }

    /* ------------------------------ 1. notes ------------------------------ */
    const have: (string | null)[] = await Promise.all(doc.chunks.map(c => store.get(k.note(job.id, 0, c.index))));
    const pending = doc.chunks.filter(c => !have[c.index]).map(c => c.index);
    let done = total - pending.length;
    let fatalFails = 0;
    let lastFail = '';
    ctx.emit({ stage: 'notes', done, total, message: `Reading ${doc.totalUnits} ${unit}s in ${total} parts` });
    await saveMeta(ctx, { stage: 'notes', message: `0/${total} parts` });

    const mapStarted = now();
    const doneAtStart = done;
    await runPool(
      pending,
      sched.concurrency,
      async idx => {
        const c = doc.chunks[idx];
        const content = await doc.payload(c);
        const units = c.end - c.start + 1;
        const words = clamp(Math.round(units * WORDS_PER_UNIT[finalStyle.detail] * (plan?.notesFactor ?? 1)), 150, 1400);
        const parts: Part[] = [...content, { text: mapUser(c.label, c.start, c.end, unit, finalStyle, words) }];
        const out = await callModel(ctx, {
          model: job.model,
          system: mapSystem(finalStyle),
          parts,
          est: c.estTokens + 1200,
          maxOut: clamp(words * 5, 4096, 16_000),
        });
        have[idx] = out.text.trim();
        await store.set(k.note(job.id, 0, idx), have[idx] as string);
        done++;
        const elapsed = now() - mapStarted;
        const finishedHere = done - doneAtStart;
        ctx.emit({
          stage: 'notes',
          done,
          total,
          message: `Notes ${done}/${total} (${c.label} done)`,
          etaMs: finishedHere > 0 ? Math.round((elapsed / finishedHere) * (total - done)) : undefined,
        });
        await saveMeta(ctx, { message: `${done}/${total} parts` });
      },
      async (idx, e) => {
        const c = doc.chunks[idx];
        fatalFails++;
        lastFail = e.message;
        if (fatalFails >= Math.max(3, Math.ceil(total * 0.25))) {
          throw new Error(`Too many parts failed (${lastFail}). Check the model name and the keys.`);
        }
        have[idx] = `### ${c.label}\n[Notes for ${c.label} could not be produced: ${e.message}]`;
        await store.set(k.note(job.id, 0, idx), have[idx] as string);
        job.failed = [...new Set([...job.failed, idx])];
        done++;
        ctx.emit({ stage: 'notes', done, total, message: `${c.label} skipped (${e.message.slice(0, 60)})` });
        await saveMeta(ctx);
      },
    );

    /* ------------------------------ 2. merge ------------------------------ */
    let level = 0;
    let notes = have.map(n => n ?? '');
    let ranges = doc.chunks.map(c => ({ s: c.start, e: c.end }));
    const budget = FINAL_BUDGET_CHARS[finalStyle.detail];

    while (sumChars(notes) > budget && notes.length > 1 && level < 6) {
      const groups = planGroups(notes);
      const nextLevel = level + 1;
      const merged: string[] = new Array(groups.length).fill('');
      const gRanges = groups.map(g => ({ s: ranges[g[0]].s, e: ranges[g[g.length - 1]].e }));
      const stored = await Promise.all(groups.map((_g, gi) => store.get(k.note(job.id, nextLevel, gi))));
      stored.forEach((v, gi) => (merged[gi] = v ?? ''));
      const todo = groups.map((_g, gi) => gi).filter(gi => !merged[gi]);
      let mdone = groups.length - todo.length;
      ctx.emit({ stage: 'merging', done: mdone, total: groups.length, message: `Merging notes, round ${nextLevel}` });
      await saveMeta(ctx, { stage: 'merging', message: `Merging notes, round ${nextLevel}` });

      await runPool(
        todo,
        sched.concurrency,
        async gi => {
          const g = groups[gi];
          const group = g.map(i => notes[i]);
          const inWords = group.reduce((n, s) => n + wordsOf(s), 0);
          const target = clamp(Math.round(inWords * 0.55), 250, 3500);
          const rl = `${unit}s ${gRanges[gi].s}-${gRanges[gi].e}`;
          const out = await callModel(ctx, {
            model: job.finalModel,
            system: reduceSystem(finalStyle),
            parts: [{ text: reduceUser(group, rl, target) }],
            est: Math.ceil(sumChars(group) / 3.2) + 800,
            maxOut: clamp(target * 5, 4096, 16_000),
          });
          merged[gi] = out.text.trim();
          await store.set(k.note(job.id, nextLevel, gi), merged[gi]);
          mdone++;
          ctx.emit({ stage: 'merging', done: mdone, total: groups.length, message: `Merged ${mdone}/${groups.length} (round ${nextLevel})` });
        },
        async (gi, e) => {
          // a failed merge keeps the originals side by side rather than losing them
          merged[gi] = groups[gi].map(i => notes[i]).join('\n\n');
          await store.set(k.note(job.id, nextLevel, gi), merged[gi]);
          mdone++;
          ctx.emit({ stage: 'merging', done: mdone, total: groups.length, message: `Merge fallback: ${e.message.slice(0, 60)}` });
        },
      );

      // no progress (every merge fell back): stop shrinking and go to the final stage
      const shrunk = sumChars(merged) < sumChars(notes) * 0.97;
      notes = merged;
      ranges = gRanges;
      level = nextLevel;
      if (!shrunk) break;
    }

    /* ------------------------------ 3. final ------------------------------ */
    const failedNote = job.failed.length
      ? ` Parts that could not be read: ${job.failed.map(i => job.chunks[i].label).join(', ')}.`
      : '';
    const coverage = `${unit}s 1-${doc.totalUnits} of ${doc.totalUnits}.${failedNote}`;
    const joined = notes.join('\n\n---\n\n');
    const execWords = { brief: 120, standard: 300, detailed: 500 }[finalStyle.detail];

    let draft = await store.get(k.draft(job.id));
    if (!draft) {
      ctx.emit({ stage: 'final', done: 0, total: 1, message: 'Writing the final summary…' });
      await saveMeta(ctx, { stage: 'final', message: 'Writing the final summary…' });
      const out = await callModel(ctx, {
        model: job.finalModel,
        system: finalSystem(finalStyle),
        parts: [{ text: finalUser(joined, job.name, coverage, finalStyle, { exec: execWords }) }],
        est: Math.ceil(joined.length / 3.2) + 1500,
        maxOut: 16_000,
      });
      draft = out.text.trim();
      await store.set(k.draft(job.id), draft);
    }

    /* ------------------------------ 4. verify ----------------------------- */
    let text = draft;
    if (job.verify && finalStyle.detail !== 'brief') {
      ctx.emit({ stage: 'verify', done: 0, total: 1, message: 'Checking the summary against the notes…' });
      await saveMeta(ctx, { stage: 'verify', message: 'Checking the summary against the notes…' });
      try {
        const out = await callModel(ctx, {
          model: job.finalModel,
          system: verifySystem(finalStyle),
          parts: [{ text: verifyUser(draft, joined) }],
          est: Math.ceil((joined.length + draft.length) / 3.2) + 1500,
          maxOut: 16_000,
        });
        const fixed = out.text.trim();
        // a truncated or collapsed answer is worse than the draft: keep the draft then
        if (fixed.length >= draft.length * 0.7) text = fixed;
      } catch (e) {
        if (e instanceof AllKeysBusyError || e instanceof AbortedError || e instanceof NoUsableKeysError) throw e;
        // verification is a bonus; the draft is already good
      }
    }

    return await finish(text);
  } catch (e: any) {
    if (e instanceof AllKeysBusyError) {
      await saveMeta(ctx, {
        status: 'paused',
        stage: 'paused',
        pausedUntil: now() + e.retryAfterMs,
        message: e.message,
      });
      ctx.emit({ stage: 'paused', message: e.message });
      return { meta: job };
    }
    if (e instanceof AbortedError) {
      await saveMeta(ctx, { status: 'paused', stage: 'paused', message: 'Stopped. It can be continued.' });
      ctx.emit({ stage: 'paused', message: 'Stopped. It can be continued.' });
      return { meta: job };
    }
    if (e instanceof TransientExhausted) {
      await saveMeta(ctx, {
        status: 'paused',
        stage: 'paused',
        pausedUntil: now() + 120_000,
        message: `Google is not answering properly (${e.message}). Progress is saved; continue in a few minutes.`,
      });
      ctx.emit({ stage: 'paused', message: job.message });
      return { meta: job };
    }
    const msg = e?.message ?? String(e);
    await saveMeta(ctx, { status: 'error', stage: 'error', error: msg, message: msg });
    ctx.emit({ stage: 'error', message: msg });
    return { meta: job };
  }
}
