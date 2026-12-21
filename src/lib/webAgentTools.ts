import { DeviceEventEmitter, NativeModules, Platform } from 'react-native';
import type { ExecuteResult, ToolDef } from '../api/openai';
import type { Settings } from '../types';
import { applyNativeCooldowns, ladderFor, noteModelCall, pairCooldownSnapshot, parseKeys, providerNameOf } from './keyPool';
import type { ProbeResult } from './preflight';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { safePublicHttpUrl } from './researchDownloadTools';
import { FileGate, describeSavedApk, parseFacts } from './fileGate';
import {
  addWatcher, describeWatchers, dropWatcherScheduleIfEmpty, ensureWatcherSchedule, isApprovedRefreshUrl, loadWatchers, removeWatcher, runDueWatchers,
} from './webWatchers';

/**
 * Autonomous background web agent: Jarvis silently opens a website in a hidden WebView on the phone, follows
 * redirects, waits out countdowns, clicks through "Get link / Continue" buttons and then returns a key, some
 * text, or a downloaded file. Gemini only decides the next step; the phone does the browsing (native side:
 * android/.../webagent/).
 */

export const WEB_AGENT_TOOL_DEFS: ToolDef[] = [{
  type: 'function',
  function: {
    name: 'autonomous_web_task',
    description:
      'Visit ANY third-party website in the background (the user sees nothing) to finish a web chore: find the right page by itself (menus, the site search box, lists), follow redirects, ' +
      'wait for countdown timers, click buttons like "Get link" / "Continue" / "Download", then fetch a key or text, or ' +
      'download a file (PDF, DOC, APK, ZIP, image). Use it when the user gives a link or site and wants the key/file/data ' +
      'behind it. Takes up to a few minutes. If the user saved a login for the website (Settings -> Web access -> Website logins), the agent signs in by itself; never ask for or repeat a password in chat. If it reports NEEDS USER (captcha, OTP, no saved login), tell the user exactly that. ' +
      'Never claim success unless the result says SUCCESS.',
    parameters: {
      type: 'object',
      properties: {
        start_url: { type: 'string', description: 'Full http(s) URL to start from.' },
        goal: { type: 'string', description: 'What the user wants, in one sentence, e.g. "download the APK" or "get the license key".' },
        target_type: { type: 'string', enum: ['KEY', 'FILE', 'DATA', 'IMAGE', 'AUTO'], description: 'What to fetch. Default AUTO.' },
        max_steps: { type: 'integer', description: 'Step limit 1–30. Default 20. Use more for tasks that need searching through a site.' },
        force: { type: 'boolean', description: 'Fetch again even if this exact link was already downloaded earlier.' },
      },
      required: ['start_url', 'goal'],
    },
  },
}, {
  type: 'function',
  function: {
    name: 'confirm_apk_download',
    description:
      'Downloads an APK that autonomous_web_task found but did NOT download yet. Call it ONLY after the user has seen the file name, ' +
      'exact size and source URL and clearly said yes. Pass the exact source URL from that message. The APK is only saved on the ' +
      'phone, never installed.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'The exact "Source URL" shown in the confirmation message.' },
      },
      required: ['url'],
    },
  },
}, {
  type: 'function',
  function: {
    name: 'watch_website',
    description:
      'Website change watcher. Keeps an eye on a page (e.g. UPSC / MPSC notice pages) and alerts the user by notification and Telegram ' +
      'when its text or its PDF/document links change. action: add (needs url), list, remove (url or label), check_now. ' +
      'Optional refresh_goal re-runs the web agent on a change (e.g. to renew an expiring key) but ONLY works for URLs the user approved in Settings.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['add', 'list', 'remove', 'check_now'] },
        url: { type: 'string', description: 'Page to watch (add) or the watched url / label (remove).' },
        label: { type: 'string', description: 'Short name, e.g. "UPSC notices".' },
        interval_minutes: { type: 'integer', description: 'How often to check, minimum 30. Default 360 (6 hours).' },
        refresh_goal: { type: 'string', description: 'Optional: what the web agent should fetch again when the page changes.' },
        refresh_target: { type: 'string', enum: ['KEY', 'FILE', 'DATA', 'IMAGE', 'AUTO'] },
      },
      required: ['action'],
    },
  },
}];

