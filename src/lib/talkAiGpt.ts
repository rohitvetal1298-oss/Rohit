import AsyncStorage from '@react-native-async-storage/async-storage';
import { NativeModules } from 'react-native';
import {
  beginSession,
  endSession,
  fillFields,
  foregroundApp,
  getAutomationStatus,
  listInputFields,
  openApp,
  screenContent,
  screenText,
  scrollScreen,
  tapElement,
  tapAt,
  typeText,
} from './automation';
import { loadTalkAiFile, saveTalkAiFile, shareTalkAiFile } from './talkAiFile';
import { addTalkAiEvent, loadTalkAiState } from './talkAi';
import { askDirector, directorAvailable } from './talkAiDirector';
import { DirectorDecision, DirectorTurn, withStepPrefix } from './talkAiDirectorCore';
import {
  AutopilotSignal,
  MAX_AUTOPILOT_ROUNDS,
  MAX_CAPTURE_CHARS,
  isCompleteReplyCapture,
  ScreenLine,
  buildAutopilotPrompt,
  buildFollowUpPrompt,
  buildStatusNudgePrompt,
  collapseContainedLines,
  hasChatGptGeneratingControl,
  hashLines,
  isChatGptReplyStable,
  normalizeAccessibleText,
  parseAutopilotSignal,
  pickSendControl,
  pickComposerControl,
  stitchPages,
} from './talkAiResponse';

export const CHATGPT_ANDROID_PACKAGE = 'com.openai.chatgpt';
const LAST_CAPTURE_KEY = 'amitai:talk-ai:gpt:last-capture:v1';
// Working on files can take many minutes; the step-budget rotation makes a long wait safe.
const MAX_WAIT_MS = 20 * 60_000;
const SENT_CONFIRM_MS = 30_000;
const POLL_MS = 1_600;
const STABLE_POLLS = 5;
const MAX_CAPTURE_PAGES = 32;
const MAX_SCROLL_UP = 24;
/** Android's Action Mode session allows 100 actions; rotate well before that. */
const SESSION_STEP_LIMIT = 60;

export interface GptCapture {
  text: string;
  complete: boolean;
  pages: number;
  capturedAt: number;
  prompt: string;
  note?: string;
}

type ScreenData = {
  package?: string;
  digest?: string;
  interactive?: Array<{
    text?: string; description?: string; hint?: string; editable?: boolean; clickable?: boolean;
    enabled?: boolean; view_id?: string; bounds?: { l?: number; t?: number; r?: number; b?: number };
  }>;
};
type TextSnapshot = { pkg: string; lines: ScreenLine[]; hash: string };

const wait = (ms: number): Promise<unknown> => NativeModules.AmitFileShare?.sleep
  ? NativeModules.AmitFileShare.sleep(ms)
  : new Promise(resolve => setTimeout(resolve, ms));
const normalize = normalizeAccessibleText;
const anchorOf = (prompt: string) => normalize(prompt).slice(0, 48);

/* ------------------------------ run control ------------------------------- */

let stopRequested = false;
let stepsInSession = 0;

/** Ask the running ChatGPT task to stop at its next screen read. */
export function requestStopGptRun() { stopRequested = true; }
const checkStop = () => { if (stopRequested) throw new Error('Stopped by you. Nothing further was sent to ChatGPT.'); };

function unwrap<T>(result: any, step: string): T {
  if (!result || result.ok !== true || result.status !== 'success') {
    throw new Error(`${step}: ${result?.message || result?.error_code || 'Android automation did not confirm success.'}`);
  }
  return result.data as T;
}

async function startSession() {
  unwrap(await beginSession(), 'Start Android automation session');
  stepsInSession = 0;
}

/**
 * Android counts every automation call against a 100-step session budget. Polling
 * for a long reply and scrolling through it easily exceeds that, after which every
 * call is refused ("step budget used up"). Count our calls and start a fresh
 * session before the limit instead of failing mid-reply.
 */
