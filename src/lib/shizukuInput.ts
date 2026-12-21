import * as A from './automation';
import {
  executeShizukuCommand,
  getShizukuStatus,
  shizukuKeyEvent,
  shizukuSwipe,
  shizukuTap,
  ShizukuCommandResult,
} from './shizuku';
import { ensureScreenSize } from './screenVision';
import { centerOf, KEY, swipeFor, validBounds } from './shizukuCore';

/**
 * Shizuku-first "hands" for Action Mode.
 *
 * Accessibility stays the EYES (it reads text, elements and bounds). When
 * Shizuku is running and allowed, every tap / swipe / key press is sent through
 * Shizuku's `input` instead of an accessibility gesture.
 *
 * Every function here returns an envelope on success OR on a failure the model
 * should see, and `null` when the caller must fall back to the old accessibility
 * path (Shizuku not ready, command refused, no usable bounds). So turning
 * Shizuku off never breaks Action Mode.
 *
 * Safety is kept: before touching anything the screen is read once, and a
 * sensitive screen (password, payment...) is still refused by the native
 * reader, exactly as it was for accessibility taps.
 */

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

let readyCache: { at: number; ready: boolean } | null = null;
const READY_TTL_MS = 4_000;

/** True when Shizuku is running and AmitAI has permission. Cached for a few seconds. */
export async function shizukuReady(force = false): Promise<boolean> {
  if (!force && readyCache && Date.now() - readyCache.at < READY_TTL_MS) return readyCache.ready;
  let ready = false;
  try {
    ready = !!(await getShizukuStatus()).ready;
  } catch {
    ready = false;
  }
  readyCache = { at: Date.now(), ready };
  return ready;
}

/** Test seam / after the user changes Shizuku state. */
export function resetShizukuReadyCache(): void {
  readyCache = null;
  lastMarks = null;
}

const digestOf = (env: A.AutomationEnvelope | null | undefined): string => {
  const d = env?.data?.digest;
  return typeof d === 'string' ? d : '';
};

function envelope(
  action: string,
  status: A.AutomationStatusName,
  message: string,
  data: any,
  errorCode: string | null,
  changed: boolean | null,
  startedAt: number,
): A.AutomationEnvelope {
  return {
    status,
    ok: status === 'success',
    action,
    message,
    error_code: errorCode,
    changed,
    duration_ms: Date.now() - startedAt,
    at: Date.now(),
    data,
  };
}

type RunOptions = {
  action: string;
  /** Wait for the screen to change and call it a failure when it did not. */
  verifyChange: boolean;
  successText: string;
  extra?: Record<string, unknown>;
  /** What to read afterwards (default: the normal screen read). */
  readAfter?: () => Promise<A.AutomationEnvelope>;
  /** Digest to compare against instead of reading the screen first. */
  knownBeforeDigest?: string;
};

/** Read -> (sensitive? stop) -> Shizuku command -> settle -> read -> report. */
async function runAndVerify(
  run: () => Promise<ShizukuCommandResult>,
  opts: RunOptions,
): Promise<A.AutomationEnvelope | null> {
  const started = Date.now();
  const before = await A.screenContent(20);
  // The native reader refuses password / payment screens. Respect that for taps too.
  if (before.status === 'blocked') return before;
  const beforeDigest = opts.knownBeforeDigest || digestOf(before);

  let res: ShizukuCommandResult;
  try {
    res = await run();
  } catch {
    readyCache = null;
    return null;
  }
  if (!res?.success) {
    readyCache = null;
    return null;
  }

  await sleep(450);
  const after = await (opts.readAfter ? opts.readAfter() : A.screenContent(40));
  const afterDigest = digestOf(after);
  const changed = beforeDigest && afterDigest ? beforeDigest !== afterDigest : null;
  const data = {
    ...(opts.extra ?? {}),
    via: 'shizuku',
    digest_before: beforeDigest,
    digest_after: afterDigest,
    screen: after.ok || after.status === 'success' ? after.data : undefined,
  };
  if (opts.verifyChange && changed === false) {
    return envelope(
      opts.action,
      'failed',
      `${opts.successText}, but the screen did not change. Read the screen and pick a different target.`,
      data,
      'no_visible_change',
      false,
      started,
    );
  }
  return envelope(
    opts.action,
    'success',
    `${opts.successText}${changed === true ? '; the screen changed. Read it before the next step.' : '.'}`,
    data,
    null,
    changed,
    started,
  );
}

/* --------------------------------- taps ---------------------------------- */

