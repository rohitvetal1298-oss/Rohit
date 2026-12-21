import type { FetchOutcome } from './missionRuntime';

/**
 * Web -> Native handoff bridge (Module 4).
 *
 * When the offscreen web agent is blocked (bot wall, strict TLS fingerprinting, an app-only deep link) the mission
 * passes { url, goal, expectedType } here. The REAL browser / app finishes the job through the accessibility engine
 * (AutomationManager) and Shizuku: open the link, read the screen, tap a harmless Download control, find the new file
 * in Downloads, and give focus back to AmitAI. Pure given the hands, so it is unit-tested without a phone.
 *
 * Safety (same rules as the rest of the app):
 *  - a CAPTCHA / login wall is never solved here: the result is needs_user, the human taps it;
 *  - only Download/Save style labels are tapped (risky labels are refused natively as well);
 *  - an APK is never installed: the result is needs_apk with file name, exact size and source URL;
 *  - focus always returns to AmitAI (finally), also on failure.
 */

export const TAG = '[JarvisSovereign]';
export type ExpectedType = 'file' | 'pdf' | 'apk' | 'image' | 'text' | 'any';

export interface HandoffRequest { url: string; goal: string; expectedType?: ExpectedType }
export interface DownloadedFile { path: string; name: string; sizeBytes: number; mtimeMs: number }

export interface HandoffHands {
  ready(): Promise<{ ok: boolean; reason?: string }>;
  openUrl(url: string): Promise<boolean>;
  readScreen(): Promise<{ pkg: string; text: string }>;
  tapText(label: string): Promise<boolean>;
  /** Newest finished file in Downloads that appeared at or after `sinceMs`. */
  newestDownload(sinceMs: number): Promise<DownloadedFile | null>;
  returnToApp(): Promise<void>;
  sleep(ms: number): Promise<void>;
  now(): number;
  log?(line: string): void;
}

/** Module 6 negative memory: labels that led nowhere on this site are not tapped again; new dead ends are recorded. */
export interface HandoffAvoid { skip(label: string): Promise<boolean>; fail(labels: string[]): Promise<void> }
export interface HandoffOptions { rounds?: number; settleMs?: number; avoid?: HandoffAvoid }

/** Labels that only ever mean "give me the file". Anything else is not tapped by a handoff. */
export const DOWNLOAD_LABELS = ['Download', 'Download PDF', 'Download file', 'Save', 'Save PDF', 'View PDF', 'डाउनलोड', 'डाउनलोड करें', 'Download Now', 'Download Notification', 'Click here to download', 'पीडीएफ डाउनलोड करें'];
const WALL_RE = /(verify (that )?you are (a )?human|are you a robot|captcha|checking your browser|cloudflare|just a moment|attention required|security check|log ?in to continue|sign in to continue|enter (the )?otp)/i;
const IN_PROGRESS_RE = /\.(crdownload|tmp|part|pending|download)$|^\.pending-/i;

export const isFinishedDownload = (name: string) => !!name && !IN_PROGRESS_RE.test(name);
export const isApkName = (name: string) => /\.apk$/i.test(name);
export const sizeText = (b: number) => `${b} bytes (${(b / 1048576).toFixed(2)} MB)`;
export const looksLikeWall = (text: string) => WALL_RE.test(text || '');

function matchesExpected(f: DownloadedFile, t: ExpectedType | undefined): boolean {
  if (!t || t === 'any' || t === 'file') return true;
  if (t === 'pdf') return /\.pdf$/i.test(f.name);
  if (t === 'apk') return isApkName(f.name);
  if (t === 'image') return /\.(png|jpe?g|webp|gif)$/i.test(f.name);
  return false;
}

export async function runNativeHandoff(req: HandoffRequest, h: HandoffHands, opt: HandoffOptions = {}): Promise<FetchOutcome> {
  const log = h.log ?? (() => {});
  const rounds = opt.rounds ?? 5;
  const settle = opt.settleMs ?? 2500;
  const wantsFile = !!req.expectedType && req.expectedType !== 'text';
  const started = h.now();
  const t0 = started;
  const done = (o: FetchOutcome, why: string): FetchOutcome => {
    log(`${TAG} Handoff | url=${req.url} expected=${req.expectedType ?? 'auto'} outcome=${o.status} why="${why}" ms=${h.now() - t0}`);
    return o;
  };
  const tappedLabels: string[] = [];
  const ready = await h.ready();
  if (!ready.ok) return done({ status: 'needs_user', reason: ready.reason || 'Turn on Action Mode and the accessibility service so I can finish this in the real browser.' }, 'not ready');

  try {
    if (!(await h.openUrl(req.url))) return done({ status: 'failed', error: 'Could not open the link in the real browser.' }, 'open failed');
    for (let r = 0; r < rounds; r++) {
      await h.sleep(settle);
      const found = await h.newestDownload(started);
      if (found && isFinishedDownload(found.name) && matchesExpected(found, req.expectedType)) return done(fileOutcome(found, req.url), 'file found');

      const screen = await h.readScreen();
      if (looksLikeWall(screen.text)) {
        return done({ status: 'needs_user', reason: 'A verification or login page is showing in the real browser. Please finish it, then say "resume mission".' }, 'wall');
      }
      if (!wantsFile && screen.text.trim().length > 80) {
        return done({ status: 'success', text: screen.text.slice(0, 12000), sourceUrl: req.url }, 'text read');
      }
      let tapped = false;
      if (wantsFile) for (const l of DOWNLOAD_LABELS) {
        if (await opt.avoid?.skip(l).catch(() => false)) { log(`${TAG} AvoidList | skip known dead-end label "${l}"`); continue; }
        if (await h.tapText(l)) { tappedLabels.push(l); tapped = true; break; }
      }
      if (!tapped && wantsFile && r === rounds - 1) break;
    }
    // everything we tapped produced no file: remember those labels as dead ends for this site
    if (tappedLabels.length) await opt.avoid?.fail([...new Set(tappedLabels)]).catch(() => {});
    return done({ status: 'failed', error: wantsFile ? 'The real browser did not produce a downloaded file.' : 'The page showed no readable text.' }, 'no result');
  } catch (e: any) {
    return done({ status: 'failed', error: String(e?.message ?? e).slice(0, 300) }, 'exception');
  } finally {
    try { await h.returnToApp(); } catch { /* focus return is best effort */ }
  }
}

