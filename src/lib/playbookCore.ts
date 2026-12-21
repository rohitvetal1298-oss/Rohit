/**
 * Zero-AI fast playbook runner (Module 4): pure logic, every side effect injected.
 *
 * Kotlin (AutomationManager) replays a recorded flow by re-finding each light UI fingerprint on the live screen:
 * no model call. When ONE step has drifted (app update) and the local relocate could not fix it, native answers
 * `playbook_drift` with the numbered screen. Only then do we spend a single vision call for THAT step, store the
 * repaired fingerprint (`playbook_heal`), and resume from that step. Everything before and after stays model-free.
 */

export const TAG = '[JarvisSovereign]';

export interface Env { ok: boolean; status: string; message: string; error_code: string | null; data: any }

export interface DriftInfo {
  flow: string; step: number; total: number; expectedText: string; expectedViewId: string; screen: any;
}

export interface PlaybookDeps {
  replay(flow: string, fromStep: number): Promise<Env>;
  heal(flow: string, step: number, markIndex: number): Promise<Env>;
  /** ONE vision / model call: which numbered element is the new version of this step? null = cannot tell. */
  pickMark?(d: DriftInfo): Promise<number | null>;
  log?(line: string): void;
  /** Vision calls allowed in one run (a flow that drifts everywhere is re-recorded, not babysat). */
  maxVisionCalls?: number;
}

export interface PlaybookRun {
  ok: boolean;
  stepsDone: number;
  healedByVision: number;
  visionCalls: number;
  message: string;
  errorCode?: string | null;
}

export async function runPlaybook(flow: string, deps: PlaybookDeps): Promise<PlaybookRun> {
  const log = deps.log ?? (() => {});
  const maxVision = deps.maxVisionCalls ?? 3;
  let from = 0;
  let visionCalls = 0;
  let healed = 0;
  const triedSteps = new Set<number>();

  for (let guard = 0; guard < 40; guard++) {
    const env = await deps.replay(flow, from);
    if (env.ok) {
      const done = from + Number(env.data?.steps_done ?? 0);
      log(`${TAG} Playbook | flow=${flow} steps=${done} vision_calls=${visionCalls} outcome=ok`);
      return { ok: true, stepsDone: done, healedByVision: healed, visionCalls, message: env.message };
    }
    if (env.error_code !== 'playbook_drift') {
      log(`${TAG} Playbook | flow=${flow} outcome=failed code=${env.error_code}`);
      return { ok: false, stepsDone: from + Number(env.data?.steps_done ?? 0), healedByVision: healed, visionCalls, message: env.message, errorCode: env.error_code };
    }

    const step = Number(env.data?.step ?? 0);
    const drift: DriftInfo = {
      flow, step, total: Number(env.data?.total ?? 0),
      expectedText: String(env.data?.expected_text ?? ''), expectedViewId: String(env.data?.expected_view_id ?? ''),
      screen: env.data?.screen,
    };
    const giveUp = async (why: string): Promise<PlaybookRun> => {
      await deps.heal(flow, step, 0);   // counts a failed run natively (3 in a row pauses the flow)
      log(`${TAG} Playbook | flow=${flow} step=${step} drift outcome=gave_up why="${why}"`);
      return { ok: false, stepsDone: step, healedByVision: healed, visionCalls, message: `Step ${step + 1} changed and could not be repaired (${why}). Record the flow again.`, errorCode: 'playbook_drift' };
    };
    if (!deps.pickMark) return giveUp('no vision available');
    if (triedSteps.has(step)) return giveUp('repair did not hold');
    if (visionCalls >= maxVision) return giveUp('vision budget used');

    triedSteps.add(step);
    visionCalls++;
    let mark: number | null = null;
    try { mark = await deps.pickMark(drift); } catch { mark = null; }
    if (!mark || mark < 1) return giveUp('model could not find the control');
    const h = await deps.heal(flow, step, mark);
    if (!h.ok) return giveUp(h.message || 'heal refused');
    healed++;
    log(`${TAG} Playbook | flow=${flow} step=${step} drift outcome=healed_by_vision mark=${mark}`);
    from = step;   // resume exactly at the repaired step
  }
  return { ok: false, stepsDone: from, healedByVision: healed, visionCalls, message: 'Playbook loop limit reached.', errorCode: 'loop_limit' };
}

/** The one question asked of the model for one drifted step. Short on purpose: ~1 image + ~80 words. */
export function markPrompt(d: DriftInfo, marksText: string): string {
  return [
    `A saved UI flow step stopped matching after an app update. The control to tap was labelled "${d.expectedText || '(no text)'}"${d.expectedViewId ? ` (id ${d.expectedViewId})` : ''}.`,
    'The screen has numbered elements:',
    marksText,
    'Reply with ONLY the number of the element that is the same control now, or 0 if it is not on the screen. Never guess a different action.',
  ].join('\n');
}

/** Pull the first whole number out of a model reply. 0 / junk -> null. */
export function parseMarkReply(text: string): number | null {
  const m = /\b(\d{1,3})\b/.exec(text || '');
  if (!m) return null;
  const n = Number(m[1]);
  return n >= 1 ? n : null;
}
