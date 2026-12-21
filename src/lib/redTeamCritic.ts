/** Sovereign · Module 7 Point 5 — adversarial verifier for mission claims, in two layers.
 * Layer 1 (this file): a local, pure rule-check. It never performs actions or calls a model/API.
 * Layer 2 (redTeamModelAudit.ts): for HIGH-STAKES results only, a second-pass Gemini audit on a DIFFERENT (key, model)
 * pair. The model can only add findings / downgrade; it can never upgrade a local verdict.
 */
export type CriticVerdict = 'verified' | 'review_required' | 'not_verified';
export interface CriticIssue { code: string; severity: 'warning' | 'critical'; detail: string }
export interface ModelAuditInfo {
  /** ok = the second model answered; skipped = not high-stakes / no key / no ladder; failed = call or reply unusable (local verdict stands) */
  status: 'ok' | 'skipped' | 'failed';
  model?: string; keyIndex?: number; ms?: number; reason?: string; findings?: number;
}
export interface CriticReport { verdict: CriticVerdict; checked: number; issues: CriticIssue[]; summary: string; modelAudit?: ModelAuditInfo }

const failureText = /\b(failed|failure|error|not connected|not added|could not|unable to|permission denied|not saved)\b/i;
const validSha = (v: any) => typeof v === 'string' && /^[a-f0-9]{64}$/i.test(v);

/** Pure and bounded: inspect at most 12 known result fields and 8 issues. */
export function redTeamCritic(cp: any): CriticReport {
  const o = cp?.completedOutputs && typeof cp.completedOutputs === 'object' ? cp.completedOutputs : {};
  const issues: CriticIssue[] = [];
  let checked = 0;
  const add = (code: string, severity: CriticIssue['severity'], detail: string) => {
    if (issues.length < 8 && !issues.some(x => x.code === code)) issues.push({ code, severity, detail });
  };
  checked++;
  if (cp?.status !== 'done') {
    add('MISSION_NOT_DONE', 'critical', `Checkpoint status is ${String(cp?.status || 'unknown')}; completion cannot be claimed.`);
  }
  const route = o.intentRoute;
  checked++;
  if (!route || typeof route !== 'object' || !route.route) {
    add('MISSING_ROUTE_EVIDENCE', 'critical', 'No recorded intent-routing result supports a completed mission.');
  } else {
    const expected: Record<string, string> = { study: 'studyPdf', book: 'fullReadBook', notice: 'invoiceOrNotice', apk: 'apkGate' };
    const key = expected[String(route.route)];
    if (key && !o[key] && !(route.route === 'study' && !route.path)) {
      add('MISSING_FOLLOWUP_EVIDENCE', 'warning', `Route '${route.route}' has no recorded '${key}' result.`);
    }
  }
  checked++;
  const integrity = o.integrityGate;
  if (route?.path && (!integrity || integrity.checked !== true)) {
    add('FILE_NOT_INTEGRITY_VERIFIED', 'warning', 'A saved file is present, but the integrity gate did not confirm its SHA-256 and file facts.');
  } else if (integrity?.checked === true && !validSha(integrity.sha256)) {
    add('INVALID_SHA256_EVIDENCE', 'critical', 'Integrity gate claims a check but the recorded SHA-256 is missing or malformed.');
  }
  checked++;
  const apk = o.apkGate;
  if (apk && (apk.needsConfirmation !== true || !apk.fileName || !apk.sourceUrl)) {
    add('APK_CONFIRMATION_GUARD', 'critical', 'APK result lacks the explicit confirmation details; installation must not be implied.');
  }
  for (const key of ['studyPdf', 'fullReadBook', 'invoiceOrNotice', 'calendarAdd', 'taskAdd']) {
    const value = o[key];
    if (value == null) continue;
    checked++;
    const text = typeof value === 'string' ? value : String(value.note ?? '');
    if (text && failureText.test(text)) add(`ACTION_RESULT_${key.toUpperCase()}`, 'warning', `${key} output contains failure language: ${text.slice(0, 150)}`);
    if (key === 'studyPdf' && !text.trim()) add('EMPTY_STUDY_RESULT', 'warning', 'The study step returned no summary text.');
  }
  const critical = issues.some(x => x.severity === 'critical');
  const warning = issues.length > 0;
  const verdict: CriticVerdict = critical || cp?.status !== 'done' ? 'not_verified' : warning ? 'review_required' : 'verified';
  const summary = verdict === 'verified' ? 'Recorded evidence supports the mission result.' : verdict === 'review_required' ? 'Mission ran, but one or more claims need review.' : 'The mission result is not verified; do not report unconditional success.';
  return { verdict, checked, issues, summary };
}

export function formatCriticReport(report: CriticReport): string {
  const head = `Red-Team Critic: ${report.verdict.toUpperCase()} — ${report.summary}`;
  const a = report.modelAudit;
  const audit = a ? [a.status === 'ok' ? `Second-model audit: done on ${a.model} (${a.findings ?? 0} finding(s)).`
    : a.status === 'failed' ? `Second-model audit: could not run (${a.reason || 'error'}); the local check stands.`
    : `Second-model audit: skipped (${a.reason || 'not needed'}).`] : [];
  return [head, ...report.issues.map(i => `- ${i.severity.toUpperCase()} ${i.code}: ${i.detail}`), ...audit].join('\n');
}
