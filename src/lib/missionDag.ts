/**
 * Sovereign · Module 2 — DAG mission engine (pure TypeScript, no React Native imports; unit-tested).
 *
 * A mission is a small graph of steps. Edges are:
 *  - sequential:   `deps: ['a']`                      runs after `a` finished
 *  - parallel:     two steps with the same deps       run together (up to `maxParallel`)
 *  - conditional:  `when(outputs)`                    false -> step is skipped
 *  - fallback:     `fallbackFor: 'x'`                 runs ONLY when step `x` failed (e.g. ifBlocked -> shizukuFallback)
 *
 * After every finished step a checkpoint {missionId, kind, input, currentStep, completedOutputs, timestamp}
 * is written, so a mission killed by Android memory pressure resumes from the last completed step.
 * Step functions are code and cannot be stored: a checkpoint keeps `kind` + `input`, and the graph is rebuilt
 * by a registered builder when the mission resumes.
 */

export type StepStatus = 'pending' | 'running' | 'done' | 'skipped' | 'failed';
export type MissionStatus = 'running' | 'done' | 'failed' | 'cancelled' | 'paused';
export type MissionSource = 'voice' | 'share' | 'notification' | 'telegram' | 'schedule' | 'tool';

export interface StepCtx {
  missionId: string;
  input: any;
  /** Outputs of every step that has finished so far (also those restored from a checkpoint). */
  outputs: Record<string, any>;
  isCancelled(): boolean;
  log(kind: string, text: string): void;
  /** A temp file to delete if the mission fails or is cancelled. */
  addTemp(path: string): void;
  /** Extra rollback action (release a lock, stop a WebView ...). Runs on failure / cancel, newest first. */
  onRollback(fn: () => Promise<void> | void): void;
}

export interface StepDef {
  id: string;
  deps?: string[];
  when?: (outputs: Record<string, any>, input: any) => boolean;
  fallbackFor?: string;
  /** A failure of an optional step does not fail the mission. */
  optional?: boolean;
  /** A step that waits for the user (APK yes/no, CAPTCHA): it can return {__pause: reason} to pause the mission. */
  run(ctx: StepCtx): Promise<any>;
}

export interface MissionSpec { kind: string; goal: string; source: MissionSource; input: any; steps: StepDef[] }

export interface Checkpoint {
  missionId: string; kind: string; goal: string; source: MissionSource; input: any;
  status: MissionStatus; currentStep: string;
  stepStatus: Record<string, StepStatus>; stepErrors: Record<string, string>;
  completedOutputs: Record<string, any>;
  temps: string[]; timestamp: number; pauseReason?: string; error?: string;
}

export interface KV { get(key: string): Promise<string | null>; set(key: string, v: string): Promise<void>; remove(key: string): Promise<void>; /** optional: lists stored keys (AsyncStorage.getAllKeys) so old checkpoints can be cleaned */ keys?(): Promise<string[]> }

export interface EngineDeps {
  store: KV;
  now?: () => number;
  deleteFile?: (path: string) => Promise<void>;
  log?: (line: string) => void;
  maxParallel?: number;
  /** Rebuilds the step graph of a stored mission after a crash. */
  builders?: Record<string, (input: any, goal: string, source: MissionSource) => StepDef[]>;
  /** Called once a mission stops for good or pauses (episodic memory, Telegram relay ...). Errors are ignored. */
  onFinish?: (cp: Checkpoint) => void | Promise<void>;
}

const CP_PREFIX = 'amitai:mission:cp:';
export const CHECKPOINT_KEEP_DAYS = 7;
export const CHECKPOINT_KEEP_MAX = 15;
export const ACTIVE_KEY = 'amitai:mission:active:v1';
const MAX_OUTPUT_CHARS = 20_000;

/** Checkpoints must stay small: huge strings are trimmed, never dropped silently. */
export function trimOutput(v: any, max = MAX_OUTPUT_CHARS): any {
  if (typeof v === 'string') return v.length > max ? v.slice(0, max) + `…[+${v.length - max} chars]` : v;
  if (Array.isArray(v)) return v.slice(0, 200).map(x => trimOutput(x, max));
  if (v && typeof v === 'object') {
    const o: any = {};
    for (const k of Object.keys(v)) o[k] = trimOutput(v[k], max);
    return o;
  }
  return v;
}