async function step<T>(call: () => Promise<T>): Promise<T> {
  checkStop();
  if (stepsInSession >= SESSION_STEP_LIMIT) {
    await endSession();
    await startSession();
  }
  stepsInSession += 1;
  return call();
}

/* ------------------------------ screen reading ----------------------------- */

async function readText(): Promise<TextSnapshot> {
  const data = unwrap<{ package?: string; lines?: Array<{ text?: string; clickable?: boolean; t?: number; b?: number; l?: number }> }>(
    await step(() => screenText()), 'Read ChatGPT screen');
  const raw: ScreenLine[] = (Array.isArray(data.lines) ? data.lines : []).map(line => ({
    text: String(line.text ?? '').trim(), t: Number(line.t ?? 0), b: Number(line.b ?? 0), l: Number(line.l ?? 0), clickable: !!line.clickable,
  }));
  const lines = collapseContainedLines(raw);
  return { pkg: String(data.package ?? ''), lines, hash: hashLines(lines) };
}

async function readControls(): Promise<ScreenData> {
  return unwrap<ScreenData>(await step(() => screenContent(300)), 'Read ChatGPT controls');
}

async function waitForChatGptForeground(timeoutMs = 18_000) {
  const end = Date.now() + timeoutMs;
  let lastPackage = '';
  while (Date.now() < end) {
    const fg = unwrap<any>(await step(() => foregroundApp()), 'Check foreground app');
    lastPackage = String(fg?.package ?? '');
    if (lastPackage === CHATGPT_ANDROID_PACKAGE) return;
    await wait(450);
  }
  throw new Error(`ChatGPT did not become the foreground app (current package: ${lastPackage || 'unknown'}).`);
}

/* --------------------------------- composer -------------------------------- */

const COMPOSER_HINT = /message|ask|prompt|chat|type/i;

/**
 * Put the prompt into the ChatGPT message box.
 *
 * The old code first "tapped" the box, but a tap on a text field never changes the
 * screen, and the native tap tool only reports success after a verified screen
 * change, so focusing always looked like a failure. fill_fields focuses and sets
 * the text of one specific editable by index in a single call.
 */
