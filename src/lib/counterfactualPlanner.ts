/**
 * Sovereign · Module 7.1 — counterfactual mission planner.
 * Pure scoring + a compact local audit trail. It compares virtual paths only;
 * it never performs network, browser, Shizuku, or file operations itself.
 */
import { readKey, writeKey } from '../storage/store';
import { AvoidEntry, domainScope, hostOf, loadAvoid } from './avoidList';

export const WHAT_IF_KEY = 'amitai:whatif:history:v1';
const MAX_HISTORY = 40;

export type MissionPath = 'direct_file' | 'webview' | 'native_handoff';
export interface PathEstimate {
  path: MissionPath;
  estimatedLatencyMs: number;
  quotaCost: number;
  failureRisk: number; // 0..1
  reasons: string[];
  score: number;
}
export interface WhatIfInput {
  url: string;
  goal: string;
  isFile?: boolean;
  contentLength?: number;
  suspect?: string;
  avoidEntries?: AvoidEntry[];
  /** optional measurements supplied by existing telemetry; no new dependency */
  latencyMs?: Partial<Record<MissionPath, number>>;
}
export interface WhatIfPlan {
  selected: MissionPath;
  candidates: PathEstimate[];
  createdAt: number;
  rationale: string;
}
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));

function hostRisk(url: string, entries: AvoidEntry[], now: number): number {
  const host = hostOf(url);
  const scope = domainScope(url);
  const hits = entries.filter(e =>
    e.scope === scope && e.kind === 'url' && e.hits >= 1 &&
    now - e.lastAt <= 90 * 86_400_000 &&
    (e.value === host || e.value.startsWith(`${host}/`) || e.value.includes('.'))
  ).reduce((n, e) => n + e.hits, 0);
  return clamp(hits * 0.12, 0, 0.72);
}

/** Lower score is better. Quota cost is weighted heavily to preserve keys for live voice. */
export function simulateMissionPaths(input: WhatIfInput, now = Date.now()): WhatIfPlan {
  const entries = input.avoidEntries ?? [];
  const risk = hostRisk(input.url, entries, now);
  const isLarge = (input.contentLength ?? 0) > 25 * 1024 * 1024;
  const suspicious = !!input.suspect;
  const candidates: PathEstimate[] = [
    {
      path: 'direct_file',
      estimatedLatencyMs: input.latencyMs?.direct_file ?? (input.isFile ? 1100 : 4200) + (isLarge ? 1800 : 0),
      quotaCost: 0,
      failureRisk: clamp((input.isFile ? 0.06 : 0.48) + risk + (suspicious ? 0.12 : 0), 0, 0.95),
      reasons: [input.isFile ? 'pre-flight detected a direct file' : 'URL is not confirmed as a direct file', ...(isLarge ? ['large payload'] : [])],
      score: 0,
    },
    {
      path: 'webview',
      estimatedLatencyMs: input.latencyMs?.webview ?? 5200 + (isLarge ? 2500 : 0),
      quotaCost: 0.15,
      failureRisk: clamp(0.18 + risk * 0.7 + (suspicious ? 0.18 : 0), 0, 0.95),
      reasons: ['browser session handles redirects, cookies and script-rendered pages'],
      score: 0,
    },
    {
      path: 'native_handoff',
      estimatedLatencyMs: input.latencyMs?.native_handoff ?? 8500,
      quotaCost: 0,
      failureRisk: clamp(0.28 + risk * 0.45, 0, 0.95),
      reasons: ['real browser/app handoff; reserve for sites that block offscreen browsing'],
      score: 0,
    },
  ];
  for (const c of candidates) {
    // Latency dominates, with small penalties for risk and any model/API usage.
    c.score = c.estimatedLatencyMs / 1000 + c.failureRisk * 12 + c.quotaCost * 8;
  }
  // Native handoff is a recovery path, not an unsolicited first action.
  const eligible = candidates.filter(c => c.path !== 'native_handoff');
  const chosen = eligible.reduce((a, b) => a.score <= b.score ? a : b);
  return {
    selected: chosen.path,
    candidates,
    createdAt: now,
    rationale: `${chosen.path} has the lowest estimated latency/risk/quota score (${chosen.score.toFixed(2)}); native handoff remains the blocked-site fallback.`,
  };
}

export async function planMission(input: Omit<WhatIfInput, 'avoidEntries'>, now = Date.now()): Promise<WhatIfPlan> {
  let avoidEntries: AvoidEntry[] = [];
  try { avoidEntries = await loadAvoid({ get: readKey, set: writeKey }); } catch { /* optional negative memory */ }
  const plan = simulateMissionPaths({ ...input, avoidEntries }, now);
  try {
    const raw = await readKey(WHAT_IF_KEY);
    const history = raw ? JSON.parse(raw) : [];
    const next = [...(Array.isArray(history) ? history : []), {
      at: plan.createdAt, host: hostOf(input.url), selected: plan.selected,
      scores: plan.candidates.map(c => ({ path: c.path, score: Number(c.score.toFixed(3)), latencyMs: c.estimatedLatencyMs, risk: Number(c.failureRisk.toFixed(3)), quotaCost: c.quotaCost })),
    }].slice(-MAX_HISTORY);
    await writeKey(WHAT_IF_KEY, JSON.stringify(next));
  } catch { /* planning must never block a mission */ }
  try { console.log(`[JarvisSovereign] WhatIf | selected=${plan.selected} ${plan.rationale}`); } catch { /* ignore */ }
  return plan;
}

export async function loadWhatIfHistory(): Promise<any[]> {
  try {
    const raw = await readKey(WHAT_IF_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.slice(-MAX_HISTORY) : [];
  } catch { return []; }
}