export function validateSteps(steps: StepDef[]): void {
  const ids = new Set<string>();
  for (const s of steps) {
    if (ids.has(s.id)) throw new Error(`duplicate step ${s.id}`);
    ids.add(s.id);
  }
  for (const s of steps) {
    for (const d of [...(s.deps ?? []), ...(s.fallbackFor ? [s.fallbackFor] : [])])
      if (!ids.has(d)) throw new Error(`step ${s.id} depends on unknown step ${d}`);
  }
  // cycle check (Kahn)
  const indeg = new Map<string, number>();
  const edges = new Map<string, string[]>();
  for (const s of steps) {
    const all = [...(s.deps ?? []), ...(s.fallbackFor ? [s.fallbackFor] : [])];
    indeg.set(s.id, all.length);
    for (const d of all) edges.set(d, [...(edges.get(d) ?? []), s.id]);
  }
  const q = [...indeg].filter(([, n]) => n === 0).map(([id]) => id);
  let seen = 0;
  while (q.length) {
    const id = q.shift()!; seen++;
    for (const n of edges.get(id) ?? []) { indeg.set(n, indeg.get(n)! - 1); if (indeg.get(n) === 0) q.push(n); }
  }
  if (seen !== steps.length) throw new Error('mission graph has a cycle');
}

const terminal = (s: StepStatus) => s === 'done' || s === 'skipped' || s === 'failed';

export class MissionEngine {
  private cancelled = new Set<string>();
  private rollbacks = new Map<string, Array<() => Promise<void> | void>>();
  private locks = new Map<string, string>();
  constructor(private deps: EngineDeps) {}

  private now() { return (this.deps.now ?? Date.now)(); }
  private log(line: string) { (this.deps.log ?? (() => {}))(`[JarvisSovereign] Mission | ${line}`); }

  /** Cooperative lock (one owner per name). Released automatically when the mission ends. */
  acquireLock(name: string, missionId: string): boolean {
    const owner = this.locks.get(name);
    if (owner && owner !== missionId) return false;
    this.locks.set(name, missionId);
    return true;
  }
  releaseLocks(missionId: string) { for (const [k, v] of [...this.locks]) if (v === missionId) this.locks.delete(k); }
  lockCount() { return this.locks.size; }

  cancel(missionId: string) { this.cancelled.add(missionId); }

  async load(missionId: string): Promise<Checkpoint | null> {
    const raw = await this.deps.store.get(CP_PREFIX + missionId);
    if (!raw) return null;
    try { return JSON.parse(raw) as Checkpoint; } catch { return null; }
  }

  private async save(cp: Checkpoint) {
    cp.timestamp = this.now();
    await this.deps.store.set(CP_PREFIX + cp.missionId, JSON.stringify(cp));
    if (cp.status === 'running' || cp.status === 'paused') await this.deps.store.set(ACTIVE_KEY, JSON.stringify({ missionId: cp.missionId, timestamp: cp.timestamp }));
  }

  /** Missions that were running when the process died (candidates for resume). */
  async interrupted(): Promise<Checkpoint | null> {
    const raw = await this.deps.store.get(ACTIVE_KEY);
    if (!raw) return null;
    try {
      const { missionId } = JSON.parse(raw);
      const cp = await this.load(missionId);
      return cp && cp.status === 'running' ? cp : null;
    } catch { return null; }
  }

  async start(spec: MissionSpec, missionId = `m_${this.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`): Promise<Checkpoint> {
    validateSteps(spec.steps);
    const cp: Checkpoint = {
      missionId, kind: spec.kind, goal: spec.goal, source: spec.source, input: spec.input, status: 'running',
      currentStep: '', stepStatus: Object.fromEntries(spec.steps.map(s => [s.id, 'pending' as StepStatus])),
      stepErrors: {}, completedOutputs: {}, temps: [], timestamp: this.now(),
    };
    await this.save(cp);
    return this.run(cp, spec.steps);
  }

