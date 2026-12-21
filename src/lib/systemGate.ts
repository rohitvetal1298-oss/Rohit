import { PinRecord, verifyPin } from './lock';

/**
 * The PIN gate for device-risking Shizuku actions.
 *
 * Design, on purpose:
 *  - The PIN is typed on the phone's screen (SystemPinDialog) and checked HERE,
 *    in code. It is never spoken to Gemini and never passed to the model, so the
 *    model cannot skip, guess or "approve" it, and the PIN does not travel in
 *    the live audio stream.
 *  - What the owner approves is described from the real command, not from the
 *    model's wording.
 *  - Wrong PIN, cancel, timeout: the action does not run. Three wrong tries
 *    lock guarded actions for 5 minutes; a cancel / timeout cools down for 20 s
 *    so a model cannot loop dialogs at the owner.
 *  - No PIN set up at all: guarded actions are refused (fail closed).
 *
 * No React Native imports: the dialog subscribes with onSystemPinRequest().
 */

export const PIN_TRIES_PER_REQUEST = 3;
export const PIN_TIMEOUT_MS = 60_000;
export const LOCKOUT_MS = 5 * 60_000;
export const COOLDOWN_MS = 20_000;

export type PinRequest = { id: string; description: string; timeoutMs: number; triesLeft: number };

export type GateDenyCode = 'no_pin' | 'wrong_pin' | 'cancelled' | 'timeout' | 'locked' | 'cooldown' | 'busy' | 'no_ui';
export type GateResult = { allowed: true } | { allowed: false; code: GateDenyCode; message: string };

export type SubmitResult = 'ok' | 'wrong' | 'locked' | 'stale';

type Pending = {
  req: PinRequest;
  record: PinRecord;
  resolve: (r: GateResult) => void;
  timer: ReturnType<typeof setTimeout>;
};

let pending: Pending | null = null;
let failures = 0;
let lockedUntil = 0;
let cooldownUntil = 0;
let seq = 0;
const listeners = new Set<(req: PinRequest | null) => void>();
let clock: () => number = () => Date.now();

/** Test seam. */
export function __setClock(fn: () => number): void {
  clock = fn;
}
export function __resetGate(): void {
  if (pending) clearTimeout(pending.timer);
  pending = null;
  failures = 0;
  lockedUntil = 0;
  cooldownUntil = 0;
  seq = 0;
  listeners.clear();
  clock = () => Date.now();
}

const emit = (req: PinRequest | null) => listeners.forEach(l => l(req));

export function onSystemPinRequest(cb: (req: PinRequest | null) => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

const deny = (code: GateDenyCode, message: string): GateResult => ({ allowed: false, code, message });

function finish(result: GateResult): void {
  if (!pending) return;
  clearTimeout(pending.timer);
  const p = pending;
  pending = null;
  emit(null);
  p.resolve(result);
}

/**
 * Ask the owner for the PIN. Resolves when they answer, cancel, run out of tries
 * or the timer ends. Never rejects.
 */
export function requireSystemPin(
  description: string,
  record: PinRecord | null | undefined,
  timeoutMs = PIN_TIMEOUT_MS,
): Promise<GateResult> {
  const now = clock();
  if (!record?.hash || !record?.salt) {
    return Promise.resolve(
      deny('no_pin', 'No PIN is set. Open AmitAI Settings > App lock, set a PIN, then ask again. Nothing was changed.'),
    );
  }
  if (now < lockedUntil) {
    const mins = Math.ceil((lockedUntil - now) / 60_000);
    return Promise.resolve(deny('locked', `Too many wrong PINs. System actions are locked for about ${mins} more minute(s). Nothing was changed.`));
  }
  if (now < cooldownUntil) {
    return Promise.resolve(deny('cooldown', 'The owner just declined a system action. Do not ask again right now. Nothing was changed.'));
  }
  if (pending) return Promise.resolve(deny('busy', 'Another PIN request is already open on the screen.'));
  if (listeners.size === 0) {
    return Promise.resolve(deny('no_ui', 'AmitAI is not showing a screen to type the PIN on. Ask the owner to open AmitAI. Nothing was changed.'));
  }

  return new Promise<GateResult>(resolve => {
    const req: PinRequest = {
      id: `pin-${++seq}`,
      description,
      timeoutMs,
      triesLeft: PIN_TRIES_PER_REQUEST,
    };
    const timer = setTimeout(() => {
      cooldownUntil = clock() + COOLDOWN_MS;
      finish(deny('timeout', 'The owner did not enter the PIN in time. Nothing was changed.'));
    }, timeoutMs);
    pending = { req, record, resolve, timer };
    emit(req);
  });
}

/** Called by the dialog with what the owner typed. */
export function submitSystemPin(id: string, pin: string): SubmitResult {
  if (!pending || pending.req.id !== id) return 'stale';
  if (verifyPin(pin, pending.record)) {
    failures = 0;
    finish({ allowed: true });
    return 'ok';
  }
  failures += 1;
  pending.req = { ...pending.req, triesLeft: pending.req.triesLeft - 1 };
  if (pending.req.triesLeft <= 0 || failures >= PIN_TRIES_PER_REQUEST) {
    lockedUntil = clock() + LOCKOUT_MS;
    failures = 0;
    finish(deny('wrong_pin', 'Wrong PIN. The task was stopped and nothing was changed. System actions are locked for 5 minutes.'));
    return 'locked';
  }
  emit(pending.req);
  return 'wrong';
}

/** Called by the dialog's Cancel button. */
export function cancelSystemPin(id: string): void {
  if (!pending || pending.req.id !== id) return;
  cooldownUntil = clock() + COOLDOWN_MS;
  finish(deny('cancelled', 'The owner cancelled. The task was stopped and nothing was changed.'));
}

/** Whether a PIN request is currently on screen (for tests / UI). */
export const hasPendingPin = (): boolean => pending !== null;