export const WEB_AGENT_TOOL_NAMES = new Set(['autonomous_web_task', 'confirm_apk_download', 'watch_website']);
export const webAgentLabel = (args: any) =>
  args?.action ? 'Checking the website watchers' : args?.start_url ? `Browsing ${hostOf(String(args.start_url))} in the background` : `Downloading the confirmed APK from ${hostOf(String(args?.url ?? ''))}`;

function hostOf(url: string): string {
  try { return new URL(url).hostname; } catch { return 'website'; }
}

/** Same Gemini keys the Live voice session uses: the saved Gemini key first, then the extra ones. */
export function geminiKeysOf(s: Settings): string[] {
  const primary = s.providerKeys?.Gemini || (providerNameOf(s.baseUrl) === 'Gemini' ? s.apiKey : '');
  return [...new Set([primary, ...parseKeys(s.extraKeys?.Gemini)].filter(Boolean))] as string[];
}

export const webAgentToolsEnabled = (s: Settings): boolean =>
  Platform.OS === 'android' && !!(NativeModules as any).AmitWebAgent && !!s.webRead && geminiKeysOf(s).length > 0;

export interface WebAgentArgs { startUrl: string; goal: string; targetType: string; maxSteps: number }

const TARGETS = ['KEY', 'FILE', 'DATA', 'IMAGE', 'AUTO'];

export function parseWebAgentArgs(args: any): WebAgentArgs {
  const startUrl = String(args?.start_url ?? '').trim();
  const goal = String(args?.goal ?? '').trim();
  if (!goal) throw new Error('Please say what to get from the website.');
  if (!safePublicHttpUrl(startUrl)) throw new Error('Please give a full public http(s) website address.');
  const t = String(args?.target_type ?? 'AUTO').toUpperCase();
  const maxSteps = Math.max(1, Math.min(30, Math.floor(Number(args?.max_steps) || 20)));
  return { startUrl, goal, targetType: TARGETS.includes(t) ? t : 'AUTO', maxSteps };
}

/** Full-detail policy: results are not squeezed; these caps only guard against absurdly large pages. */
const MAX_DATA_CHARS = 30000;
const MAX_NOTE_CHARS = 2000;

/** Turns the native JSON result into text the model reads and speaks from. */
export function formatWebAgentResult(raw: string): ExecuteResult {
  let r: any;
  try { r = JSON.parse(raw); } catch { return { content: 'FAILED: the web agent returned an unreadable result.' }; }
  const cut = (x: unknown, n = MAX_DATA_CHARS) => String(x ?? '').slice(0, n);
  if (r.status === 'success') {
    const data = r.dataOrPath ? String(r.dataOrPath) : '';
    const isPath = data.startsWith('/');
    return {
      content: `SUCCESS: ${cut(r.summary, MAX_NOTE_CHARS)}` +
        (data ? (isPath ? `\nFile saved on the phone at: ${data}` : `\nResult: ${cut(data)}`) : '') +
        `\nFinal page: ${cut(r.finalUrl, 200)}`,
    };
  }
  if (r.status === 'needs_apk_confirmation') {
    return {
      content: 'NEEDS CONFIRMATION: an APK was found but it has NOT been downloaded yet. Jarvis always asks before it downloads an APK.\n' +
        `File name: ${cut(r.fileName, 200)}\nExact size: ${cut(r.sizeText || `${r.sizeBytes} bytes`, 100)}\nSource URL: ${cut(r.sourceUrl, 500)}\n` +
        'Tell the user these three details (file name, exact size, source URL) and ask whether to download it. ' +
        'If the user says yes, call confirm_apk_download with url = the exact Source URL above. If no, stop. Do not say it was downloaded or installed.',
    };
  }
  if (r.status === 'needs_user_input') {
    return { content: `NEEDS USER: ${cut(r.reason, 300)}\nThe task stopped on: ${cut(r.currentUrl, 200)}\nTell the user this plainly; it did NOT succeed. If it is a login problem, tell the user they can save the site's login once in Settings -> Web access -> Website logins (never ask them to type a password into the chat). (If a verification screen was shown and the user already completed it, the task continued by itself; this message means it was cancelled, timed out or needs more than a tap.)` };
  }
  return { content: `FAILED: ${cut(r.error ?? 'unknown error', 600)}` };
}

