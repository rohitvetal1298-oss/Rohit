/**
 * Sovereign · Module 6 — the background "tick" that ties the Jarvis + Ultron layer together. No UI.
 *
 *   1. Telegram remote relay   (a command from the user: always polled while the intake flag is on)
 *   2. device gate             (LANE_BACKGROUND: battery < 20 %, low RAM, busy app in front -> everything below waits)
 *   3. predictive pre-fetch    (approved pages, <= 15 min before the usual time)
 *   4. due watchers            (earlier than usual while the phone is charging and idle)
 *
 * It runs from the app's own scheduler (one 15-minute "sovereign" job, see scheduleTask.ts) and, while the app process is
 * alive, from a light in-process loop so the 10-15 minute window and Telegram commands are caught within ~90 s.
 */
import type { Settings } from '../types';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { addSchedule, loadSchedules, parseWhen } from './schedules';
import { loadHabitUrls, loadHabits } from './learning';
import { HabitBook, PrefetchDeps, collectCandidates, loadLastRun, runPrefetch } from './prefetch';
import { RelayDeps, pollRelay } from './telegramRelay';
import { backgroundVerdict, boostDueFactor, deviceProfile, type Verdict } from './deviceGate';
import { isApprovedRefreshUrl, loadWatchers, runDueWatchers } from './webWatchers';
import {
  defaultFileGate, defaultProbe, executeMissionTool, formatMissionResult, loadIntake, missionRuntime, missionToolsEnabled, startMission,
} from './missionRuntime';
import { formatRecall, loadEpisodes, recall } from './episodes';
import { realNightlyDeps, runNightlyConsolidation } from './nightlyConsolidation';

const kv = { get: (k: string) => AsyncStorage.getItem(k), set: (k: string, v: string) => AsyncStorage.setItem(k, v) };
const log = (l: string) => { try { console.log(l); } catch { /* ignore */ } };

export function realRelayDeps(settings: Settings): RelayDeps {
  const { engine, queue } = missionRuntime(settings);
  const tg = () => require('./telegram');
  return {
    kv, now: () => Date.now(), log,
    async enabled() {
      if (!missionToolsEnabled(settings) || !settings.toolsTelegram || !settings.telegramAllowSend) return false;
      if (!(await loadIntake()).telegram) return false;
      return !!tg().telegramLooksConnected?.();
    },
    fetchNew: (afterId, limit) => tg().readSavedSince(afterId, limit),
    send: text => tg().sendText('me', text),
    startMission: r => startMission(settings, { url: r.url, goal: r.goal, source: 'telegram' }),
    loadCheckpoint: id => engine.load(id),
    async cancel(id) { return (await executeMissionTool('cancel_mission', { mission_id: id }, settings)).content; },
    resume: async id => { const m = id ? id : (await engine.interrupted())?.missionId; return m ? engine.resume(m) : null; },
    async recall(q) { return formatRecall(recall(await loadEpisodes(kv), q)); },
    async status() {
      const eps = (await loadEpisodes(kv)).slice(0, 3);
      return `${queue.size()} mission(s) in the queue${queue.current() ? `, running ${queue.current()}` : ''}.` +
        (eps.length ? `\nRecent: ${eps.map(e => `${e.outcome} · ${e.goal.slice(0, 60)}`).join(' | ')}` : '');
    },
    format: formatMissionResult,
  };
}

export function realPrefetchDeps(settings: Settings): PrefetchDeps {
  const gate = defaultFileGate();
  return {
    kv, now: () => Date.now(), log,
    probe: u => defaultProbe(u, 8000, gate),
    async checkWatcher(url) {
      if (!(await loadWatchers()).some(w => w.url === url)) return null;
      const r = await runDueWatchers(settings, { force: true, onlyUrls: [url] });
      return { changed: r.changed, summary: r.summary };
    },
  };
}

export interface TickSummary { relay: string; background: string; prefetched: number; watchers: string }

export interface TickDeps {
  relay(): Promise<{ ran: number; delivered: number; skipped?: string; baseline?: boolean }>;
  verdict(): Promise<Verdict>;
  prefetch(): Promise<{ ran: number }>;
  watchers(factor: number): Promise<string>;
  nightly?(): Promise<void>;
  log(l: string): void;
}

