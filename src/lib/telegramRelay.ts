/**
 * Sovereign · Module 6 — Telegram remote relay (pure core, every side effect injected).
 *
 * The user writes a command or a link into their own Telegram "Saved Messages" (only the account owner can write
 * there). The relay turns it into a mission on the SAME unified queue (source 'telegram') and sends the verified
 * result back into that chat. Rules:
 *  - opt-in: nothing runs unless Settings' Telegram intake flag is on and Telegram sending is allowed;
 *  - the first poll only sets a baseline (old messages are never replayed);
 *  - Jarvis' own replies start with the marker below and are never executed;
 *  - a link alone (with optional words) is a mission; commands: /status /cancel /resume /recall /help;
 *  - an APK is never confirmed from Telegram: the reply shows name, size, source and SHA-256 and says to answer in the app.
 */
import { splitForTelegram } from './briefCore';
import type { Checkpoint } from './missionDag';
import { firstUrl } from './missionRuntime';

export const RELAY_KEY = 'amitai:relay:v1';
export const REPLY_MARK = '🤖 Jarvis';
const MAX_COMMANDS_PER_POLL = 3;
const PENDING_TTL_MS = 6 * 3600_000;
const TG_CHUNK = 3800;

export type RelayCommand =
  | { kind: 'mission'; url: string; goal: string }
  | { kind: 'status' } | { kind: 'cancel'; id?: string } | { kind: 'resume'; id?: string }
  | { kind: 'recall'; query: string } | { kind: 'help' };

const PREFIX = /^\s*(?:\/?(?:jarvis|pratham|mission)|प्रथम)\b[\s:,\-–]*/i;

/** Pure: message text -> command, or null (not for us). */
export function parseRelayCommand(text: string): RelayCommand | null {
  const raw = String(text || '').trim();
  if (!raw || raw.startsWith(REPLY_MARK)) return null;
  const slash = /^\/(status|cancel|resume|recall|help)(?:@\w+)?\b\s*(.*)$/i.exec(raw);
  const body = slash ? '' : raw.replace(PREFIX, '');
  const cmd = slash ? slash : /^(status|cancel|resume|recall|help)\b\s*(.*)$/i.exec(body);
  if (cmd) {
    const arg = String(cmd[2] ?? '').trim();
    switch (cmd[1].toLowerCase()) {
      case 'status': return { kind: 'status' };
      case 'cancel': return { kind: 'cancel', id: /^m_\w+$/.test(arg) ? arg : undefined };
      case 'resume': return { kind: 'resume', id: /^m_\w+$/.test(arg) ? arg : undefined };
      case 'recall': return { kind: 'recall', query: arg || 'last' };
      default: return { kind: 'help' };
    }
  }
  const url = firstUrl(body || raw);
  if (!url) return PREFIX.test(raw) && !body.trim() ? { kind: 'help' } : null;
  const goal = (body || raw).replace(url, '').replace(/\s+/g, ' ').replace(/\s*[.,;:!?]+$/, '').trim() || 'fetch this link and tell me what it is';
  return { kind: 'mission', url, goal: goal.slice(0, 300) };
}

export const HELP_TEXT =
  `${REPLY_MARK}: send a link with what to do (e.g. "https://… isse UPSC notes banao") or /status, /cancel, /resume, /recall pichli pdf. ` +
  'An APK is never installed from here: I show its name, size, source and SHA-256 and you confirm in the app.';

export interface RelayState {
  lastId?: number;
  pending: Array<{ missionId: string; replyTo: number; ts: number; url: string }>;
}

export interface RelayDeps {
  kv: { get(k: string): Promise<string | null>; set(k: string, v: string): Promise<void> };
  now(): number;
  enabled(): Promise<boolean>;
  fetchNew(afterId: number | null, limit: number): Promise<Array<{ id: number; text: string; out: boolean; date: number }>>;
  send(text: string): Promise<void>;
  startMission(req: { url: string; goal: string }): { id: string; done: Promise<Checkpoint> };
  loadCheckpoint(id: string): Promise<Checkpoint | null>;
  cancel(id?: string): Promise<string>;
  resume(id?: string): Promise<Checkpoint | null>;
  recall(query: string): Promise<string>;
  status(): Promise<string>;
  format(cp: Checkpoint): string;
  log(line: string): void;
  /** how long one poll waits for a mission to finish before it says "started" (the result is then sent by a later poll). */
  awaitMs?: number;
  dedupe?: (url: string) => Promise<string | null>;
}

export async function loadRelayState(kv: RelayDeps['kv']): Promise<RelayState> {
  try { const v = JSON.parse((await kv.get(RELAY_KEY)) || '{}'); return { lastId: Number.isFinite(v.lastId) ? v.lastId : undefined, pending: Array.isArray(v.pending) ? v.pending : [] }; }
  catch { return { pending: [] }; }
}
const saveRelayState = (kv: RelayDeps['kv'], s: RelayState) => kv.set(RELAY_KEY, JSON.stringify(s));