/** The app features a finished web task is handed to. Injectable so tests need no native/Telegram/Gemini. */
export interface WebAgentHooks {
  /** Starts the app's existing document-summary job for a downloaded PDF; returns a line for the model, or '' if not available. */
  startPdfSummary(settings: Settings, path: string, name: string): Promise<string>;
  /** Sends [text] to the user's Telegram (Saved Messages) if Telegram is connected and enabled; true when sent. */
  notifyTelegram(settings: Settings, text: string): Promise<boolean>;
  /** Speaks the handoff line when a CAPTCHA / login pauses the task. Optional: the notification is the guaranteed alert. */
  announceHandoff?(settings: Settings, line: string): void;
  /** Sovereign Module 5: header recon BEFORE any WebView exists. Optional so tests / other callers can stub or skip it. Never throws. */
  probe?(url: string): Promise<ProbeResult>;
}

export const defaultWebAgentHooks: WebAgentHooks = {
  async probe(url) {
    const { probeUrl } = require('./preflight');
    const n = (NativeModules as any).AmitWebAgent;
    const gate = new FileGate({
      kv: { get: (k: string) => AsyncStorage.getItem(k), set: (k: string, v: string) => AsyncStorage.setItem(k, v) },
      inspect: async (path: string, withHash: boolean) => parseFacts(await n.inspectFile(path, withHash)),
    });
    return probeUrl(url, {
      timeoutMs: 6000,
      knownUrl: n?.inspectFile ? (u: string) => gate.knownUrl(u) : undefined,
      log: (l: string) => { try { console.log(l); } catch { /* ignore */ } },
    });
  },
  async startPdfSummary(settings, path, name) {
    const { startSummary, docSumToolsEnabled } = require('./docsum/runtime');   // lazy: heavy modules
    if (!docSumToolsEnabled(settings)) return '';
    const job = await startSummary(settings, { uri: `file://${encodeURI(path)}`, name, mime: 'application/pdf' }, { mode: 'upsc' });
    return `The PDF was sent to the app's PDF summary (UPSC notes mode): job ${job.id}. Call document_summary_status to fetch the summary.`;
  },
  announceHandoff(_settings, line) {
    try { require('./speech').speakAloud(line); } catch { /* the notification still tells the user */ }
  },
  async notifyTelegram(settings, text) {
    if (!settings.toolsTelegram || !settings.telegramAllowSend) return false;
    const { telegramLooksConnected, sendText } = require('./telegram');
    if (!telegramLooksConnected()) return false;
    await sendText('me', text.slice(0, 4000));
    return true;
  },
};

/** Spoken when the task pauses for a CAPTCHA / login (native also posts a notification that opens the overlay). */
export const HANDOFF_VOICE_LINE = 'Sir, verification aa gaya hai, tap karke complete karein';

/** Listens for the native handoff event while a task runs; returns the unsubscribe function. Never throws. */
export function listenForHandoff(settings: Settings, hooks: WebAgentHooks): () => void {
  try {
    const sub = (DeviceEventEmitter as any)?.addListener?.('AmitWebAgentHandoff', (raw: any) => {
      let line = HANDOFF_VOICE_LINE;
      try { const o = typeof raw === 'string' ? JSON.parse(raw) : raw; if (o?.voice) line = String(o.voice); } catch { /* default line */ }
      try { hooks.announceHandoff?.(settings, line); } catch { /* optional */ }
    });
    return () => { try { sub?.remove?.(); } catch { /* ignore */ } };
  } catch { return () => {}; }
}

const baseName = (path: string) => path.split('/').pop()!.replace(/^\d{10,}_/, '');

/**
 * After a verified result: a downloaded PDF goes straight into the existing PDF summary pipeline, and the
 * important outcomes (a downloaded file, an APK waiting for confirmation) are also sent to Telegram if enabled.
 * Never throws: a hook problem must not turn a good result into a failure. Returns extra lines for the model.
 */
export async function runWebAgentHooks(raw: string, settings: Settings, hooks: WebAgentHooks = defaultWebAgentHooks): Promise<string> {
  let r: any;
  try { r = JSON.parse(raw); } catch { return ''; }
  const lines: string[] = [];
  const tell = async (text: string) => { try { await hooks.notifyTelegram(settings, text); } catch { /* optional */ } };

  if (r.status === 'success' && !r.duplicate && typeof r.dataOrPath === 'string' && r.dataOrPath.startsWith('/')) {
    const name = baseName(r.dataOrPath);
    if (/\.pdf$/i.test(name)) {
      try {
        const line = await hooks.startPdfSummary(settings, r.dataOrPath, name);
        if (line) lines.push(line);
      } catch (e: any) { lines.push(`The PDF summary could not start: ${e?.message ?? e}`); }
    }
    await tell(`Jarvis downloaded a file\nName: ${name}\nFrom: ${r.finalUrl}\nSaved on the phone: ${r.dataOrPath}`);
  } else if (r.status === 'needs_apk_confirmation') {
    await tell(`APK found but NOT downloaded yet, your confirmation is needed\nFile name: ${r.fileName}\nExact size: ${r.sizeText}\nSource URL: ${r.sourceUrl}`);
  }
  return lines.join('\n');
}