export async function tapAtViaShizuku(x: number, y: number, longPress: boolean): Promise<A.AutomationEnvelope | null> {
  if (!(await shizukuReady())) return null;
  const px = Math.round(x);
  const py = Math.round(y);
  const size = await ensureScreenSize().catch(() => null);
  if (size && (px >= size.width || py >= size.height)) {
    return envelope(
      'tap_at',
      'failed',
      `(${px}, ${py}) is outside the screen (${size.width}x${size.height}).`,
      { width: size.width, height: size.height },
      'invalid_argument',
      null,
      Date.now(),
    );
  }
  // Module 6 negative memory: a spot that already did nothing twice on this very screen is not tapped blindly again.
  const dead = longPress ? null : await deadEndSpot(px, py);
  if (dead?.hit) {
    return envelope('tap_at', 'failed', `(${px}, ${py}) did nothing on this screen before (twice), so it was NOT tapped. Use get_screen_marks / tap_element to pick the real control.`, { skipped: 'known_dead_end' }, 'known_dead_end', false, Date.now());
  }
  const res = await runAndVerify(() => (longPress ? shizukuSwipe(px, py, px, py, 700) : shizukuTap(px, py)), {
    action: 'tap_at',
    verifyChange: !longPress,
    successText: longPress ? `Long-pressed (${px}, ${py}) with Shizuku` : `Tapped (${px}, ${py}) with Shizuku`,
    extra: { x: px, y: py, long_press: longPress },
  });
  if (!longPress && res && res.changed === false) void noteDeadEndSpot(px, py, dead?.ctx);   // tapped, screen did not move
  return res;
}

/* Module 6: coordinate dead ends. Reads the screen only when at least one coordinate dead end exists (no extra cost otherwise). */
type SpotCtx = { scope: string; sig: string };
async function spotContext(): Promise<SpotCtx | null> {
  try {
    const env: any = await A.screenContent(12);
    const els: any[] = Array.isArray(env?.data?.elements) ? env.data.elements : [];
    const pkg = String(env?.data?.package ?? '');
    if (!pkg) return null;
    const sig = els.slice(0, 8).map(e => String(e?.text || e?.description || '').slice(0, 20)).join('|');
    const { appScope } = require('./avoidList');
    return { scope: appScope(pkg), sig: String(sig.length) + ':' + sig.slice(0, 80) };
  } catch { return null; }
}
const avoidStore = () => { const S = require('@react-native-async-storage/async-storage').default; return { get: (k: string) => S.getItem(k), set: (k: string, v: string) => S.setItem(k, v) }; };

async function deadEndSpot(x: number, y: number): Promise<{ hit: boolean; ctx?: SpotCtx } | null> {
  try {
    const AV = require('./avoidList');
    const list = await AV.loadAvoid(avoidStore());
    if (!list.some((e: any) => e.kind === 'coord')) return { hit: false };
    const ctx = await spotContext();
    if (!ctx) return { hit: false };
    return { hit: !!AV.isAvoided(list, ctx.scope, 'coord', AV.coordValue(x, y, ctx.sig), Date.now()), ctx };
  } catch { return { hit: false }; }
}

async function noteDeadEndSpot(x: number, y: number, known?: SpotCtx): Promise<void> {
  try {
    const AV = require('./avoidList');
    const ctx = known ?? (await spotContext());
    if (!ctx) return;
    await AV.recordDeadEnd(avoidStore(), ctx.scope, 'coord', AV.coordValue(x, y, ctx.sig), 'tap did not change the screen', Date.now(), (l: string) => { try { console.log(l); } catch { /* ignore */ } });
  } catch { /* optional */ }
}

export async function tapElementViaShizuku(text?: string, description?: string): Promise<A.AutomationEnvelope | null> {
  if (!(await shizukuReady())) return null;
  const found = await A.findElement(text, description);
  if (found.status === 'blocked') return found;
  if (!found.ok) {
    // "Not on screen" is a real answer the model needs (it lists nearby labels). Anything else: old path.
    return found.error_code === 'element_not_found' ? found : null;
  }
  const matches: any[] = Array.isArray(found.data?.matches) ? found.data.matches : [];
  const usable = (n: any) => n?.enabled !== false && validBounds(n?.bounds);
  const target = matches.find(n => n?.clickable && usable(n)) ?? matches.find(usable);
  if (!target) return null;
  const { x, y } = centerOf(target.bounds);
  return runAndVerify(() => shizukuTap(x, y), {
    action: 'tap_element',
    verifyChange: true,
    successText: `Tapped “${String(target.text || target.description || text || description || 'element').slice(0, 40)}” with Shizuku`,
    extra: { x, y, matched: target.text || target.description || '' },
    knownBeforeDigest: digestOf(found),
  });
}

/* ------------------------- numbered marks (tap_index) --------------------- */

type Mark = {
  index: number;
  label: string;
  class: string;
  bounds: { l: number; t: number; r: number; b: number };
};
let lastMarks: { at: number; digest: string; screenHeight: number; marks: Mark[] } | null = null;
const MARKS_MAX_AGE_MS = 60_000;