async function fillComposer(prompt: string): Promise<void> {
  // After a file share ChatGPT needs a while before the message box exists.
  const until = Date.now() + 15_000;
  let listed = await step(() => listInputFields());
  let data: any = listed?.data ?? {};
  let fields: any[] = (Array.isArray(data.fields) ? data.fields : []).filter((f: any) => !f.password);

  if (data.package && data.package !== CHATGPT_ANDROID_PACKAGE) {
    throw new Error('ChatGPT is not the active app. Bring ChatGPT to the foreground and retry.');
  }

  // Some ChatGPT versions expose the composer as a hint-only/clickable node.
  // Use its actual accessibility bounds, then re-query after the keyboard opens.
  if (!fields.length) {
    const controls = await readControls();
    const box = pickComposerControl(controls.interactive ?? []);
    if (box) {
      const b = box.bounds ?? {};
      const hasBounds = Number.isFinite(b.l) && Number.isFinite(b.t) &&
        Number.isFinite(b.r) && Number.isFinite(b.b) &&
        Number(b.r) > Number(b.l) && Number(b.b) > Number(b.t);
      let focused = false;
      if (hasBounds) {
        const result = await step(() => tapAt(
          Math.round((Number(b.l) + Number(b.r)) / 2),
          Math.round((Number(b.t) + Number(b.b)) / 2),
        ));
        focused = result.ok === true;
      }
      if (!focused && (box.text || box.description)) {
        const result = await step(() => tapElement(box.text || undefined, box.description || undefined));
        focused = result.ok === true;
      }

      for (let attempt = 0; attempt < 8 && !fields.length && Date.now() < until; attempt += 1) {
        await wait(450);
        listed = await step(() => listInputFields());
        data = listed?.data ?? {};
        if (data.package && data.package !== CHATGPT_ANDROID_PACKAGE) {
          throw new Error('ChatGPT left the foreground while focusing its message box.');
        }
        fields = (Array.isArray(data.fields) ? data.fields : []).filter((f: any) => !f.password);
      }
    }
  }

  if (!fields.length && Date.now() < until) {
    while (!fields.length && Date.now() < until) {
      await wait(700);
      listed = await step(() => listInputFields());
      data = listed?.data ?? {};
      if (data.package && data.package !== CHATGPT_ANDROID_PACKAGE) {
        throw new Error('ChatGPT is not the active app. Bring ChatGPT to the foreground and retry.');
      }
      fields = (Array.isArray(data.fields) ? data.fields : []).filter((f: any) => !f.password);
    }
  }

  if (!fields.length && listed && !listed.ok && listed.error_code && listed.error_code !== 'no_input_field') {
    throw new Error(`Could not read the ChatGPT screen: ${listed.message || listed.error_code}`);
  }
  if (!fields.length) {
    const controls = await readControls();
    const hints = (controls.interactive ?? [])
      .map((item: any) => String(item.hint || item.text || item.description || '').trim())
      .filter(Boolean).slice(-10);
    throw new Error(
      'ChatGPT message box is still not exposed as an editable field after focusing it. ' +
      'Open a normal chat (not Settings/History), wait for the composer to load, and ensure the Android Accessibility service can read it. ' +
      `Visible labels: ${hints.join(' | ') || 'none'}`,
    );
  }

  const byHint = fields.filter(f => COMPOSER_HINT.test(String(f.hint ?? '')));
  const composer = byHint.length === 1 ? byHint[0]
    : fields.length === 1 ? fields[0]
    : fields.reduce((a, b) => (Number(b.bounds?.t ?? 0) > Number(a.bounds?.t ?? 0) ? b : a));

  const filled = await step(() => fillFields([{ index: Number(composer.index), text: prompt }]));
  if (filled.ok) return;
  if (fields.length === 1) {
    const typed = await step(() => typeText(prompt, false));
    if (typed.ok) return;
    throw new Error(`Could not enter the prompt in ChatGPT: ${typed.message || filled.message}`);
  }
  throw new Error(`Could not enter the prompt in ChatGPT: ${filled.message || 'the message box refused the text'}`);
}

async function tapSend(attempts = 8): Promise<void> {
  let send: { text: string; description: string; bounds?: { l?: number; t?: number; r?: number; b?: number } } | null = null;
  // The Send button only appears (or enables) a moment after text lands in the box.
  for (let attempt = 0; attempt < attempts && !send; attempt += 1) {
    const controls = await readControls();
    if (controls.package && controls.package !== CHATGPT_ANDROID_PACKAGE) throw new Error('ChatGPT left the foreground before Send.');
    send = pickSendControl(controls.interactive ?? []);
    if (!send) await wait(500);
  }
  if (!send) {
    throw new Error('The prompt was entered, but ChatGPT did not expose a clear Send button to Accessibility. It was not submitted, to avoid tapping the wrong control.');
  }
  const sent = await step(() => {
    if (send!.text || send!.description) {
      return tapElement(send!.text || undefined, send!.description || undefined);
    }
    const b = send!.bounds ?? {};
    const validBounds = Number.isFinite(b.l) && Number.isFinite(b.t) &&
      Number.isFinite(b.r) && Number.isFinite(b.b) &&
      Number(b.r) > Number(b.l) && Number(b.b) > Number(b.t);
    if (!validBounds) {
      throw new Error('ChatGPT exposed an unlabeled Send control without usable bounds. The prompt was not submitted.');
    }
    return tapAt(
      Math.round((Number(b.l) + Number(b.r)) / 2),
      Math.round((Number(b.t) + Number(b.b)) / 2),
    );
  });
  // A tap is only reported as success after the native side sees the screen change.
  // The chat can legitimately look unchanged for a moment, so these two codes are
  // verified later by waiting for the prompt to appear in the conversation.
  const unverified = ['no_verified_screen_transition', 'post_action_screen_unreadable'];
  if (!sent.ok && !unverified.includes(String(sent.error_code))) {
    throw new Error(`ChatGPT Send button was not confirmed: ${sent.message || 'tap failed'}`);
  }
}

