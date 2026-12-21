/**
 * Wait until the phone screen "settles": the way to know another app (ChatGPT,
 * a chat, a page) has finished writing its answer before the model reads it.
 *
 * The native engine gives every screen read a `digest` that changes whenever the
 * visible text or controls change. While an AI app streams its reply the digest
 * keeps changing; when the reply is complete it stops.
 */

export type ScreenSnapshot = { digest: string; envelope: any };

export type WaitOptions = {
  /** screen unchanged this long means "finished" */
  stableMs?: number;
  timeoutMs?: number;
  pollMs?: number;
  /** return as soon as this text is on screen (case-insensitive) */
  containsText?: string;
  /**
   * A screen that has not changed since the call began is usually "reply not
   * started yet", not "finished". Only trust an unchanged screen after this long.
   */
  noChangeGraceMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
};

export type WaitResult = {
  reason: 'stable' | 'text' | 'timeout';
  waitedMs: number;
  changed: boolean;
  envelope: any;
};

export async function waitForScreen(
  read: () => Promise<ScreenSnapshot>,
  opts: WaitOptions = {},
): Promise<WaitResult> {
  const stableMs = opts.stableMs ?? 1500;
  const timeoutMs = opts.timeoutMs ?? 30000;
  const pollMs = opts.pollMs ?? 500;
  const grace = opts.noChangeGraceMs ?? 4000;
  const now = opts.now ?? (() => Date.now());
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)));
  const needle = opts.containsText?.trim().toLowerCase();

  const started = now();
  let snap = await read();
  const firstDigest = snap.digest;
  let lastDigest = snap.digest;
  let lastChangeAt = now();
  let changed = false;

  for (;;) {
    const t = now();
    if (needle && JSON.stringify(snap.envelope?.data ?? snap.envelope).toLowerCase().includes(needle)) {
      return { reason: 'text', waitedMs: t - started, changed, envelope: snap.envelope };
    }
    if (!needle) {
      const quietFor = t - lastChangeAt;
      const trusted = changed || t - started >= grace;
      if (trusted && quietFor >= stableMs) {
        return { reason: 'stable', waitedMs: t - started, changed, envelope: snap.envelope };
      }
    }
    if (t - started >= timeoutMs) {
      return { reason: 'timeout', waitedMs: t - started, changed, envelope: snap.envelope };
    }
    await sleep(pollMs);
    snap = await read();
    if (snap.digest !== lastDigest) {
      lastDigest = snap.digest;
      lastChangeAt = now();
      if (snap.digest !== firstDigest) changed = true;
    }
  }
}
