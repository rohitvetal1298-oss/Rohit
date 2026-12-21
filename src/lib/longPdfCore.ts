/**
 * Long documents (v108): a 3000-word PDF cannot be written in ONE model reply
 * (maxTokens is 2048 by default and a cut-off tool call is lost). So the app
 * does the writing itself: an outline first, then every section as its own
 * small request, spread equally over ALL API keys by KeyScheduler, then one PDF.
 *
 * Pure TypeScript: the model call is injected, so this is unit-tested without a phone.
 */
import { AbortedError, KeyScheduler } from './docsum/keyScheduler';

export interface ReportArgs {
  topic: string;
  title?: string;
  words?: number;
  language?: string;
  instructions?: string;
}

export interface Outline {
  title: string;
  sections: { heading: string; points: string[] }[];
}

export interface CompleteReq {
  system: string;
  prompt: string;
  maxOut: number;
  /** ask for JSON only (outline) */
  json?: boolean;
}
export type Complete = (key: string, req: CompleteReq) => Promise<{ text: string; tokens: number }>;

export const MIN_WORDS = 400;
export const MAX_WORDS = 8000;
const WORDS_PER_SECTION = 450;

export const clampWords = (w: unknown): number => {
  const n = Math.round(Number(w));
  if (!Number.isFinite(n) || n <= 0) return 3000;
  return Math.min(MAX_WORDS, Math.max(MIN_WORDS, n));
};

export const sectionCount = (words: number): number =>
  Math.min(14, Math.max(3, Math.round(words / WORDS_PER_SECTION)));

