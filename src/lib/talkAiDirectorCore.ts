import { AUTOPILOT_CONTINUE, AUTOPILOT_DONE } from './talkAiResponse';

/** What the director decided after reading ChatGPT's latest reply. */
export interface DirectorDecision {
  action: 'send' | 'done' | 'ask_user';
  /** send: the next message for ChatGPT. ask_user: the question for the person. */
  message: string;
  reason: string;
}

export interface DirectorTurn { prompt: string; reply: string }

export const DIRECTOR_SYSTEM =
  'You are the project director of an automated assistant. The assistant is holding a conversation with ChatGPT ' +
  'to get a project finished. After every ChatGPT reply you read it carefully and decide the next move. ' +
  'ChatGPT works DIRECTLY on the owner\'s project files and reports what it did; it does not paste code into the chat. ' +
  'So you judge progress from its reports (files changed, tests run, errors, what it says is left), not from code in the reply. ' +
  'You never do the work yourself; you steer ChatGPT. Answer with ONE JSON object and nothing else.';

const clip = (text: string, max: number) =>
  text.length <= max ? text : `${text.slice(0, Math.floor(max / 2))}\n…[middle omitted]…\n${text.slice(-Math.floor(max / 2))}`;

export function buildDirectorPrompt(input: {
  goal: string; round: number; maxRounds: number; history: DirectorTurn[]; nextStep: number; replyLimit?: number;
}): string {
  const { goal, round, maxRounds, history } = input;
  const earlier = history.slice(0, -1).map((turn, i) =>
    `#${i + 1} sent: ${clip(turn.prompt, 300)}\n#${i + 1} ChatGPT said (excerpt): ${clip(turn.reply, 500)}`).join('\n\n');
  const last = history[history.length - 1];
  return [
    `PROJECT GOAL (from the owner):\n${clip(goal, 2500)}`,
    `ROUND: ${round} of at most ${maxRounds}.`,
    earlier ? `EARLIER ROUNDS:\n${earlier}` : 'EARLIER ROUNDS: none yet.',
    `LATEST MESSAGE WE SENT:\n${clip(last.prompt, 1200)}`,
    `LATEST CHATGPT REPLY (read all of it):\n${clip(last.reply, input.replyLimit ?? 48000)}`,
    [
      'Decide the next move:',
      '- "done": ONLY when the reports show the whole goal is actually implemented in the files (changes made and checked), not a plan, a promise or work still left. If it has not yet verified its work (run/test/review), send a message asking it to do that before you say done.',
      '- "send": the next message to ChatGPT. Make it specific to what you just read: name the exact gap, bug, missing part, unfinished file or next module, and tell it to make that change in the files. If it reported an error or failing test, tell it to fix that first. Never ask it to paste code into the chat. Do not repeat an earlier message. Do not ask ChatGPT to confirm or summarise. Keep it under 1500 characters and write it in the same language the owner used for the goal.',
      '- "ask_user": ONLY if progress is impossible without a fact or choice that only the owner can give. "message" is then the question for the owner.',
      `Lines such as ${AUTOPILOT_DONE} / ${AUTOPILOT_CONTINUE} are a technical status line, not evidence of completion; judge the content.`,
      `Round ${round} of ${maxRounds}: if little can still be added, prefer "done" over padding.`,
      'Reply with exactly: {"action":"send|done|ask_user","message":"...","reason":"one short sentence"}',
    ].join('\n'),
  ].join('\n\n');
}

/** Tolerates code fences and chatter around the JSON; returns null when unusable. */
export function parseDirectorDecision(raw: string): DirectorDecision | null {
  const text = String(raw ?? '');
  const start = text.indexOf('{');
  if (start < 0) return null;
  for (let end = text.lastIndexOf('}'); end > start; end = text.lastIndexOf('}', end - 1)) {
    try {
      const value = JSON.parse(text.slice(start, end + 1));
      const action = String(value?.action ?? '').toLowerCase().trim();
      const message = String(value?.message ?? '').trim();
      const reason = String(value?.reason ?? '').trim().slice(0, 240);
      if (action === 'done') return { action: 'done', message: '', reason };
      if ((action === 'send' || action === 'ask_user') && message.length >= 5) {
        return { action, message: message.slice(0, action === 'send' ? 3000 : 600), reason } as DirectorDecision;
      }
      return null;
    } catch { /* try a shorter slice */ }
  }
  return null;
}

/**
 * Every message gets a "Step N:" prefix so its first 48 characters are unique in the
 * chat history; the reply capture finds the right reply by that anchor.
 */
export const withStepPrefix = (message: string, step: number) =>
  /^step\s+\d+\s*:/i.test(message.trim()) ? message.trim() : `Step ${step}: ${message.trim()}`;