const terminal = (cp: Checkpoint | null) => !!cp && cp.status !== 'running';

/** What goes back to Telegram: the full result, marked as Jarvis' own, with an APK reminder. */
export function replyFor(cp: Checkpoint, format: (cp: Checkpoint) => string): string {
  const body = format(cp);
  const apk = /NEEDS CONFIRMATION/.test(body) ? '\n\nNot installed. Say yes in the app to download it; nothing is ever installed automatically.' : '';
  return `${REPLY_MARK} · ${cp.status === 'done' ? 'verified result' : cp.status}\n${body}${apk}`;
}

async function sendAll(d: RelayDeps, text: string) {
  for (const part of splitForTelegram(text, TG_CHUNK)) await d.send(part);
}

export interface PollSummary { skipped?: string; ran: number; delivered: number; baseline?: boolean }

/** One poll. Never throws. */
export async function pollRelay(d: RelayDeps): Promise<PollSummary> {
  const sum: PollSummary = { ran: 0, delivered: 0 };
  try {
    if (!(await d.enabled())) return { ...sum, skipped: 'off' };
    const st = await loadRelayState(d.kv);

    // 1) results of missions that were still running at the last poll
    const keep: RelayState['pending'] = [];
    for (const p of st.pending) {
      if (d.now() - p.ts > PENDING_TTL_MS) continue;
      const cp = await d.loadCheckpoint(p.missionId);
      if (terminal(cp)) { await sendAll(d, replyFor(cp!, d.format)); sum.delivered++; d.log(`[JarvisSovereign] Relay | result sent for ${p.missionId} (${cp!.status})`); }
      else keep.push(p);
    }
    st.pending = keep;

    // 2) new commands
    const msgs = await d.fetchNew(st.lastId ?? null, st.lastId == null ? 1 : 20);
    if (st.lastId == null) {                        // first run: baseline only, never replay history
      st.lastId = msgs.length ? Math.max(...msgs.map(m => m.id)) : 0;
      await saveRelayState(d.kv, st);
      d.log(`[JarvisSovereign] Relay | baseline at message ${st.lastId}`);
      return { ...sum, baseline: true };
    }
    let handled = 0;
    for (const m of msgs) {
      if (handled >= MAX_COMMANDS_PER_POLL) break;   // the rest stays unread for the next poll
      st.lastId = m.id;
      const cmd = parseRelayCommand(m.text);
      if (!cmd) { await saveRelayState(d.kv, st); continue; }
      handled++; sum.ran++;
      d.log(`[JarvisSovereign] Relay | command ${cmd.kind} from message ${m.id}`);
      await saveRelayState(d.kv, st);                // saved BEFORE running: a crash never repeats a command
      try {
        if (cmd.kind === 'help') await d.send(HELP_TEXT);
        else if (cmd.kind === 'status') await sendAll(d, `${REPLY_MARK}: ${await d.status()}`);
        else if (cmd.kind === 'cancel') await sendAll(d, `${REPLY_MARK}: ${await d.cancel(cmd.id)}`);
        else if (cmd.kind === 'recall') await sendAll(d, `${REPLY_MARK}: ${await d.recall(cmd.query)}`);
        else if (cmd.kind === 'resume') {
          const cp = await d.resume(cmd.id);
          await sendAll(d, cp ? replyFor(cp, d.format) : `${REPLY_MARK}: there is no interrupted mission to resume.`);
        } else {
          const dup = await d.dedupe?.(cmd.url);
          if (dup) { await sendAll(d, `${REPLY_MARK}: ${dup}`); continue; }
          const { id, done } = d.startMission({ url: cmd.url, goal: cmd.goal });
          const limit = d.awaitMs ?? 90_000;
          let timer: any;
          const first = await Promise.race([done, new Promise<null>(r => { timer = setTimeout(() => r(null), limit); })]);
          clearTimeout(timer);
          if (first) { await sendAll(d, replyFor(first, d.format)); sum.delivered++; }
          else {
            st.pending.push({ missionId: id, replyTo: m.id, ts: d.now(), url: cmd.url });
            await d.send(`${REPLY_MARK}: mission ${id} started for ${cmd.url.slice(0, 120)}. The verified result will be sent here when it is done.`);
          }
        }
      } catch (e: any) {
        try { await d.send(`${REPLY_MARK}: could not run that: ${String(e?.message ?? e).slice(0, 300)}`); } catch { /* chat unreachable */ }
      }
      await saveRelayState(d.kv, st);
    }
    await saveRelayState(d.kv, st);
    return sum;
  } catch (e: any) {
    d.log(`[JarvisSovereign] Relay | poll failed: ${String(e?.message ?? e).slice(0, 200)}`);
    return { ...sum, skipped: 'error' };
  }
}