export const countWords = (text: string): number =>
  (text.replace(/[#*_`>|\-]/g, ' ').match(/\S+/g) ?? []).length;

const LANG = (l?: string) => (l && l.trim() ? l.trim() : 'the same language as the topic request (Hindi if the request is in Hindi or Hinglish)');

const SYSTEM =
  'You write clear, accurate, well-organised study and report material. Never invent statistics, quotes or sources; ' +
  'if unsure, stay general. Output plain markdown only: no preamble, no closing remarks, no code fences around the answer.';

export function outlinePrompt(a: ReportArgs, words: number, n: number): string {
  return (
    `Plan a document of about ${words} words on this topic:\n"${a.topic}"\n` +
    (a.instructions ? `Extra instructions from the user: ${a.instructions}\n` : '') +
    `Language: ${LANG(a.language)}.\n` +
    `Split it into exactly ${n} sections that follow one logical order and do not overlap ` +
    `(the first may introduce the topic, the last may conclude).\n` +
    `Reply with JSON only, in this shape:\n` +
    `{"title":"document title","sections":[{"heading":"section heading","points":["key point","key point","key point"]}]}`
  );
}

export function sectionPrompt(
  a: ReportArgs,
  outline: Outline,
  index: number,
  perSection: number,
): string {
  const sec = outline.sections[index];
  const all = outline.sections.map((s, i) => `${i + 1}. ${s.heading}`).join('\n');
  const first = index === 0;
  const last = index === outline.sections.length - 1;
  return (
    `Document: "${outline.title}" — topic: ${a.topic}\n` +
    (a.instructions ? `User's instructions: ${a.instructions}\n` : '') +
    `Language: ${LANG(a.language)}.\n\nFull outline (for context only):\n${all}\n\n` +
    `Write ONLY section ${index + 1}: "${sec.heading}".\n` +
    `Cover these points: ${sec.points.join('; ') || 'the heading in depth'}.\n` +
    `Length: about ${perSection} words. Start with the line "## ${sec.heading}". ` +
    `Use short paragraphs, and bullets or a small table where they help. ` +
    `Do not repeat what the other sections cover. ` +
    (first ? 'This is the opening section, so it may introduce the topic. ' : 'Do not write an introduction to the whole document. ') +
    (last ? 'This is the final section, so end with a brief conclusion. ' : 'Do not write a conclusion for the whole document. ')
  );
}

/** Pulls the JSON object out of a reply that may carry fences or chatter. */
export function parseOutline(text: string): Outline | null {
  const t = String(text ?? '').replace(/```(?:json)?/gi, '');
  const a = t.indexOf('{');
  const b = t.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try {
    const j = JSON.parse(t.slice(a, b + 1));
    const raw = Array.isArray(j?.sections) ? j.sections : [];
    const sections = raw
      .map((s: any) => ({
        heading: String(s?.heading ?? s?.title ?? '').replace(/^#+\s*/, '').trim(),
        points: Array.isArray(s?.points) ? s.points.map((p: any) => String(p).trim()).filter(Boolean).slice(0, 8) : [],
      }))
      .filter((s: any) => s.heading);
    if (sections.length < 2) return null;
    return { title: String(j?.title ?? '').trim(), sections };
  } catch {
    return null;
  }
}

export interface ReportResult {
  markdown: string;
  title: string;
  words: number;
  sections: number;
  /** how many different keys really served a request */
  keysUsed: number;
}

export interface WriteOptions {
  onProgress?: (done: number, total: number) => void;
  signal?: { aborted: boolean };
  /** sections written at once; default = number of keys, at most 6 */
  concurrency?: number;
  sleep?: (ms: number) => Promise<void>;
}

class Fail extends Error {}

/** One model call with the scheduler: acquire a key, run, learn from errors, retry elsewhere. */
async function call(
  sched: KeyScheduler,
  complete: Complete,
  req: CompleteReq,
  used: Set<string>,
  o: WriteOptions,
): Promise<string> {
  const sleep = o.sleep ?? (ms => new Promise<void>(r => setTimeout(r, ms)));
  let transient = 0;
  let rotations = 0;
  for (;;) {
    if (o.signal?.aborted) throw new AbortedError();
    const lease = await sched.acquire(Math.round(req.prompt.length / 3) + req.maxOut);
    try {
      const out = await complete(lease.key, req);
      await sched.release(lease, { tokens: out.tokens });
      used.add(lease.key);
      if (!out.text.trim()) {
        if (++transient >= 3) throw new Fail('the model returned an empty answer');
        continue;
      }
      return out.text;
    } catch (e: any) {
      if (e instanceof Fail || e instanceof AbortedError) throw e;
      const status = typeof e?.status === 'number' ? e.status : 0;
      const raw: string = e?.raw ?? e?.message ?? String(e);
      const kind = await sched.release(lease, { error: { status, raw } });
      if (kind === 'abort') throw new AbortedError();
      if (kind === 'rate' || kind === 'daily' || kind === 'bad') {
        if (++rotations > 60) throw new Fail('too many rate-limit retries');
        continue; // the scheduler benched that key; another one takes it
      }
      if (kind === 'retry') {
        if (++transient >= 4) throw new Fail(raw.slice(0, 200));
        await sleep(Math.min(20_000, 1500 * 2 ** transient));
        continue;
      }
      throw new Fail(raw.slice(0, 300));
    }
  }
}

export async function writeReport(
  a: ReportArgs,
  sched: KeyScheduler,
  complete: Complete,
  o: WriteOptions = {},
): Promise<ReportResult> {
  const words = clampWords(a.words);
  const n = sectionCount(words);
  const perSection = Math.round(words / n);
  const used = new Set<string>();

  // 1. outline (one retry with a fresh key if the JSON is unreadable)
  let outline: Outline | null = null;
  for (let i = 0; i < 2 && !outline; i++) {
    const text = await call(
      sched,
      complete,
      { system: SYSTEM, prompt: outlinePrompt(a, words, n), maxOut: 2500, json: true },
      used,
      o,
    );
    outline = parseOutline(text);
  }
  if (!outline) throw new Fail('could not plan the document (outline was unreadable)');
  if (a.title?.trim()) outline.title = a.title.trim();
  if (!outline.title) outline.title = a.topic.slice(0, 80);

  // 2. sections, several at once, each on the least-loaded key
  const total = outline.sections.length;
  const parts: string[] = new Array(total).fill('');
  let next = 0;
  let done = 0;
  const workers = Math.max(1, Math.min(o.concurrency ?? sched.concurrency, 6, total));
  let failure: unknown = null;
  await Promise.all(
    Array.from({ length: workers }, async () => {
      while (!failure) {
        const i = next++;
        if (i >= total) return;
        try {
          const text = await call(
            sched,
            complete,
            { system: SYSTEM, prompt: sectionPrompt(a, outline!, i, perSection), maxOut: 6000 },
            used,
            o,
          );
          parts[i] = text.trim().replace(/^```(?:markdown|md)?\s*|\s*```$/g, '');
          o.onProgress?.(++done, total);
        } catch (e) {
          failure = e;
        }
      }
    }),
  );
  if (failure) throw failure;

  const markdown = parts.join('\n\n');
  return {
    markdown,
    title: outline.title,
    words: countWords(markdown),
    sections: total,
    keysUsed: used.size,
  };
}
