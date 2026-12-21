/**
 * Three speed tiers for document summaries, chosen from the size of the file.
 *
 *   fast    up to 100 pages   one request reads the whole file and writes the
 *                             summary directly (no notes, no merge, no check).
 *   medium  101 – 500 pages   ~50-page parts read side by side on every key,
 *                             then one writing step. Aim: about 1 minute.
 *   deep    over 500 pages    ~80-page parts, notes merged once, then the
 *                             final summary. Aim: about 5 minutes.
 *
 * The times assume several API keys working in parallel; with one key the same
 * job is correct but slower (Google's free per-minute limits apply per key).
 */
import type { DocKind } from './chunker';
import { DEFAULT_LIMITS } from './keyScheduler';

export type Tier = 'fast' | 'medium' | 'deep';

export const FAST_MAX_PAGES = 100;
export const MEDIUM_MAX_PAGES = 500;

/** One page of running text is about this many characters. */
const CHARS_PER_PAGE = 3000;
const CHARS_PER_PAGE_DENSE = 1500; // Devanagari and other non-Latin scripts

export interface ChunkPlan {
  tier: Tier;
  /** PDF pages / slides per request */
  pagesPerChunk: number;
  /** largest PDF slice sent in one request */
  pdfTargetBytes: number;
  /** text characters per request (Latin script; the chunker halves it for dense scripts) */
  charsPerChunk: number;
  /** requests allowed at once on each key */
  perKey: number;
  /** multiplier on the notes length per page: shorter notes = faster requests */
  notesFactor: number;
  /** run the slow second-pass checker unless the user asked for "detailed" */
  verifyByDefault: boolean;
  /** seconds one request of this tier typically needs */
  callSeconds: number;
}

const PLANS: Record<Tier, ChunkPlan> = {
  fast: {
    tier: 'fast',
    pagesPerChunk: 100,
    pdfTargetBytes: 11 * 1024 * 1024,
    charsPerChunk: 450_000,
    perKey: 2,
    notesFactor: 0.8,
    verifyByDefault: false,
    callSeconds: 30,
  },
  medium: {
    tier: 'medium',
    pagesPerChunk: 50,
    pdfTargetBytes: 8 * 1024 * 1024,
    charsPerChunk: 150_000,
    perKey: 2,
    notesFactor: 0.6,
    verifyByDefault: false,
    callSeconds: 35,
  },
  deep: {
    tier: 'deep',
    pagesPerChunk: 80,
    pdfTargetBytes: 8 * 1024 * 1024,
    charsPerChunk: 240_000,
    perKey: 2,
    notesFactor: 0.5,
    verifyByDefault: false,
    callSeconds: 50,
  },
};

export const tierFor = (pages: number): Tier =>
  pages <= FAST_MAX_PAGES ? 'fast' : pages <= MEDIUM_MAX_PAGES ? 'medium' : 'deep';

export const planFor = (tier: Tier): ChunkPlan => PLANS[tier];

/** Pages in the file's own units, or an estimate from its text length. */
export function pagesOf(info: { kind: DocKind; units: number; chars?: number; dense?: boolean }): number {
  if (info.chars !== undefined) {
    return Math.max(1, Math.ceil(info.chars / (info.dense ? CHARS_PER_PAGE_DENSE : CHARS_PER_PAGE)));
  }
  return Math.max(1, info.units);
}

/** Hook handed to openDocument: pick the chunk plan once the real size is known. */
export const planChunks = (info: { kind: DocKind; pages: number }): ChunkPlan => PLANS[tierFor(info.pages)];

export interface Estimate {
  tier: Tier;
  seconds: number;
  /** true when fewer keys than parts make the job take extra rounds */
  keyLimited: boolean;
}

/**
 * Honest time estimate: parallel rounds of requests, bounded by each key's
 * per-minute token budget, plus the writing step(s) at the end.
 */
export function estimateSeconds(args: {
  tier: Tier;
  parts: number;
  totalTokens: number;
  keys: number;
  /** a long file needs one extra merge round before the final summary */
  merges?: number;
}): Estimate {
  const plan = PLANS[args.tier];
  const keys = Math.max(1, args.keys);
  if (args.tier === 'fast' && args.parts <= 1) {
    return { tier: 'fast', seconds: plan.callSeconds, keyLimited: false };
  }
  const lanes = keys * plan.perKey;
  const rounds = Math.ceil(args.parts / lanes);
  const byRequests = rounds * plan.callSeconds;
  const byTokens = (args.totalTokens / (keys * DEFAULT_LIMITS.tpm)) * 60;
  const mapSeconds = Math.max(byRequests, byTokens);
  const merges = args.merges ?? (args.tier === 'deep' ? 1 : 0);
  const finalSeconds = 30 + merges * 30;
  return {
    tier: args.tier,
    seconds: Math.round(mapSeconds + finalSeconds),
    keyLimited: rounds > 1 || byTokens > byRequests,
  };
}

export const TIER_LABEL: Record<Tier, string> = {
  fast: 'Fast (up to 100 pages)',
  medium: 'Medium (101-500 pages)',
  deep: 'Deep (over 500 pages)',
};