/* ------------------------------ waiting & capture --------------------------- */

async function waitForResponse(prompt: string, baselineHash: string): Promise<void> {
  const anchor = anchorOf(prompt);
  const startedAt = Date.now();
  const end = startedAt + MAX_WAIT_MS;
  let lastHash = '';
  let stable = 0;
  let sentSeen = false;
  while (Date.now() < end) {
    const screen = await readText();
    if (screen.pkg !== CHATGPT_ANDROID_PACKAGE) {
      throw new Error('ChatGPT left the foreground while waiting for its response.');
    }
    const joined = normalize(screen.lines.map(line => line.text).join(' '));
    // The message box itself is never read, so the prompt can only show up as a sent chat bubble.
    if (anchor.length >= 12 && joined.includes(anchor) && screen.hash !== baselineHash) sentSeen = true;
    if (!sentSeen && Date.now() - startedAt > SENT_CONFIRM_MS) {
      throw new Error('The prompt was typed, but it never appeared in the chat as sent. Check that ChatGPT is on a normal chat screen.');
    }
    const texts = screen.lines.map(line => line.text);
    const generating = hasChatGptGeneratingControl(texts);
    stable = sentSeen && !generating && screen.hash === lastHash ? stable + 1 : 0;
    if (isChatGptReplyStable({
      lines: texts, promptAnchor: anchor, generating,
      digest: screen.hash, previousDigest: lastHash, stablePolls: stable, requiredPolls: STABLE_POLLS,
    })) return;
    lastHash = screen.hash;
    await wait(POLL_MS);
  }
  throw new Error('Timed out waiting for ChatGPT to finish. The reply may still be generating; no incomplete reply was marked complete.');
}

const findAnchorLine = (lines: ScreenLine[], anchor: string): number => {
  for (let i = lines.length - 1; i >= 0; i -= 1) if (normalize(lines[i].text).includes(anchor)) return i;
  return -1;
};

/**
 * Capture the whole current reply through Accessibility text, not a screenshot.
 * It scrolls upward until the sent prompt is visible, then walks downward and
 * stitches visible text pages. If the prompt anchor or bottom cannot be proven,
 * the capture is returned as incomplete rather than silently truncated.
 */
export async function captureCurrentGptResponse(prompt: string): Promise<GptCapture> {
  const anchor = anchorOf(prompt);
  if (anchor.length < 12) throw new Error('Prompt is too short to anchor the correct ChatGPT reply.');

  let current = await readText();
  if (current.pkg !== CHATGPT_ANDROID_PACKAGE) throw new Error('ChatGPT is not in the foreground.');
  let upSteps = 0;
  while (findAnchorLine(current.lines, anchor) < 0 && upSteps < MAX_SCROLL_UP) {
    const moved = await step(() => scrollScreen('up'));
    if (moved.ok !== true) {
      if (moved.error_code === 'no_visible_change' || moved.error_code === 'scroll_refused') break;
      throw new Error(`Could not scroll to the start of the ChatGPT reply: ${moved.message}`);
    }
    await wait(300);
    current = await readText();
    upSteps += 1;
  }

  const anchorIndex = findAnchorLine(current.lines, anchor);
  if (anchorIndex < 0) {
    return {
      text: stitchPages([current.lines]).join('\n').slice(0, MAX_CAPTURE_CHARS),
      complete: false,
      pages: upSteps + 1,
      capturedAt: Date.now(),
      prompt,
      note: 'Could not locate the sent prompt in the accessible chat history; response completeness cannot be verified.',
    };
  }

  const pages: ScreenLine[][] = [current.lines];
  let reachedBottom = false;
  let unchanged = 0;
  while (pages.length < MAX_CAPTURE_PAGES) {
    const before = current.hash;
    const moved = await step(() => scrollScreen('down'));
    if (moved.ok !== true) {
      // Nothing moved or nothing scrollable: the reply already ends on this screen.
      if (moved.error_code === 'no_visible_change' || (moved.error_code === 'scroll_refused' && pages.length === 1)) reachedBottom = true;
      break;
    }
    await wait(300);
    current = await readText();
    if (current.pkg !== CHATGPT_ANDROID_PACKAGE) break;
    pages.push(current.lines);
    if (current.hash === before) unchanged += 1; else unchanged = 0;
    if (unchanged >= 2) { reachedBottom = true; break; }
  }

  const stitchedText = stitchPages(pages, anchorIndex + 1).join('\n').trim();
  const truncated = stitchedText.length > MAX_CAPTURE_CHARS;
  const text = stitchedText.slice(0, MAX_CAPTURE_CHARS);
  const complete = isCompleteReplyCapture({
    textLength: stitchedText.length, reachedBottom, pageCount: pages.length, maxPages: MAX_CAPTURE_PAGES,
  });
  return {
    text,
    complete,
    pages: upSteps + pages.length,
    capturedAt: Date.now(),
    prompt,
    note: complete ? undefined : truncated
      ? `Reply exceeded the ${MAX_CAPTURE_CHARS.toLocaleString()}-character capture limit; saved text is truncated and must not be treated as complete.`
      : 'The accessible scroll did not confirm the bottom of the reply. This capture may be incomplete.',
  };
}

