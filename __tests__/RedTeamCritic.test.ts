import { redTeamCritic, formatCriticReport } from '../src/lib/redTeamCritic';

const base = (overrides: any = {}) => ({ status: 'done', completedOutputs: {
  intentRoute: { route: 'study', name: 'notes.pdf', path: '/files/notes.pdf' },
  integrityGate: { checked: true, sha256: 'a'.repeat(64) },
  studyPdf: { note: 'Summary contains the extracted key points.' },
}, ...overrides });

describe('Red-Team Critic Verifier', () => {
  test('verifies mission only when recorded evidence supports it', () => {
    const r = redTeamCritic(base());
    expect(r.verdict).toBe('verified');
    expect(r.issues).toHaveLength(0);
  });
  test('downgrades saved file without integrity evidence', () => {
    const r = redTeamCritic(base({ completedOutputs: { ...base().completedOutputs, integrityGate: { checked: false } } }));
    expect(r.verdict).toBe('review_required');
    expect(r.issues.some(x => x.code === 'FILE_NOT_INTEGRITY_VERIFIED')).toBe(true);
  });
  test('flags malformed hash as critical', () => {
    const r = redTeamCritic(base({ completedOutputs: { ...base().completedOutputs, integrityGate: { checked: true, sha256: 'bad' } } }));
    expect(r.verdict).toBe('not_verified');
    expect(r.issues.some(x => x.code === 'INVALID_SHA256_EVIDENCE')).toBe(true);
  });
  test('does not claim success for failed or paused missions', () => {
    expect(redTeamCritic(base({ status: 'failed' })).verdict).toBe('not_verified');
    expect(redTeamCritic(base({ status: 'paused' })).verdict).toBe('not_verified');
  });
  test('detects follow-up action failure language', () => {
    const r = redTeamCritic(base({ completedOutputs: { ...base().completedOutputs, calendarAdd: { note: 'Calendar not connected: deadline not added.' } } }));
    expect(r.verdict).toBe('review_required');
    expect(r.issues.some(x => x.code === 'ACTION_RESULT_CALENDARADD')).toBe(true);
  });
  test('APK gate requires confirmation and source details', () => {
    const r = redTeamCritic(base({ completedOutputs: { intentRoute: { route: 'apk' }, apkGate: { needsConfirmation: false, fileName: 'app.apk' } } }));
    expect(r.verdict).toBe('not_verified');
    expect(r.issues.some(x => x.code === 'APK_CONFIRMATION_GUARD')).toBe(true);
  });
  test('report is readable and bounded', () => {
    const r = redTeamCritic(base({ completedOutputs: {} }));
    expect(formatCriticReport(r)).toContain('Red-Team Critic: NOT_VERIFIED');
    expect(r.issues.length).toBeLessThanOrEqual(8);
  });
});