/**
 * Debug trigger: typing `/webagent <url> <what to get>` in chat runs the agent directly, without a chat model.
 * Optional first word FILE|KEY|DATA|IMAGE|AUTO after the url sets the target type. Returns null for any other text.
 * Watch the steps with: adb logcat -s JarvisWebAgent
 */
export function parseWebAgentDebugCommand(text: string): { start_url: string; goal: string; target_type: string } | null {
  const m = /^\/webagent\s+(https?:\/\/\S+)\s*(.*)$/is.exec(text.trim());
  if (!m) return null;
  let goal = m[2].trim();
  let target = 'AUTO';
  const t = /^(FILE|KEY|DATA|IMAGE|AUTO)\b\s*/i.exec(goal);
  if (t) { target = t[1].toUpperCase(); goal = goal.slice(t[0].length).trim(); }
  return { start_url: m[1], goal: goal || 'find what this page offers (a key, a file or the main data) and return it', target_type: target };
}

/** watch_website: add / list / remove / check_now. Needs no native module (plain fetch + SHA-256), runs from the hourly scheduler job. */
export async function executeWatcherTool(args: any, settings: Settings): Promise<ExecuteResult> {
  const action = String(args?.action ?? '').toLowerCase();
  if (action === 'list') return { content: describeWatchers(await loadWatchers()) };
  if (action === 'add') {
    const url = String(args?.url ?? '').trim();
    const w = await addWatcher({ url, label: args?.label, intervalMin: args?.interval_minutes, refreshGoal: args?.refresh_goal, refreshTarget: args?.refresh_target });
    await ensureWatcherSchedule();
    const first = await runDueWatchers(settings, { force: true });      // records the baseline right away
    const refreshNote = w.refreshGoal
      ? (isApprovedRefreshUrl(settings, w.url) ? ' Auto-refresh is ON for this URL.' : ' Auto-refresh is OFF: add this URL under Settings → Web agent → approved auto-refresh URLs.')
      : '';
    return { content: `Now watching ${w.label} (${w.url}), checked every ${w.intervalMin} minutes. Baseline saved; you will be alerted by notification${settings.toolsTelegram ? ' and Telegram' : ''} on a change.${refreshNote}\n${first.summary}` };
  }
  if (action === 'remove') {
    const gone = await removeWatcher(String(args?.url ?? args?.label ?? ''));
    await dropWatcherScheduleIfEmpty();
    return { content: gone ? `Stopped watching ${gone.label}.` : 'No watched website matched that url or label.' };
  }
  if (action === 'check_now') {
    const r = await runDueWatchers(settings, { force: true });
    return { content: r.checked ? `Checked ${r.checked} site(s): ${r.changed} changed, ${r.errors} failed.\n${r.summary}` : 'No websites are being watched.' };
  }
  throw new Error('watch_website needs action: add, list, remove or check_now.');
}