/** Call with every get_screen_marks / tap_index result so a later tap_index can use Shizuku. */
export function rememberMarks(env: A.AutomationEnvelope | null | undefined): void {
  const els = env?.data?.elements ?? env?.data?.screen?.elements;
  const root = env?.data?.elements ? env.data : env?.data?.screen;
  if (!root || !Array.isArray(els)) return;
  const marks: Mark[] = els
    .filter((e: any) => Number.isInteger(e?.index) && validBounds(e?.bounds))
    .map((e: any) => ({
      index: e.index,
      label: String(e.label ?? ''),
      class: String(e.class ?? ''),
      bounds: e.bounds,
    }));
  if (!marks.length) return;
  lastMarks = {
    at: Date.now(),
    digest: typeof root.digest === 'string' ? root.digest : '',
    screenHeight: Number(root.screen_height) || 0,
    marks,
  };
}

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');

export async function tapIndexViaShizuku(index: number, longPress: boolean): Promise<A.AutomationEnvelope | null> {
  if (!(await shizukuReady())) return null;
  const saved = lastMarks;
  if (!saved || Date.now() - saved.at > MARKS_MAX_AGE_MS) return null; // native explains "call get_screen_marks first"
  const old = saved.marks.find(m => m.index === index);
  if (!old) return null; // native gives the proper "no element N" error

  // Same screen as when the list was made? Then the saved bounds are still right.
  const now = await A.screenContent(20);
  if (now.status === 'blocked') return now;
  let target = old;
  let renumbered: A.AutomationEnvelope | null = null;
  if (!digestOf(now) || digestOf(now) !== saved.digest) {
    // Screen moved on. Find the same control again; never tap an old coordinate blindly.
    renumbered = await A.screenMarks(60);
    if (renumbered.status === 'blocked') return renumbered;
    rememberMarks(renumbered);
    const fresh = lastMarks;
    const pool = fresh && renumbered.ok ? fresh.marks : [];
    const oc = centerOf(old.bounds);
    const tight = 80;
    const loose = Math.max(300, (saved.screenHeight || 2000) / 2);
    let best: Mark | null = null;
    let bestDist = Infinity;
    for (const m of pool) {
      if (norm(m.label) !== norm(old.label) || m.class !== old.class) continue;
      const c = centerOf(m.bounds);
      const dist = Math.hypot(c.x - oc.x, c.y - oc.y);
      const limit = norm(old.label) ? loose : tight;
      if (dist <= limit && dist < bestDist) {
        best = m;
        bestDist = dist;
      }
    }
    if (!best) {
      return envelope(
        'tap_index',
        'failed',
        `Element ${index} (“${old.label.slice(0, 40)}”) is no longer on the screen, so nothing was tapped. Here is the current numbered list; pick again, or use tap_element / tap_at.`,
        renumbered.data,
        'mark_stale',
        null,
        Date.now(),
      );
    }
    target = best;
  }

  const { x, y } = centerOf(target.bounds);
  return runAndVerify(() => (longPress ? shizukuSwipe(x, y, x, y, 700) : shizukuTap(x, y)), {
    action: 'tap_index',
    verifyChange: !longPress,
    successText: `Tapped element ${index} “${target.label.slice(0, 40)}” with Shizuku`,
    extra: { x, y, index, label: target.label },
    knownBeforeDigest: renumbered ? digestOf(renumbered) : saved.digest,
    // The reply carries the NEW numbered list, like the native tap_index does.
    readAfter: async () => {
      const list = await A.screenMarks(60);
      rememberMarks(list);
      return list;
    },
  });
}

/* ----------------------------- scroll / keys ----------------------------- */

export async function scrollViaShizuku(direction: string): Promise<A.AutomationEnvelope | null> {
  if (!(await shizukuReady())) return null;
  const size = await ensureScreenSize().catch(() => null);
  if (!size) return null;
  const path = swipeFor(direction, size.width, size.height);
  if (!path) return null; // left / right: keep the accessibility scroll
  return runAndVerify(() => shizukuSwipe(path.x1, path.y1, path.x2, path.y2, path.durationMs), {
    action: 'scroll_screen',
    verifyChange: true,
    successText: `Scrolled ${direction} with Shizuku`,
    extra: { direction },
  });
}

export async function backViaShizuku(): Promise<A.AutomationEnvelope | null> {
  if (!(await shizukuReady())) return null;
  return runAndVerify(() => shizukuKeyEvent(KEY.back), {
    action: 'press_back',
    verifyChange: false,
    successText: 'Pressed Back with Shizuku',
  });
}

export async function systemButtonViaShizuku(
  which: 'home' | 'recents' | 'notifications' | 'quick_settings',
): Promise<A.AutomationEnvelope | null> {
  if (!(await shizukuReady())) return null;
  const run = (): Promise<ShizukuCommandResult> => {
    switch (which) {
      case 'home':
        return shizukuKeyEvent(KEY.home);
      case 'recents':
        return shizukuKeyEvent(KEY.recents);
      case 'notifications':
        return executeShizukuCommand(['cmd', 'statusbar', 'expand-notifications'], 5_000);
      default:
        return executeShizukuCommand(['cmd', 'statusbar', 'expand-settings'], 5_000);
    }
  };
  return runAndVerify(run, {
    action: 'system_button',
    verifyChange: false,
    successText: `Pressed ${which.replace('_', ' ')} with Shizuku`,
    extra: { which },
  });
}
