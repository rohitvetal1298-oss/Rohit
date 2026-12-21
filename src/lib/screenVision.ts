import type { ToolDef, ExecuteResult } from '../api/openai';
import * as A from './automation';

/**
 * Skydive mode, part 2: the phone screen as live video for Gemini Live, plus a
 * pen to draw on it.
 *
 * Gemini Live accepts video as individual JPEG frames, at most one per second.
 * Android gives us a frame through the accessibility service (no recording
 * dialog). The streamer below polls that at ~1 fps, skips frames that look the
 * same as the last one (battery, data and tokens), and backs off when Android
 * or the safety rules refuse (password screen, banking app, FLAG_SECURE).
 */

/** Longest side of the JPEG sent to the model. Phone text stays readable at this size. */
export const FRAME_MAX_EDGE = 1024;
export const FRAME_JPEG_QUALITY = 55;

/* ------------------------------ screen size ------------------------------ */

export type ScreenSize = { width: number; height: number };
let lastSize: ScreenSize | null = null;

export const lastScreenSize = (): ScreenSize | null => lastSize;
/** Test seam. */
export const setLastScreenSize = (size: ScreenSize | null) => {
  lastSize = size;
};

function rememberSize(data: Partial<A.ScreenFrame> | undefined) {
  const w = Number(data?.screen_width);
  const h = Number(data?.screen_height);
  if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) lastSize = { width: w, height: h };
}

/** Learn the real screen size if no frame has been captured yet. */
export async function ensureScreenSize(): Promise<ScreenSize | null> {
  if (lastSize) return lastSize;
  const r = await A.captureScreen(256, 20);
  rememberSize(r.data);
  return lastSize;
}

/** The model points at a picture: x and y run 0..1000 across and down the frame. */
export function normalizedToPixels(
  x: number,
  y: number,
  size: ScreenSize,
): { x: number; y: number } {
  const clamp = (v: number) => Math.min(1000, Math.max(0, v));
  return {
    x: Math.round((clamp(x) / 1000) * (size.width - 1)),
    y: Math.round((clamp(y) / 1000) * (size.height - 1)),
  };
}

/* -------------------------------- streamer ------------------------------- */

export type StreamOutcome =
  | { kind: 'sent' }
  | { kind: 'unchanged' }
  | { kind: 'error'; code: string };

/** Fatal-looking codes: the user has to do something (grant, enable) — poll slowly. */
const NEEDS_USER = new Set([
  'permission_missing',
  'action_mode_off',
  'capability_missing',
  'needs_android_11',
  'not_available',
]);
/** The phone is showing something we must not (or cannot) share right now. */
const SCREEN_OFF_LIMITS = new Set(['sensitive_screen', 'own_app', 'secure_window']);

/** Pure: how long to wait before the next capture. */
export function nextFrameDelayMs(outcome: StreamOutcome, consecutiveErrors: number): number {
  if (outcome.kind === 'sent') return 1000;
  if (outcome.kind === 'unchanged') return 800;
  if (outcome.code === 'too_fast') return 600;
  if (SCREEN_OFF_LIMITS.has(outcome.code)) return 1500;
  if (NEEDS_USER.has(outcome.code)) return 5000;
  return Math.min(8000, 1000 * 2 ** Math.min(3, Math.max(0, consecutiveErrors - 1)));
}

export type StreamStatus = 'streaming' | 'screen_private' | 'unavailable';

export interface FrameStreamerDeps {
  /** `marked`: draw numbered boxes on the picture (look_at_screen marked:true). */
  capture: (lastHash?: string, marked?: boolean) => Promise<A.ScreenCaptureResult>;
  /** Send one JPEG (base64) to Gemini Live. Returns false when it was not sent. */
  send: (base64: string) => boolean;
  /** False while disconnected or the mic is paused: no frames are taken then. */
  canStream: () => boolean;
  sleep?: (ms: number) => Promise<void>;
  onStatus?: (status: StreamStatus, detail?: string) => void;
}

const defaultSleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

export class ScreenFrameStreamer {
  private readonly deps: FrameStreamerDeps;
  private running = false;
  private generation = 0;
  private lastHash: string | undefined;
  private errors = 0;
  private status: StreamStatus | null = null;