  /** Resume after a crash / pause: finished steps keep their outputs and are not run again. */
  async resume(missionId: string): Promise<Checkpoint> {
    const cp = await this.load(missionId);
    if (!cp) throw new Error(`no saved mission ${missionId}`);
    if (cp.status === 'done' || cp.status === 'cancelled') return cp;
    const build = this.deps.builders?.[cp.kind];
    if (!build) throw new Error(`cannot resume: no builder for ${cp.kind}`);
    const steps = build(cp.input, cp.goal, cp.source);
    validateSteps(steps);
    for (const s of steps) {
      // every unfinished step is decided again (a step skipped because of a failure may now be able to run)
      if (cp.stepStatus[s.id] !== 'done') cp.stepStatus[s.id] = 'pending';
    }
    cp.stepErrors = {};
    cp.status = 'running'; cp.pauseReason = undefined; cp.error = undefined;
    this.cancelled.delete(missionId);
    this.log(`resume ${missionId} from ${Object.values(cp.stepStatus).filter(s => s === 'done').length}/${steps.length} done`);
    return this.run(cp, steps);
  }

  private async rollback(cp: Checkpoint) {
    const fns = this.rollbacks.get(cp.missionId) ?? [];
    for (const fn of [...fns].reverse()) { try { await fn(); } catch { /* keep cleaning */ } }
    this.rollbacks.delete(cp.missionId);
    for (const p of cp.temps) { try { await this.deps.deleteFile?.(p); } catch { /* already gone */ } }
    cp.temps = [];
    this.releaseLocks(cp.missionId);
  }