export async function executeWebAgentTool(args: any, settings: Settings, nativeOverride?: any, hooks?: WebAgentHooks, toolName = 'autonomous_web_task'): Promise<ExecuteResult> {
  if (toolName === 'watch_website') return executeWatcherTool(args, settings);
  const native = nativeOverride ?? (NativeModules as any).AmitWebAgent;
  if (Platform.OS !== 'android' || !native) throw new Error('The web agent is available only in the Android app.');

  // The user said yes to the APK confirmation: now (and only now) the file is downloaded. It is saved, never installed.
  if (toolName === 'confirm_apk_download') {
    const url = String(args?.url ?? '').trim();
    if (!safePublicHttpUrl(url)) throw new Error('Please give the exact Source URL from the APK confirmation.');
    const rawApk: string = await native.downloadApprovedApk(url, '');
    const outApk = formatWebAgentResult(rawApk);
    const extraApk = await runWebAgentHooks(rawApk, settings, hooks).catch(() => '');
    // Module 5: the saved file is hashed (SHA-256) and size-checked; the model must read all four facts out. Never installed.
    let hashNote = '';
    const savedPath = /File saved on the phone at: (.*)/.exec(outApk.content)?.[1]?.trim();
    if (savedPath && typeof native.inspectFile === 'function') {
      try {
        const facts = parseFacts(await native.inspectFile(savedPath, true));
        hashNote = describeSavedApk({ facts, path: savedPath, sourceUrl: url });
        if (facts.exists && facts.ok && facts.sha256) {
          await new FileGate({ kv: { get: k => AsyncStorage.getItem(k), set: (k, v) => AsyncStorage.setItem(k, v) }, inspect: async () => facts })
            .commit({ path: savedPath, sourceUrl: url, facts }).catch(() => {});
        }
        console.log(`[JarvisSovereign] Integrity | apk ${facts.ok ? 'verified' : 'REJECTED'} ${facts.name} ${facts.sizeBytes}B sha256=${facts.sha256.slice(0, 12)}…`);
      } catch { /* the download itself already succeeded; the hash line is a bonus */ }
    }
    const joined = [outApk.content, extraApk, hashNote].filter(Boolean).join('\n');
    return { ...outApk, content: joined };
  }

  const keys = geminiKeysOf(settings);
  if (!keys.length) throw new Error('Gemini API Key नहीं मिली। Settings में Gemini key जोड़ें।');
  const a = parseWebAgentArgs(args);
  const h = hooks ?? defaultWebAgentHooks;

  // Sovereign Module 5: one light HEAD / ranged-GET probe BEFORE the WebView is created (no RAM spent on dead or duplicate links).
  // The mission runtime already probed, so it passes preflight_done. A failing probe never blocks the agent.
  let startUrl = a.startUrl;
  let targetType = a.targetType;
  if (!args?.preflight_done && h.probe) {
    const pre = await h.probe(a.startUrl).catch(() => null);
    if (pre) {
      console.log(`[JarvisSovereign] Recon | web_agent ${pre.status} ${pre.contentType || '-'} ${pre.contentLength}B file=${pre.isFile}${pre.dead ? ' DEAD' : ''}${pre.suspect ? ' SUSPECT' : ''}${pre.duplicateOf ? ' DUPLICATE-URL' : ''}`);
      if (pre.dead) return { content: `FAILED: dead link (HTTP ${pre.status}) at ${pre.finalUrl}. No browser was started. Tell the user the link is gone.` };
      if (pre.duplicateOf?.path && !args?.force) {
        return { content: `SUCCESS: this exact link was already downloaded earlier, so it was not fetched again.\nFile saved on the phone at: ${pre.duplicateOf.path}\nSHA-256: ${pre.duplicateOf.sha256}\nFinal page: ${pre.finalUrl}` };
      }
      if (pre.isFile && targetType === 'AUTO') { targetType = 'FILE'; startUrl = pre.finalUrl || startUrl; }
      if (pre.suspect) a.goal = `${a.goal}\nNote from header recon: ${pre.suspect}. Do not treat this page as the file; look for the real link.`;
    }
  }

  // Chat may be on another provider; only a Gemini model name is passed on, otherwise native uses its default.
  const model = /^gemini/i.test(settings.model) && !/live/i.test(settings.model) ? settings.model : '';
  // Module 3: the user's editable ladder, reordered fastest-reliable-first for 'webagent' from the rolling telemetry, plus the shared per-(key, model) cooldowns.
  const ladder = ladderFor(settings, 'webagent');
  const snapshot = await pairCooldownSnapshot(keys, ladder).catch(() => ({}));
  const stopListening = listenForHandoff(settings, h);
  let raw: string;
  try {
    raw = await native.runTask(startUrl, a.goal, targetType, a.maxSteps, keys, model, ladder, JSON.stringify(snapshot));
  } finally { stopListening(); }
  try { await applyNativeCooldowns(keys, JSON.parse(raw)?.cooldowns); } catch { /* cooldown sync is best effort */ }
  // Module 3: feed the per-model latency / success of this task's Gemini calls into the adaptive router (learning.ts reads the same store).
  try {
    const calls = JSON.parse(raw)?.calls;
    if (Array.isArray(calls)) for (const c of calls.slice(0, 40)) noteModelCall(String(c?.model ?? ''), 'webagent', !!c?.ok, Number(c?.ms) || 0);
  } catch { /* telemetry is optional */ }
  const out = formatWebAgentResult(raw);
  const extra = await runWebAgentHooks(raw, settings, hooks).catch(() => '');
  return extra ? { ...out, content: `${out.content}\n${extra}` } : out;
}