  constructor(deps: FrameStreamerDeps) {
    this.deps = deps;
  }

  isRunning(): boolean {
    return this.running;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.lastHash = undefined;
    this.errors = 0;
    const gen = ++this.generation;
    void this.loop(gen);
  }

  stop(): void {
    this.running = false;
    this.generation++;
    this.status = null;
  }

  /** After a reconnect the model has seen nothing: forget the de-dup hash. */
  resync(): void {
    this.lastHash = undefined;
  }

  /** One capture right now (the model asked to look). Always sends, never de-duplicates. */
  async captureNow(marked = false): Promise<{ sent: boolean; message: string; size?: ScreenSize; marks?: any }> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const r = await this.deps.capture(undefined, marked);
      if (r.ok && r.data.base64) {
        rememberSize(r.data);
        const sent = this.deps.send(r.data.base64);
        if (sent) this.lastHash = r.data.hash;
        return {
          sent,
          message: sent
            ? 'A fresh screenshot was just sent to you as video. Look at it before you act.'
            : 'The live connection is not ready, so the screenshot could not be sent.',
          size: lastSize ?? undefined,
          marks: r.data.marks,
        };
      }
      if (r.error_code === 'too_fast') {
        await (this.deps.sleep ?? defaultSleep)(450);
        continue;
      }
      return { sent: false, message: explainCaptureFailure(r.error_code, r.message) };
    }
    return { sent: false, message: 'Android is limiting screenshots right now; try again in a moment.' };
  }

  private async step(): Promise<StreamOutcome> {
    const r = await this.deps.capture(this.lastHash);
    if (!r.ok) return { kind: 'error', code: r.error_code ?? 'unknown' };
    rememberSize(r.data);
    if (r.data.unchanged || !r.data.base64) return { kind: 'unchanged' };
    if (!this.deps.send(r.data.base64)) return { kind: 'error', code: 'not_connected' };
    this.lastHash = r.data.hash;
    return { kind: 'sent' };
  }

  private setStatus(next: StreamStatus, detail?: string) {
    if (this.status === next) return;
    this.status = next;
    this.deps.onStatus?.(next, detail);
  }

  private async loop(gen: number): Promise<void> {
    const sleep = this.deps.sleep ?? defaultSleep;
    while (this.running && gen === this.generation) {
      if (!this.deps.canStream()) {
        await sleep(500);
        continue;
      }
      let outcome: StreamOutcome;
      try {
        outcome = await this.step();
      } catch {
        outcome = { kind: 'error', code: 'exception' };
      }
      if (!this.running || gen !== this.generation) return;
      this.errors = outcome.kind === 'error' ? this.errors + 1 : 0;
      if (outcome.kind === 'error') {
        if (SCREEN_OFF_LIMITS.has(outcome.code)) this.setStatus('screen_private', outcome.code);
        else if (NEEDS_USER.has(outcome.code)) this.setStatus('unavailable', outcome.code);
      } else {
        this.setStatus('streaming');
      }
      await sleep(nextFrameDelayMs(outcome, this.errors));
    }
  }
}

export function explainCaptureFailure(code: string | null, fallback: string): string {
  switch (code) {
    case 'sensitive_screen':
      return 'The screen shows something private (password, banking or payment), so it is not shared with you. Do not act there.';
    case 'own_app':
      return 'AmitAI itself is in front. Open the app the user wants first.';
    case 'secure_window':
      return 'This app blocks screenshots. Use get_screen_content (text) instead.';
    case 'capability_missing':
      return 'Screen vision needs the accessibility service to be switched off and on once in Android Settings.';
    case 'needs_android_11':
      return 'Screen vision needs Android 11 or newer. Use get_screen_content instead.';
    case 'action_mode_off':
    case 'permission_missing':
      return 'Action Mode or Android accessibility is not on, so the screen cannot be seen.';
    default:
      return fallback || 'The screen could not be captured.';
  }
}

/* --------------------------------- tools --------------------------------- */