  private async run(cp: Checkpoint, steps: StepDef[]): Promise<Checkpoint> {
    const byId = new Map(steps.map(s => [s.id, s]));
    const maxPar = Math.max(1, this.deps.maxParallel ?? 3);
    const ctxFor = (): StepCtx => ({
      missionId: cp.missionId, input: cp.input, outputs: cp.completedOutputs,
      isCancelled: () => this.cancelled.has(cp.missionId),
      log: (kind, text) => this.log(`${cp.missionId} ${kind}: ${text}`),
      addTemp: p => { if (!cp.temps.includes(p)) cp.temps.push(p); },
      onRollback: fn => { this.rollbacks.set(cp.missionId, [...(this.rollbacks.get(cp.missionId) ?? []), fn]); },
    });
    let paused = '';
    try {
      for (;;) {
        if (this.cancelled.has(cp.missionId)) { cp.status = 'cancelled'; break; }
        // 1) settle steps whose condition / fallback decision is already known
        let settled = false;
        for (const s of steps) {
          if (cp.stepStatus[s.id] !== 'pending') continue;
          const needs = [...(s.deps ?? []), ...(s.fallbackFor ? [s.fallbackFor] : [])];
          if (!needs.every(d => terminal(cp.stepStatus[d]))) continue;
          // a failed dependency only blocks this step when no fallback for it succeeded
          const recovered = (d: string) => steps.some(f => f.fallbackFor === d && cp.stepStatus[f.id] === 'done');
          const depFailed = (s.deps ?? []).some(d => cp.stepStatus[d] === 'failed' && !recovered(d));
          const skip =
            depFailed ||
            (s.fallbackFor ? cp.stepStatus[s.fallbackFor] !== 'failed' : false) ||
            (s.when ? !safeWhen(s.when, cp.completedOutputs, cp.input) : false);
          if (skip) { cp.stepStatus[s.id] = 'skipped'; settled = true; }
        }
        if (settled) await this.save(cp);
        // 2) ready steps
        const ready = steps.filter(s => cp.stepStatus[s.id] === 'pending' &&
          [...(s.deps ?? []), ...(s.fallbackFor ? [s.fallbackFor] : [])].every(d => terminal(cp.stepStatus[d]))).slice(0, maxPar);
        if (!ready.length) break;
        for (const s of ready) cp.stepStatus[s.id] = 'running';
        cp.currentStep = ready.map(s => s.id).join('+');
        await this.save(cp);
        const ctx = ctxFor();
        const results = await Promise.all(ready.map(async s => {
          try { return { id: s.id, ok: true as const, out: await s.run(ctx) }; }
          catch (e: any) { return { id: s.id, ok: false as const, err: String(e?.message ?? e).slice(0, 400) }; }
        }));
        for (const r of results) {
          if (r.ok) {
            if (r.out && typeof r.out === 'object' && typeof r.out.__pause === 'string') {
              paused = r.out.__pause;
              cp.stepStatus[r.id] = 'pending';           // re-run (or be answered) on resume
              cp.completedOutputs[r.id + ':pause'] = trimOutput(r.out);
            } else { cp.stepStatus[r.id] = 'done'; cp.completedOutputs[r.id] = trimOutput(r.out); }
          } else { cp.stepStatus[r.id] = 'failed'; cp.stepErrors[r.id] = r.err; }
        }
        await this.save(cp);
        if (paused) break;
      }
      if (cp.status === 'cancelled') { /* handled below */ }
      else if (paused) { cp.status = 'paused'; cp.pauseReason = paused; }
      else {
        // mission fails when a non-optional step failed and no fallback for it succeeded
        const unrecovered = steps.filter(s => cp.stepStatus[s.id] === 'failed' && !s.optional &&
          !steps.some(f => f.fallbackFor === s.id && cp.stepStatus[f.id] === 'done'));
        if (unrecovered.length) { cp.status = 'failed'; cp.error = unrecovered.map(s => `${s.id}: ${cp.stepErrors[s.id]}`).join('; '); }
        else cp.status = 'done';
      }
    } catch (e: any) {
      cp.status = 'failed'; cp.error = String(e?.message ?? e).slice(0, 400);
    } finally {
      if (cp.status === 'failed' || cp.status === 'cancelled') await this.rollback(cp);
      else if (cp.status === 'done') { this.rollbacks.delete(cp.missionId); this.releaseLocks(cp.missionId); }
      await this.save(cp);
      if (cp.status !== 'running' && cp.status !== 'paused') await this.deps.store.remove(ACTIVE_KEY);
      this.cancelled.delete(cp.missionId);
      try { await this.deps.onFinish?.(cp); } catch { /* a logger must never change the mission result */ }
      // onFinish may add evidence (e.g. the critic report) -> store the final checkpoint again so it survives a restart.
      if (this.deps.onFinish) { try { await this.save(cp); } catch { /* best effort */ } }
      this.log(`${cp.missionId} ${cp.kind} -> ${cp.status}${cp.error ? ` (${cp.error})` : ''}`);
    }
    return cp;
  }
}

function safeWhen(fn: NonNullable<StepDef['when']>, outputs: Record<string, any>, input: any): boolean {
  try { return !!fn(outputs, input); } catch { return false; }
}

/* ---------------------------------------------------------------- unified queue */

const SOURCE_RANK: Record<MissionSource, number> = { voice: 0, tool: 0, share: 1, telegram: 2, notification: 3, schedule: 4 };

export interface QueuedMission { id: string; spec: MissionSpec; resolve: (cp: Checkpoint) => void }

/**
 * ONE queue, ONE mission at a time (4 GB phone, one offscreen WebView). Direct commands jump ahead of
 * background sources (share, Telegram, notifications, schedules).
 */
export interface QueueOptions {
  /**
   * Module 6 device-aware throttling: returns a reason while a mission of this source must wait (battery < 20 %, low RAM,
   * a busy app in front), or null. Only background sources are ever held; a direct command always runs.
   */
  gate?: (source: MissionSource) => Promise<string | null>;
  retryMs?: number;
  log?: (line: string) => void;
}

export class MissionQueue {
  private q: QueuedMission[] = [];
  private busy = false;
  private currentId = '';
  private retry: ReturnType<typeof setTimeout> | null = null;
  constructor(private engine: MissionEngine, private opt: QueueOptions = {}) {}

  size() { return this.q.length + (this.busy ? 1 : 0); }
  current() { return this.currentId; }

