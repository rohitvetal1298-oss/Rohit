export const normalizeAccessibleText = (value: string) => value.toLowerCase().replace(/\s+/g, ' ').trim();

/** Merge overlapping accessibility pages without repeating recently visible lines. */
export function appendDistinctVisibleLines(target: string[], incoming: string[]): void {
  const page = incoming.map(line => line.trim()).filter(Boolean);
  if (!page.length) return;
  // Remove only a contiguous suffix/prefix overlap between adjacent scroll
  // pages. Do not globally deduplicate: a model may intentionally repeat a
  // heading or sentence later in the same answer.
  const maxOverlap = Math.min(target.length, page.length);
  let overlap = 0;
  for (let size = maxOverlap; size > 0; size -= 1) {
    const suffix = target.slice(-size);
    if (suffix.every((line, index) => line === page[index])) { overlap = size; break; }
  }
  target.push(...page.slice(overlap));
}

/** Buttons/labels ChatGPT shows around a reply. They are chrome, not part of the answer. */
const CHATGPT_CHROME = new Set([
  'copy', 'share', 'read aloud', 'good response', 'bad response', 'regenerate', 'edit',
  'more actions', 'copy code', 'try again', 'switch model', 'chatgpt', 'ask anything',
  'message chatgpt', 'send prompt', 'send message', 'start voice mode', 'voice mode',
  'use voice mode', 'add files and more', 'attach', 'dictate', 'like', 'dislike',
  'chatgpt can make mistakes. check important info.',
]);

export const isChatGptChromeLine = (line: string): boolean => {
  const text = normalizeAccessibleText(line);
  return !text || CHATGPT_CHROME.has(text);
};

export function stripChatGptChrome(lines: string[]): string[] {
  return lines.filter(line => !isChatGptChromeLine(line));
}

/**
 * The Stop button is icon-only: its accessibility label is usually just "Stop"
 * (older builds: "Stop generating" / "Stop streaming"). Match whole labels so a
 * sentence that merely contains the word "stop" never looks like generation.
 */
/** Short in-progress banners such as "Working…", "Editing files…", "Running tests...". */
const WORKING_BANNER = /^(working|thinking|reasoning|running|editing|reading|searching|analy[sz]ing|writing|testing|installing|building)\b[^.!?\n]{0,40}(…|\.\.\.)$/i;

export function hasChatGptGeneratingControl(lines: string[]): boolean {
  return lines.some(line => WORKING_BANNER.test(line.trim())) || lines.some(line => /^(stop|stop generating|stop response|stop streaming|stop answering|stop thinking)$/i
    .test(normalizeAccessibleText(line))) ||
    /stop\s+generating|stop\s+response/i.test(lines.join('\n'));
}

/* ---------------------------- autopilot protocol ---------------------------- */

export const AUTOPILOT_DONE = 'TALKAI_STATUS_DONE';
export const AUTOPILOT_CONTINUE = 'TALKAI_STATUS_CONTINUE';
export const MAX_AUTOPILOT_ROUNDS = 8;
export const MAX_CAPTURE_CHARS = 48_000;

/** A capture is not complete if its text was truncated by the safety size limit. */
export function isCompleteReplyCapture(input: {
  textLength: number; reachedBottom: boolean; pageCount: number; maxPages: number;
}): boolean {
  return input.reachedBottom && input.pageCount < input.maxPages &&
    input.textLength > 0 && input.textLength <= MAX_CAPTURE_CHARS;
}

/** First message of a task: the user's instructions plus a machine-readable status-line rule. */
export function buildAutopilotPrompt(task: string): string {
  return `${task.trim()}\n\n---\nWorking protocol: work through this project step by step. ` +
    `End EVERY reply with one last line containing only ${AUTOPILOT_CONTINUE} if more steps remain, ` +
    `or only ${AUTOPILOT_DONE} if the whole project is finished and nothing more is needed. ` +
    'Work directly on the project files yourself; do not paste code into the chat. ' +
    'In every reply give a short report: which files you changed, what you checked or tested, and what is still left. ' +
    'Do not ask me questions; make sensible assumptions and keep going.';
}

/** Follow-up text is unique per round so the reply can be anchored in the chat history. */
export function buildFollowUpPrompt(round: number): string {
  return `Step ${round}: continue the project from where you stopped. ` +
    `Finish the reply with ${AUTOPILOT_CONTINUE} or ${AUTOPILOT_DONE} on its own last line.`;
}

/** Used once when a reply carried no status line at all. */
export function buildStatusNudgePrompt(round: number): string {
  return `Step ${round}: your last reply had no status line. If the whole project is finished, reply with only ` +
    `${AUTOPILOT_DONE}. Otherwise continue the project and end with ${AUTOPILOT_CONTINUE}.`;
}

export type AutopilotSignal = 'done' | 'continue' | 'none';

/** Looks only at the tail of the reply: the status line is the last thing GPT writes. */
export function parseAutopilotSignal(replyText: string): AutopilotSignal {
  const lines = stripChatGptChrome(replyText.split('\n').map(line => line.trim()).filter(Boolean));
  for (const line of lines.slice(-4).reverse()) {
    if (line.includes(AUTOPILOT_DONE)) return 'done';
    if (line.includes(AUTOPILOT_CONTINUE)) return 'continue';
  }
  return 'none';
}

/**
 * A stable screen alone is not enough: require the submitted prompt and some
 * text after it, and ensure the UI is not exposing a Stop-generating control.
 */