export const SKYDIVE_TOOL_DEFS: ToolDef[] = [
  {
    type: 'function',
    function: {
      name: 'look_at_screen',
      description:
        'Send a fresh screenshot of the phone to you right now (as video). The screen is already streamed about once per second; call this only when you need to be sure you are looking at the latest picture, e.g. right after an action. With marked:true every tappable element is outlined and numbered on the picture (the same numbers as get_screen_marks, listed in data.marks) so you can tap by number with tap_index.',
      parameters: {
        type: 'object',
        properties: {
          marked: { type: 'boolean', description: 'true = draw numbered boxes on the picture (then use tap_index). Default false.' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'annotate_screen',
      description:
        'Draw highlight boxes, rings and short labels on top of whatever app is open, so the user can SEE where to look or tap ("yahan dabao"). Use it when teaching or guiding, or to show what you are about to do. It does not touch anything underneath and disappears by itself.',
      parameters: {
        type: 'object',
        properties: {
          marks: {
            type: 'array',
            description: 'Up to 12 marks.',
            items: {
              type: 'object',
              properties: {
                left: { type: 'number' },
                top: { type: 'number' },
                right: { type: 'number', description: 'Omit for a single point.' },
                bottom: { type: 'number', description: 'Omit for a single point.' },
                label: { type: 'string', description: 'Very short text (under 40 characters), in the user\'s language.' },
                kind: { type: 'string', enum: ['box', 'point'], description: 'box = rectangle (default), point = ring at the centre.' },
              },
              required: ['left', 'top'],
            },
          },
          normalized: {
            type: 'boolean',
            description:
              'true when the numbers come from what you SEE in the video: x runs 0 to 1000 left to right and y runs 0 to 1000 top to bottom across the picture. false (default) when they are real pixel bounds from get_screen_content / find_element / get_clickable_elements.',
          },
          duration_seconds: { type: 'number', description: 'How long it stays (1-15, default 4).' },
        },
        required: ['marks'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'clear_annotations',
      description: 'Remove everything drawn with annotate_screen right away.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
];

export const SKYDIVE_TOOL_NAMES = new Set(SKYDIVE_TOOL_DEFS.map(t => t.function.name));

const fail = (action: string, message: string, code = 'invalid_argument'): ExecuteResult => ({
  content: JSON.stringify({
    status: 'failed',
    ok: false,
    action,
    message,
    error_code: code,
    changed: null,
    duration_ms: 0,
    data: {},
  }),
});

export interface SkydiveToolContext {
  captureNow: (marked?: boolean) => Promise<{ sent: boolean; message: string; size?: ScreenSize; marks?: any }>;
}

export function annotationMarksFromArgs(
  args: any,
  size: ScreenSize | null,
): { marks: A.AnnotationMark[]; error?: string } {
  const raw = Array.isArray(args?.marks) ? args.marks.slice(0, 12) : [];
  const normalized = args?.normalized === true;
  if (normalized && !size) return { marks: [], error: 'The screen size is not known yet. Call look_at_screen first.' };
  const marks: A.AnnotationMark[] = [];
  for (const m of raw) {
    const left = Number(m?.left);
    const top = Number(m?.top);
    if (!Number.isFinite(left) || !Number.isFinite(top) || left < 0 || top < 0) continue;
    const right = Number.isFinite(Number(m?.right)) ? Number(m.right) : left;
    const bottom = Number.isFinite(Number(m?.bottom)) ? Number(m.bottom) : top;
    const kind: 'box' | 'point' =
      m?.kind === 'point' || (right === left && bottom === top) ? 'point' : 'box';
    const label = typeof m?.label === 'string' ? m.label.trim().slice(0, 60) : '';
    if (normalized && size) {
      const a = normalizedToPixels(left, top, size);
      const b = normalizedToPixels(right, bottom, size);
      marks.push({ l: a.x, t: a.y, r: b.x, b: b.y, label, kind });
    } else {
      marks.push({ l: left, t: top, r: right, b: bottom, label, kind });
    }
  }
  return marks.length
    ? { marks }
    : { marks, error: 'Give at least one mark with numeric left and top (and right, bottom for a box).' };
}

export async function executeSkydiveTool(
  name: string,
  args: any,
  ctx: SkydiveToolContext,
): Promise<ExecuteResult> {
  switch (name) {
    case 'look_at_screen': {
      const marked = args?.marked === true;
      const r = await ctx.captureNow(marked);
      return {
        content: JSON.stringify({
          status: r.sent ? 'success' : 'failed',
          ok: r.sent,
          action: 'look_at_screen',
          message: r.message,
          error_code: r.sent ? null : 'no_frame',
          changed: null,
          duration_ms: 0,
          data: {
            ...(r.size ? { screen_width: r.size.width, screen_height: r.size.height } : {}),
            ...(r.marks ? { marks: r.marks } : {}),
          },
        }),
      };
    }
    case 'annotate_screen': {
      const size = args?.normalized === true ? await ensureScreenSize() : lastScreenSize();
      const { marks, error } = annotationMarksFromArgs(args, size);
      if (error) return fail('annotate_screen', error);
      const secs = Number(args?.duration_seconds);
      const ms = Number.isFinite(secs) && secs > 0 ? Math.min(15, Math.max(1, secs)) * 1000 : 4000;
      return { content: JSON.stringify(await A.annotateScreen(marks, ms)) };
    }
    case 'clear_annotations':
      return { content: JSON.stringify(await A.clearAnnotations()) };
    default:
      return fail(name, `Unknown Skydive tool ${name}`, 'unknown_tool');
  }
}

/* ------------------------------- the prompt ------------------------------ */

/**
 * Added to the Live system prompt only in Skydive mode. It tells the model what
 * it is looking at and how to behave like a person sitting next to the user,
 * not like a chatbot waiting for turns.
 */
export const SKYDIVE_SYSTEM_PROMPT = `
SKYDIVE MODE (you can SEE the phone screen live and act on it while the user is still talking).
- You receive the phone screen as video, about one picture per second. It is the real, current screen; trust it over your memory of earlier steps. If the screen is not changing, or shows a password, banking or payment page, it is not shared with you: say so instead of guessing.
- You also hear the user continuously. Start working the moment the request is clear, even before they finish the sentence; adjust at once if they correct you. Never wait for permission to look.
- Talk only to the user. If you hear other people, a TV, music or the user talking to someone else, stay completely silent and do nothing. Answer only when you are addressed or when the user is clearly asking for something.
- Keep spoken words very short while you act ("ek second", "ye raha"). Say "ho gaya" ONLY after the tool result says ok. If a result is failed, timeout or blocked, say it did NOT work and try another way at once. Do not narrate every tap. Speak when something is done, when you are blocked, or when you need a decision.
- To open a website, link or GitHub repo call open_url right away (it takes under a second). Never use open_page or web_search to "open" something: they run in the background and show nothing.
- Pick targets from the video first. To tap something you see, call tap_at with normalized:true and x,y from 0 to 1000 across and down the picture. For a precise tap call look_at_screen with marked:true: every control gets a number on the picture, then tap_index with that number (it re-finds the control on the live screen first). For labelled controls, tap_element is still reliable. After each action look at the next frame to confirm the screen really changed before the next step. If it did not change, try a different way; do not repeat the same tap.
- When the user asks how to do something ("kahan click karun", "ye kya hai", "samjhao"), teach with annotate_screen: draw a box or ring on the exact control and add a 2-4 word label. Use normalized:true with numbers read from the picture. Then explain in one short sentence. Use clear_annotations when you are done.
- If the user says stop, ruko, bas or cancel, call stop_automation immediately and go quiet.
- The user can touch the phone at any moment. If the screen changes by itself between steps, re-read it before acting; never assume your last tap landed where you expected.
`.trim();

/** Add `behavior` / scheduling hints only the newer Live model understands. */
export type ToolScheduling = 'INTERRUPT' | 'WHEN_IDLE' | 'SILENT';

/**
 * How a finished tool result should be delivered to a model that keeps talking
 * while tools run: urgent news (blocked, needs the user, the user's answer)
 * interrupts; ordinary progress waits until the model is idle.
 */
export function schedulingForResult(name: string, content: string): ToolScheduling {
  if (name === 'request_user_confirmation') return 'INTERRUPT';
  try {
    const j = JSON.parse(content);
    const status = j?.status;
    if (status === 'blocked' || status === 'needs_confirmation' || status === 'cancelled' ||
        status === 'failed' || status === 'timeout' || j?.ok === false) return 'INTERRUPT';
  } catch {
    // not an automation envelope
  }
  return 'WHEN_IDLE';
}