  enqueue(spec: MissionSpec): { id: string; done: Promise<Checkpoint> } {
    const id = `m_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    if (this.retry) { clearTimeout(this.retry); this.retry = null; }
    const done = new Promise<Checkpoint>(resolve => {
      this.q.push({ id, spec, resolve });
      this.q.sort((a, b) => SOURCE_RANK[a.spec.source] - SOURCE_RANK[b.spec.source]);   // stable for equal ranks
    });
    void this.pump();
    return { id, done };
  }

  /** Removes a waiting mission, or cancels the running one. */
  cancel(id: string): 'dequeued' | 'cancelling' | 'unknown' {
    const i = this.q.findIndex(m => m.id === id);
    if (i >= 0) {
      const [m] = this.q.splice(i, 1);
      m.resolve({
        missionId: id, kind: m.spec.kind, goal: m.spec.goal, source: m.spec.source, input: m.spec.input, status: 'cancelled',
        currentStep: '', stepStatus: {}, stepErrors: {}, completedOutputs: {}, temps: [], timestamp: Date.now(),
      });
      return 'dequeued';
    }
    if (this.currentId === id) { this.engine.cancel(id); return 'cancelling'; }
    return 'unknown';
  }

  private async pump() {
    if (this.busy) return;
    this.busy = true;
    try {
      while (this.q.length) {
        // pick the first mission the device may run right now (direct commands first; held background ones wait)
        let idx = -1; let held = '';
        for (let i = 0; i < this.q.length; i++) {
          const why = this.opt.gate ? await this.opt.gate(this.q[i].spec.source).catch(() => null) : null;
          if (!why) { idx = i; break; }
          held = why;
        }
        if (idx < 0) {
          this.opt.log?.(`[JarvisSovereign] Mission | ${this.q.length} background mission(s) waiting: ${held}`);
          this.retry = setTimeout(() => { this.retry = null; void this.pump(); }, this.opt.retryMs ?? 30_000);
          break;
        }
        const [m] = this.q.splice(idx, 1);
        this.currentId = m.id;
        let cp: Checkpoint;
        try { cp = await this.engine.start(m.spec, m.id); }
        catch (e: any) {
          cp = { missionId: m.id, kind: m.spec.kind, goal: m.spec.goal, source: m.spec.source, input: m.spec.input, status: 'failed',
            currentStep: '', stepStatus: {}, stepErrors: {}, completedOutputs: {}, temps: [], timestamp: Date.now(), error: String(e?.message ?? e) };
        }
        m.resolve(cp);
      }
    } finally { this.busy = false; this.currentId = ''; }
  }
}


/**
 * Keeps phone storage from growing: finished checkpoints (done / failed / cancelled) are removed once they are older than
 * [keepDays] or beyond the newest [keepMax]. Running and paused missions are NEVER touched. The compact episode record
 * (700-char digest, newest 200) stays, so "pichli PDF mein kya tha?" still works after the checkpoint is gone.
 * Returns how many checkpoints were removed. Never throws.
 */
export async function pruneCheckpoints(store: KV, opts: { now?: number; keepDays?: number; keepMax?: number } = {}): Promise<number> {
  try {
    if (!store.keys) return 0;
    const now = opts.now ?? Date.now();
    const maxAge = (opts.keepDays ?? CHECKPOINT_KEEP_DAYS) * 86_400_000;
    const keepMax = opts.keepMax ?? CHECKPOINT_KEEP_MAX;
    const done: Array<{ key: string; ts: number }> = [];
    for (const key of (await store.keys()).filter(k => k.startsWith(CP_PREFIX))) {
      try {
        const cp = JSON.parse((await store.get(key)) || 'null');
        if (cp && (cp.status === 'done' || cp.status === 'failed' || cp.status === 'cancelled')) done.push({ key, ts: Number(cp.timestamp) || 0 });
      } catch { /* unreadable checkpoint: leave it alone */ }
    }
    done.sort((a, b) => b.ts - a.ts);
    let removed = 0;
    for (let i = 0; i < done.length; i++) {
      if (i >= keepMax || now - done[i].ts > maxAge) { await store.remove(done[i].key); removed++; }
    }
    return removed;
  } catch { return 0; }
}