export function isChatGptReplyStable(input: {
  lines: string[];
  promptAnchor: string;
  generating: boolean;
  digest: string;
  previousDigest: string;
  stablePolls: number;
  requiredPolls?: number;
}): boolean {
  const anchor = normalizeAccessibleText(input.promptAnchor);
  const index = input.lines.findIndex(line => normalizeAccessibleText(line).includes(anchor));
  const hasTail = index >= 0 && input.lines.slice(index + 1).some(line => normalizeAccessibleText(line).length > 2 && !isChatGptChromeLine(line));
  const combinedTail = index >= 0
    ? normalizeAccessibleText(input.lines[index]).split(anchor).slice(1).join(anchor).length > 2
    : false;
  return !!anchor && index >= 0 && (hasTail || combinedTail) && !input.generating &&
    !!input.digest && input.digest === input.previousDigest && input.stablePolls >= (input.requiredPolls ?? 3);
}


/* ------------------------------ screen text model --------------------------- */

export interface ScreenLine { text: string; t: number; b: number; l: number; clickable: boolean }

/**
 * Compose containers often merge their children's text, so the same words arrive
 * twice: once as the container and once per child. Keep the container (the
 * complete text) and drop any line that is both a substring of, and geometrically
 * inside, a longer line.
 */
export function collapseContainedLines(lines: ScreenLine[]): ScreenLine[] {
  const seen = new Set<string>();
  const unique = lines.filter(line => {
    const key = `${line.text}|${line.t}|${line.l}|${line.b}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return line.text.trim().length > 0;
  });
  return unique.filter(inner => !unique.some(outer =>
    outer !== inner &&
    outer.text.length > inner.text.length &&
    outer.text.includes(inner.text) &&
    outer.t <= inner.t + 2 && outer.b >= inner.b - 2));
}

/** Cheap, stable fingerprint of what is on screen (full text, not clipped labels). */
export function hashLines(lines: Array<{ text: string }>): string {
  let hash = 5381;
  for (const line of lines) {
    const text = line.text;
    for (let i = 0; i < text.length; i += 1) hash = ((hash * 33) ^ text.charCodeAt(i)) >>> 0;
    hash = ((hash * 33) ^ 10) >>> 0;
  }
  return hash.toString(16);
}

/**
 * Join scroll pages into one reply. Lines that sit at the same screen position on
 * two or more pages are fixed UI (header, composer buttons), not content, so they
 * are removed before the pages are merged.
 */
export function stitchPages(pages: ScreenLine[][], firstPageStart = 0): string[] {
  const keyOf = (line: ScreenLine) => `${normalizeAccessibleText(line.text)}|${Math.round(line.t / 4)}`;
  const counts = new Map<string, number>();
  pages.forEach(page => new Set(page.map(keyOf)).forEach(key => counts.set(key, (counts.get(key) ?? 0) + 1)));
  const fixed = new Set<string>();
  if (pages.length > 1) counts.forEach((count, key) => { if (count >= 2) fixed.add(key); });
  const out: string[] = [];
  pages.forEach((page, index) => {
    const slice = index === 0 ? page.slice(firstPageStart) : page;
    const texts = stripChatGptChrome(slice.filter(line => !fixed.has(keyOf(line))).map(line => line.text.trim()));
    appendDistinctVisibleLines(out, texts);
  });
  return out;
}

/* ------------------------------- send control ------------------------------- */

export interface AccessibleControl {
  text?: string; description?: string; hint?: string; view_id?: string;
  clickable?: boolean; enabled?: boolean; editable?: boolean; password?: boolean;
  bounds?: { l?: number; t?: number; r?: number; b?: number };
}

const SEND_LABEL = /^(send|send message|send prompt|send now)$/;
const COMPOSER_LABEL = /^(ask|message|prompt|chat|write a message|send a message)\b/i;

/** ChatGPT sometimes exposes the composer only through its hint, not text/description. */
export function pickComposerControl(items: AccessibleControl[]): AccessibleControl | null {
  const matches = items.filter(item => {
    if (item.password || item.enabled === false) return false;
    const labels = [item.text, item.hint, item.description]
      .map(value => String(value ?? '').trim()).filter(Boolean);
    return item.editable === true || labels.some(label => COMPOSER_LABEL.test(label));
  });
  if (!matches.length) return null;
  return matches.reduce((a, b) =>
    Number(b.bounds?.t ?? 0) > Number(a.bounds?.t ?? 0) ? b : a);
}

/** The composer's Send button, found by its exact label (or its resource id when unlabeled). */
export function pickSendControl(items: AccessibleControl[]): { text: string; description: string; bounds?: AccessibleControl['bounds'] } | null {
  const matches = items.filter(item => {
    if (item.editable || item.enabled === false) return false;
    const label = normalizeAccessibleText(`${item.text ?? ''}`) || normalizeAccessibleText(`${item.description ?? ''}`);
    if (SEND_LABEL.test(label)) return true;
    const id = String(item.view_id ?? '').split('/').pop()?.toLowerCase() ?? '';
    return !label && /(^|_)send(_|$)/.test(id) && !/resend/.test(id);
  });
  if (!matches.length) return null;
  // The composer sits at the bottom, so prefer the lowest match if several exist.
  const best = matches.reduce((a, b) => ((b.bounds?.t ?? 0) > (a.bounds?.t ?? 0) ? b : a));
  const text = String(best.text ?? '').trim();
  const description = String(best.description ?? '').trim();
  // A resource id identifies the node but is not a visible label. It cannot be
  // passed to tapElement(), which matches text/contentDescription only. Preserve
  // the verified bounds so the caller can tap the exact icon-only control.
  return { text, description, bounds: best.bounds };
}