/** Pure order of work; every part is injected so it is unit-tested. Never throws. */
export async function runTick(d: TickDeps): Promise<TickSummary> {
  const out: TickSummary = { relay: 'off', background: 'normal', prefetched: 0, watchers: '' };
  try {
    const r = await d.relay();
    out.relay = r.skipped ? r.skipped : `${r.ran} command(s), ${r.delivered} result(s) sent`;
  } catch { out.relay = 'error'; }
  let v: Verdict;
  try { v = await d.verdict(); } catch { v = { run: true, boost: false, reason: 'unknown' }; }
  if (!v.run) {
    out.background = `paused: ${v.reason}`;
    d.log(`[JarvisSovereign] Tick | background paused (${v.reason})`);
    return out;
  }
  out.background = v.reason;
  try { out.prefetched = (await d.prefetch()).ran; } catch { /* optional */ }
  try { out.watchers = await d.watchers(boostDueFactor(v)); } catch { /* optional */ }
  if (v.boost && d.nightly) { try { await d.nightly(); } catch { /* optional */ } }
  d.log(`[JarvisSovereign] Tick | relay=${out.relay} background=${out.background} prefetched=${out.prefetched}`);
  return out;
}

export async function sovereignTick(settings: Settings): Promise<TickSummary> {
  return runTick({
    log,
    nightly: async () => { await runNightlyConsolidation(realNightlyDeps(kv, log)); },
    relay: () => pollRelay(realRelayDeps(settings)),
    verdict: async () => backgroundVerdict(await deviceProfile()),
    async prefetch() {
      const now = Date.now();
      const [h, u, lastRun, schedules, watchers] = await Promise.all([loadHabits(), loadHabitUrls(), loadLastRun(kv), loadSchedules(), loadWatchers()]);
      const book: HabitBook = { h, u, lastRun };
      const urls = new Set(watchers.map(w => w.url));
      const cands = collectCandidates({ book, schedules, now, approved: url => urls.has(url) || isApprovedRefreshUrl(settings, url) });
      return runPrefetch(cands, realPrefetchDeps(settings));
    },
    async watchers(factor) {
      if (factor >= 1) return '';          // the hourly "watchers" job already covers the normal case
      return (await runDueWatchers(settings, { dueFactor: factor })).summary;
    },
  });
}

/** One 15-minute scheduler job (Android alarm, works with the app closed). */
export async function ensureSovereignSchedule(): Promise<void> {
  const list = await loadSchedules();
  if (list.some(s => s.kind === 'sovereign')) return;
  const parsed = parseWhen('*/15 * * * *');
  if (!parsed.ok) return;
  await addSchedule({ title: 'Jarvis background tick', prompt: 'Telegram relay, predictive pre-fetch and device-aware watchers', when: 'every 15 minutes', parsed, kind: 'sovereign' });
}

let loop: ReturnType<typeof setInterval> | null = null;
let busy = false;

/** In-process loop while the app is alive (no extra service). Returns the stop function. Never throws. */
export function startSovereignLoop(loadSettings: () => Promise<Settings>, everyMs = 90_000): () => void {
  try {
    if (loop) return () => {};
    loop = setInterval(async () => {
      if (busy) return;
      busy = true;
      try {
        const s = await loadSettings();
        if (missionToolsEnabled(s)) await sovereignTick(s);
      } catch { /* never break the app */ } finally { busy = false; }
    }, everyMs);
    return () => { if (loop) clearInterval(loop); loop = null; };
  } catch { return () => {}; }
}

/**
 * App start (index.js): keep ONE 15-minute alarm only when something needs it (Telegram relay on, or a website watcher
 * exists), and start the in-process loop. Never throws, never blocks start-up.
 */
export async function bootSovereign(loadSettings: () => Promise<Settings>): Promise<void> {
  try {
    const s = await loadSettings();
    if (!missionToolsEnabled(s)) return;
    if ((await loadIntake()).telegram || (await loadWatchers()).length) await ensureSovereignSchedule();
    startSovereignLoop(loadSettings);
  } catch { /* optional */ }
}
