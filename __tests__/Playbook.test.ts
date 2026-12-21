import { Env, PlaybookDeps, markPrompt, parseMarkReply, runPlaybook } from '../src/lib/playbookCore';

const ok = (data: any = {}, message = 'ok'): Env => ({ ok: true, status: 'success', message, error_code: null, data });
const drift = (step: number): Env => ({ ok: false, status: 'failed', message: 'drift', error_code: 'playbook_drift', data: { step, total: 4, expected_text: 'Download', expected_view_id: 'a:id/dl', screen: { lines: ['[1] Button "Get file"'] } } });
const fail = (code: string): Env => ({ ok: false, status: 'failed', message: code, error_code: code, data: { steps_done: 1 } });

function deps(script: Env[], over: Partial<PlaybookDeps> = {}) {
  const replays: number[] = []; const heals: Array<[number, number]> = []; let i = 0;
  const d: PlaybookDeps = {
    replay: async (_f, from) => { replays.push(from); return script[i++]; },
    heal: async (_f, step, mark) => { heals.push([step, mark]); return ok(); },
    ...over,
  };
  return { d, replays, heals };
}

describe('zero-AI playbook runner', () => {
  it('a clean replay uses no vision call', async () => {
    const pick = jest.fn();
    const { d } = deps([ok({ steps_done: 4 })], { pickMark: pick });
    const r = await runPlaybook('exam', d);
    expect(r).toMatchObject({ ok: true, stepsDone: 4, visionCalls: 0 });
    expect(pick).not.toHaveBeenCalled();
  });

  it('repairs ONLY the broken step with one vision call, then resumes from that step', async () => {
    const pick = jest.fn(async () => 1);
    const { d, replays, heals } = deps([drift(2), ok({ steps_done: 2 })], { pickMark: pick });
    const r = await runPlaybook('exam', d);
    expect(r).toMatchObject({ ok: true, stepsDone: 4, visionCalls: 1, healedByVision: 1 });
    expect(replays).toEqual([0, 2]);
    expect(heals).toEqual([[2, 1]]);
    expect(pick).toHaveBeenCalledTimes(1);
    expect(pick.mock.calls[0][0]).toMatchObject({ step: 2, expectedText: 'Download' });
  });

  it('gives up (and tells native to count the failure) when the model cannot find the control', async () => {
    const { d, heals } = deps([drift(1)], { pickMark: async () => null });
    const r = await runPlaybook('exam', d);
    expect(r.ok).toBe(false);
    expect(r.errorCode).toBe('playbook_drift');
    expect(heals).toEqual([[1, 0]]);
  });

  it('without vision available a drift is a clean failure, not a loop', async () => {
    const { d, heals } = deps([drift(0)]);
    expect((await runPlaybook('exam', d)).ok).toBe(false);
    expect(heals).toEqual([[0, 0]]);
  });

  it('does not repair the same step twice or exceed the vision budget', async () => {
    const same = deps([drift(1), drift(1)], { pickMark: async () => 2 });
    const r1 = await runPlaybook('exam', same.d);
    expect(r1.ok).toBe(false);
    expect(r1.visionCalls).toBe(1);
    const many = deps([drift(0), drift(1)], { pickMark: async () => 2, maxVisionCalls: 1 });
    const r2 = await runPlaybook('exam', many.d);
    expect(r2.ok).toBe(false);
    expect(r2.visionCalls).toBe(1);
  });

  it('other failures (wrong app, quarantined) stop at once with their code', async () => {
    const { d, replays } = deps([fail('playbook_wrong_app')], { pickMark: async () => 1 });
    const r = await runPlaybook('exam', d);
    expect(r).toMatchObject({ ok: false, errorCode: 'playbook_wrong_app' });
    expect(replays).toEqual([0]);
  });

  it('a failed heal call ends the run', async () => {
    const { d } = deps([drift(0)], { pickMark: async () => 3, heal: async (_f, _s, m) => (m === 0 ? ok() : { ...ok(), ok: false, message: 'stale' }) });
    expect((await runPlaybook('exam', d)).ok).toBe(false);
  });

  it('builds a short prompt and parses the model reply', () => {
    const p = markPrompt({ flow: 'f', step: 0, total: 1, expectedText: 'Download', expectedViewId: '', screen: {} }, '[1] Button "Get file"');
    expect(p).toContain('"Download"');
    expect(p).toContain('ONLY the number');
    expect(parseMarkReply('3')).toBe(3);
    expect(parseMarkReply('Element 12.')).toBe(12);
    expect(parseMarkReply('0')).toBeNull();
    expect(parseMarkReply('none')).toBeNull();
  });
});
