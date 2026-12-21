import { redTeamCritic, formatCriticReport } from '../src/lib/redTeamCritic';
import {
  isHighStakes, buildAuditPrompt, buildEvidence, parseAuditReply, mergeModelAudit, runModelAudit, AUDIT_QUESTION,
} from '../src/lib/redTeamModelAudit';

const sha = 'b'.repeat(64);
const noticeCp = (over: any = {}) => ({
  missionId: 'm1', status: 'done', goal: 'UPSC notification check', input: { url: 'https://upsc.test/n' },
  completedOutputs: {
    preFlightRecon: { finalUrl: 'https://evil.test/x', redirected: true, contentType: 'application/pdf', contentLength: 1000, status: 200 },
    intentRoute: { route: 'notice', name: 'notice.pdf', path: '/f/notice.pdf', reason: 'dates' },
    integrityGate: { checked: true, sha256: sha, sizeBytes: 1000, verdict: 'new', sourceUrl: 'https://upsc.test/n' },
    invoiceOrNotice: { deadline: '2027-01-10', dates: ['2027-01-10'], amounts: [], ids: ['ID1'], hasText: true },
    calendarAdd: { note: 'Event created' },
    ...over,
  },
});
const simpleCp = () => ({ status: 'done', goal: 'read page', input: { url: 'https://a.test/' }, completedOutputs: {
  intentRoute: { route: 'study', name: 'notes.pdf', path: '/f/notes.pdf' }, integrityGate: { checked: true, sha256: sha }, studyPdf: { note: 'Summary text.' } } });

describe('Red-Team model audit (second Gemini pass)', () => {
  test('high-stakes detection: apk, deadline, exam/legal, suspect, redirect to another host', () => {
    expect(isHighStakes(noticeCp()).reasons).toEqual(expect.arrayContaining(['deadline', 'exam_or_legal_file', 'redirect_to_other_host']));
    expect(isHighStakes({ status: 'done', completedOutputs: { apkGate: { needsConfirmation: true } } }).reasons).toContain('apk');
    expect(isHighStakes(simpleCp()).high).toBe(false);
  });

  test('prompt asks the spec question, wraps evidence as data, and carries no file body', () => {
    const cp: any = noticeCp(); cp.completedOutputs.fetchUrl = { text: 'SECRET PAGE BODY '.repeat(500) };
    const prompt = buildAuditPrompt(cp, redTeamCritic(cp), ['deadline']);
    expect(prompt).toContain(AUDIT_QUESTION);
    expect(prompt).toMatch(/untrusted data/);
    expect(prompt).not.toContain('SECRET PAGE BODY');
    expect(prompt.length).toBeLessThan(7500);
    expect(buildEvidence(cp).notice.deadline).toBe('2027-01-10');
  });

  test('reply parsing: strict JSON, code fences ok, bounded, forced MODEL_ codes, garbage -> null', () => {
    const r = parseAuditReply('```json\n{"findings":[{"code":"fake redirect","severity":"CRITICAL","detail":"Final host differs from the requested host."}]}\n```');
    expect(r).toEqual([{ code: 'MODEL_FAKEREDIRECT', severity: 'critical', detail: 'Final host differs from the requested host.' }]);
    const many = JSON.stringify({ findings: Array.from({ length: 20 }, (_, i) => ({ code: 'OTHER', detail: 'x' + i })) });
    expect(parseAuditReply(many)).toHaveLength(6);
    expect(parseAuditReply('{"findings":[]}')).toEqual([]);
    expect(parseAuditReply('no json here')).toBeNull();
    expect(parseAuditReply('{"findings":"nope"}')).toBeNull();
  });

  test('merge: adds findings, downgrades verified -> review_required, NEVER upgrades', () => {
    const verified = redTeamCritic(simpleCp());
    expect(verified.verdict).toBe('verified');
    const m = mergeModelAudit(verified, [{ code: 'MODEL_MISSINGDATE', severity: 'warning', detail: 'No exam date.' }], { model: 'm2' });
    expect(m.verdict).toBe('review_required'); expect(m.modelAudit?.status).toBe('ok');
    const bad = redTeamCritic({ ...simpleCp(), status: 'failed' });
    expect(mergeModelAudit(bad, [], { model: 'm2' }).verdict).toBe('not_verified');   // an empty audit never rescues a failed mission
    expect(mergeModelAudit(verified, [], { model: 'm2' }).verdict).toBe('verified');
  });

  test('runModelAudit: skipped for ordinary results and for unfinished missions (no model call)', async () => {
    const call = jest.fn();
    const a = await runModelAudit(simpleCp(), redTeamCritic(simpleCp()), call);
    expect(a.modelAudit?.status).toBe('skipped'); expect(call).not.toHaveBeenCalled();
    const b = await runModelAudit({ ...noticeCp(), status: 'failed' }, redTeamCritic({ ...noticeCp(), status: 'failed' }), call);
    expect(b.modelAudit?.status).toBe('skipped'); expect(call).not.toHaveBeenCalled();
  });

  test('runModelAudit: a high-stakes result makes exactly one real second call and merges its findings', async () => {
    const cp = noticeCp();
    const call = jest.fn(async (_p: string) => ({ text: '{"findings":[{"code":"CONTRADICTION","severity":"warning","detail":"Deadline in text and calendar differ."}]}', model: 'gemini-lite', keyIndex: 1, ms: 900 }));
    const r = await runModelAudit(cp, redTeamCritic(cp), call);
    expect(call).toHaveBeenCalledTimes(1);
    expect(r.modelAudit).toMatchObject({ status: 'ok', model: 'gemini-lite', findings: 1 });
    expect(r.issues.some(i => i.code === 'MODEL_CONTRADICTION')).toBe(true);
    expect(formatCriticReport(r)).toContain('Second-model audit: done on gemini-lite');
  });

  test('runModelAudit: errors, timeouts, bad replies and a missing key leave the local verdict standing', async () => {
    const cp = noticeCp(); const local = redTeamCritic(cp);
    const boom = await runModelAudit(cp, local, async () => { throw new Error('HTTP 429'); });
    expect(boom.modelAudit?.status).toBe('failed'); expect(boom.verdict).toBe(local.verdict);
    const slow = await runModelAudit(cp, local, () => new Promise(() => {}), 20);
    expect(slow.modelAudit).toMatchObject({ status: 'failed', reason: 'timeout' });
    const junk = await runModelAudit(cp, local, async () => ({ text: 'sorry', model: 'm' }));
    expect(junk.modelAudit?.status).toBe('failed');
    const none = await runModelAudit(cp, local, null);
    expect(none.modelAudit?.status).toBe('skipped'); expect(none.verdict).toBe(local.verdict);
    expect(formatCriticReport(boom)).toContain('local check stands');
  });
});