export async function saveLastGptCapture(capture: GptCapture): Promise<void> {
  await AsyncStorage.setItem(LAST_CAPTURE_KEY, JSON.stringify(capture));
}

export async function loadLastGptCapture(): Promise<GptCapture | null> {
  try {
    const raw = await AsyncStorage.getItem(LAST_CAPTURE_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as GptCapture;
    return value && typeof value.text === 'string' ? value : null;
  } catch {
    return null;
  }
}

export async function openChatGptApp(): Promise<void> {
  const status = await getAutomationStatus();
  if (!status?.action_mode || !status.service_connected) {
    throw new Error('Enable AmitAI Action Mode and its Android Accessibility service in Settings before controlling ChatGPT.');
  }
  stopRequested = false;
  await startSession();
  try {
    unwrap(await step(() => openApp(CHATGPT_ANDROID_PACKAGE)), 'Open ChatGPT');
    await waitForChatGptForeground();
    await addTalkAiEvent('ChatGPT app opened and verified in foreground.', 'success');
  } finally {
    await endSession();
  }
}

/** One message to ChatGPT and its full reply. */
export async function sendPromptAndCaptureGpt(promptValue: string): Promise<GptCapture> {
  let prompt = promptValue.trim();
  if (!prompt) throw new Error('Enter a message to send to ChatGPT.');
  if (prompt.length > 7000) throw new Error('The prompt is too long for a single ChatGPT app message (maximum 7,000 characters).');
  const talkState = await loadTalkAiState(true);
  if (!talkState.enabled || talkState.paused) throw new Error('Turn Talk AI Mode on and resume it before sending a GPT task.');
  const status = await getAutomationStatus();
  if (!status?.action_mode || !status.service_connected) {
    throw new Error('Enable AmitAI Action Mode and its Android Accessibility service first.');
  }

  const file = await loadTalkAiFile();
  const attach = file && !file.sent ? file : null;
  if (attach) {
    prompt = `${prompt}\n\nAttached project file: ${attach.name}. Work on this file, and give the updated file back as a download.`;
  }

  await startSession();
  try {
    if (attach) await shareTalkAiFile(attach, CHATGPT_ANDROID_PACKAGE);
    else unwrap(await step(() => openApp(CHATGPT_ANDROID_PACKAGE)), 'Open ChatGPT');
    await waitForChatGptForeground();
    const baseline = await readText();
    await fillComposer(prompt);
    // An attachment keeps Send disabled until the upload finishes, so wait longer.
    await tapSend(attach ? 120 : 8);
    await addTalkAiEvent('Prompt submitted to ChatGPT. Waiting for the complete response.', 'info');
    await waitForResponse(prompt, baseline.hash);
    if (attach) await saveTalkAiFile({ ...attach, sent: true });
    const capture = await captureCurrentGptResponse(prompt);
    await saveLastGptCapture(capture);
    await addTalkAiEvent(
      capture.complete
        ? `Captured ChatGPT response (${capture.pages} screen pages).`
        : `ChatGPT response capture is incomplete: ${capture.note ?? 'bottom not verified'}`,
      capture.complete ? 'success' : 'warning',
    );
    if (!capture.complete) throw new Error(capture.note || 'Could not verify the complete ChatGPT response. The partial capture is saved for review.');
    return capture;
  } finally {
    // Keep ChatGPT in the foreground between autopilot rounds. The dashboard
    // progress is persisted in AsyncStorage and can be viewed after returning.
    await endSession();
  }
}

/* ---------------------------------- autopilot ------------------------------- */

export interface AutopilotRound {
  round: number;
  maxRounds: number;
  capture: GptCapture;
  signal: AutopilotSignal;
  /** What the director decided about the next step (absent when it was unavailable). */
  decision?: DirectorDecision;
}

export interface AutopilotResult {
  rounds: number;
  finished: boolean;
  /** Why it stopped when not finished. */
  reason?: 'round_limit' | 'no_status' | 'needs_user';
  /** Set with reason "needs_user": what the director needs the owner to answer. */
  question?: string;
  lastCapture: GptCapture;
  captures: GptCapture[];
}

/**
 * Let AmitAI hold the whole conversation. After each ChatGPT reply a "director"
 * (the app's own model) reads the full reply, judges what is done and what is
 * missing, and writes the next message itself, or declares the goal finished, or
 * asks the owner a question it cannot answer. If no model is available (or it
 * fails) it falls back to the status line ChatGPT was told to end every reply with.
 * A bounded number of rounds keeps it from looping forever.
 */
export async function runAutopilot(
  taskPrompt: string,
  options: { maxRounds?: number; onRound?: (info: AutopilotRound) => void | Promise<void> } = {},
): Promise<AutopilotResult> {
  stopRequested = false;
  const maxRounds = Math.max(1, Math.min(MAX_AUTOPILOT_ROUNDS, Math.floor(options.maxRounds ?? MAX_AUTOPILOT_ROUNDS)));
  const useDirector = await directorAvailable();
  const captures: GptCapture[] = [];
  const history: DirectorTurn[] = [];
  let prompt = buildAutopilotPrompt(taskPrompt);
  let nudged = false;
  for (let round = 1; round <= maxRounds; round += 1) {
    checkStop();
    const capture = await sendPromptAndCaptureGpt(prompt);
    captures.push(capture);
    history.push({ prompt, reply: capture.text });
    const signal = parseAutopilotSignal(capture.text);

    let decision: DirectorDecision | undefined;
    if (useDirector && round < maxRounds) {
      try {
        decision = await askDirector({ goal: taskPrompt, round, maxRounds, history });
      } catch (e: any) {
        await addTalkAiEvent(`Director unavailable, using ChatGPT's status line: ${String(e?.message || e)}`, 'warning');
      }
    }
    await options.onRound?.({ round, maxRounds, capture, signal, decision });

    if (decision) {
      if (decision.action === 'done') return { rounds: round, finished: true, lastCapture: capture, captures };
      if (decision.action === 'ask_user') {
        return { rounds: round, finished: false, reason: 'needs_user', question: decision.message, lastCapture: capture, captures };
      }
      prompt = withStepPrefix(decision.message, round + 1);
      continue;
    }

    // Fallback: rely on the status line.
    if (signal === 'done') return { rounds: round, finished: true, lastCapture: capture, captures };
    if (signal === 'none') {
      if (nudged) return { rounds: round, finished: false, reason: 'no_status', lastCapture: capture, captures };
      nudged = true;
      prompt = buildStatusNudgePrompt(round + 1);
    } else {
      prompt = buildFollowUpPrompt(round + 1);
    }
  }
  return { rounds: maxRounds, finished: false, reason: 'round_limit', lastCapture: captures[captures.length - 1], captures };
}