function fileOutcome(f: DownloadedFile, sourceUrl: string): FetchOutcome {
  if (f.sizeBytes <= 0) return { status: 'failed', error: `${f.name} is empty (0 bytes); the download did not finish.` };
  if (isApkName(f.name)) return { status: 'needs_apk', name: f.name, path: f.path, sizeText: sizeText(f.sizeBytes), sourceUrl };
  return { status: 'success', path: f.path, name: f.name, sourceUrl };
}

/* ------------------------------------------------------------------ real hands */

/** Parse `ls -t` output and stat lines into candidates. Exported for tests. */
export function parseStat(out: string, dir: string): DownloadedFile[] {
  const files: DownloadedFile[] = [];
  for (const line of (out || '').split('\n')) {
    const m = /^(\d+)\s+(\d+)\s+(.+)$/.exec(line.trim());
    if (!m) continue;
    files.push({ sizeBytes: Number(m[1]), mtimeMs: Number(m[2]) * 1000, name: m[3], path: `${dir}/${m[3]}` });
  }
  return files;
}

const DL_DIR = '/sdcard/Download';

export function realHandoffHands(): HandoffHands {
  const A = require('./automation');
  const S = require('./shizuku');
  const OWN_PKG = 'com.amit.ai';
  return {
    async ready() {
      const st = await A.getAutomationStatus?.();
      if (!st || !st.action_mode || !st.service_connected) return { ok: false, reason: 'Action Mode / the accessibility service is off, so I cannot continue in the real browser.' };
      return { ok: true };
    },
    async openUrl(url) { const e = await A.openUrl(url); return !!e?.ok; },
    async readScreen() {
      const e = await A.screenContent(120);
      const els: any[] = Array.isArray(e?.data?.elements) ? e.data.elements : [];
      return { pkg: String(e?.data?.package ?? ''), text: els.map(x => x?.text || x?.description || '').filter(Boolean).join('\n') };
    },
    async tapText(label) { const e = await A.tapElement(label); return !!e?.ok && e.changed !== false; },
    async newestDownload(sinceMs) {
      // argv only, never a shell string: list names newest first, then stat the top few.
      const ls = await S.executeShizukuCommand(['ls', '-t', DL_DIR], 6000);
      if (!ls?.success) return null;
      const names = String(ls.output).split('\n').map((x: string) => x.trim()).filter(Boolean).slice(0, 5);
      for (const n of names) {
        if (!isFinishedDownload(n)) continue;
        const st = await S.executeShizukuCommand(['stat', '-c', '%s %Y', `${DL_DIR}/${n}`], 6000);
        const f = st?.success ? parseStat(`${String(st.output).trim()} ${n}`, DL_DIR)[0] : undefined;
        if (f && f.mtimeMs >= sinceMs - 2000) return f;
      }
      return null;
    },
    async returnToApp() { await A.openApp(OWN_PKG); },
    sleep: ms => new Promise(r => setTimeout(r, ms)),
    now: () => Date.now(),
    log: l => { try { console.log(l); } catch { /* ignore */ } },
  };
}

export function realHandoffAvoid(url: string): HandoffAvoid {
  const A = require('./avoidList');
  const store = { get: (k: string) => require('@react-native-async-storage/async-storage').default.getItem(k), set: (k: string, v: string) => require('@react-native-async-storage/async-storage').default.setItem(k, v) };
  const scope = A.domainScope(url);
  return {
    async skip(label) { return !!A.isAvoided(await A.loadAvoid(store), scope, 'label', label, Date.now()); },
    async fail(labels) { for (const l of labels) await A.recordDeadEnd(store, scope, 'label', l, 'tap produced no download', Date.now(), (l2: string) => { try { console.log(l2); } catch { /* ignore */ } }); },
  };
}

export const nativeHandoff = (req: HandoffRequest): Promise<FetchOutcome> => runNativeHandoff(req, realHandoffHands(), { avoid: realHandoffAvoid(req.url) });
