import { Linking, NativeModules } from 'react-native';
import {
  GPart,
  OutgoingMail,
  buildAuthUrl,
  buildRawMessage,
  codeChallenge,
  extractBody,
  headerOf,
  parseRedirect,
  randomString,
  redirectUriFor,
  summarizeMessage,
} from './gmailCore';

/**
 * Gmail access for the assistant.
 *
 * How sign-in works (no secret is shipped in the app):
 *   1. The user creates an *Android* OAuth client in their own Google Cloud
 *      project and pastes its Client ID into Settings › Gmail.
 *   2. We open Google's consent page in the browser with PKCE (S256).
 *   3. Google redirects to com.amit.ai:/oauth2redirect, Android hands that to
 *      the app, and we swap the code for a refresh token.
 *
 * Only the refresh token is kept, in the same private on-device store the key
 * pool uses. It is not part of Settings, so it is never in a backup export and
 * never in the chat history.
 *
 * Scopes: gmail.readonly + gmail.compose. The tool can read, draft and send;
 * it cannot delete mail, relabel it or change any Gmail setting.
 */

const native = NativeModules.AmitVoice;
const STORE = 'amitai:gmail:v1';
const PENDING = 'amitai:gmail:pending:v1';
const API = 'https://gmail.googleapis.com/gmail/v1/users/me';

interface Stored {
  refreshToken: string;
  clientId: string;
  email?: string;
}
interface Pending {
  verifier: string;
  state: string;
  clientId: string;
  at: number;
}

let stored: Stored | null = null;
let loaded = false;
let access: { token: string; exp: number } | null = null;
const listeners = new Set<() => void>();

export const hasGmailStore = () => !!native?.saveJson && !!native?.loadJson;

export function onGmailChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
const emit = () => listeners.forEach(f => f());

async function load(): Promise<Stored | null> {
  if (loaded) return stored;
  loaded = true;
  try {
    const raw = await native?.loadJson?.(STORE);
    if (raw) stored = JSON.parse(raw);
  } catch {}
  return stored;
}
async function save(s: Stored | null): Promise<void> {
  stored = s;
  access = null;
  try {
    await native?.saveJson?.(STORE, s ? JSON.stringify(s) : '');
  } catch {}
  emit();
}

export async function gmailStatus(): Promise<{ connected: boolean; email?: string }> {
  const s = await load();
  return { connected: !!s?.refreshToken, email: s?.email };
}

/** Cheap synchronous check used when deciding whether to advertise the tools. */
export const gmailLooksConnected = () => !!stored?.refreshToken;
/** Prime the cache at startup so the check above is accurate. */
export const warmGmail = () => load().then(() => emit());

/* ------------------------------- sign-in --------------------------------- */

export async function startGmailSignIn(clientId: string): Promise<void> {
  const id = clientId.trim();
  if (!/^[\w-]+\.apps\.googleusercontent\.com$/.test(id)) {
    throw new Error('That does not look like a Google Client ID (…apps.googleusercontent.com)');
  }
  if (!hasGmailStore()) throw new Error('This build has no secure storage module');
  const verifier = randomString(64);
  const state = randomString(24);
  const pending: Pending = { verifier, state, clientId: id, at: Date.now() };
  await native.saveJson(PENDING, JSON.stringify(pending));
  await Linking.openURL(buildAuthUrl(id, state, codeChallenge(verifier)));
}

/**
 * Called with every incoming deep link. Returns a message for the UI when the
 * URL was the Google redirect, or null when it was something else (so other
 * deep-link handlers are not disturbed).
 */
export async function handleGmailRedirect(
  url: string,
): Promise<{ ok: boolean; message: string } | null> {
  const r = parseRedirect(url);
  if (!r) return null;
  // Other Google services (Calendar …) share this redirect address but tag their
  // state with their own prefix; leave those untouched so each sign-in stays separate.
  if (r.state && r.state.includes('~svc~')) return null;
  let pending: Pending | null = null;
  try {
    const raw = await native?.loadJson?.(PENDING);
    if (raw) pending = JSON.parse(raw);
  } catch {}
  try {
    await native?.saveJson?.(PENDING, '');
  } catch {}

  if (r.error) {
    return {
      ok: false,
      message: r.error === 'access_denied' ? 'Gmail sign-in was cancelled' : `Google: ${r.error}`,
    };
  }
  if (!pending || !r.code || !r.state || r.state !== pending.state) {
    return { ok: false, message: 'Sign-in could not be verified — start again from Settings › Gmail' };
  }
  if (Date.now() - pending.at > 15 * 60_000) {
    return { ok: false, message: 'Sign-in took too long — start again' };
  }

  try {
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form({
        client_id: pending.clientId,
        code: r.code,
        code_verifier: pending.verifier,
        grant_type: 'authorization_code',
        redirect_uri: redirectUriFor(),
      }),
    });
    const j: any = await res.json().catch(() => ({}));
    if (!res.ok || !j.access_token) {
      throw new Error(j.error_description || j.error || `HTTP ${res.status}`);
    }
    if (!j.refresh_token) {
      throw new Error(
        'Google did not return a refresh token. Remove प्रथम at myaccount.google.com › Security › Third-party access and sign in again.',
      );
    }
    access = { token: j.access_token, exp: Date.now() + (j.expires_in ?? 3600) * 1000 - 60_000 };
    let email: string | undefined;
    try {
      const p = await (
        await fetch(`${API}/profile`, { headers: { Authorization: `Bearer ${j.access_token}` } })
      ).json();
      email = p?.emailAddress;
    } catch {}
    const keep = access;
    await save({ refreshToken: j.refresh_token, clientId: pending.clientId, email });
    access = keep;
    return { ok: true, message: email ? `Gmail connected: ${email}` : 'Gmail connected' };
  } catch (e: any) {
    return { ok: false, message: `Gmail sign-in failed: ${e?.message ?? e}` };
  }
}

export async function signOutGmail(): Promise<void> {
  const s = await load();
  if (s?.refreshToken) {
    // best effort: tell Google to forget this grant
    fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(s.refreshToken)}`, {
      method: 'POST',
    }).catch(() => {});
  }
  await save(null);
}

const form = (o: Record<string, string>) =>
  Object.entries(o)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');

/* ------------------------------ access token ----------------------------- */

const NOT_CONNECTED = 'Gmail is not connected. Ask the user to connect it in Settings › Gmail.';

async function accessToken(force = false): Promise<string> {
  const s = await load();
  if (!s?.refreshToken) throw new Error(NOT_CONNECTED);
  if (!force && access && access.exp > Date.now()) return access.token;

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form({
      client_id: s.clientId,
      refresh_token: s.refreshToken,
      grant_type: 'refresh_token',
    }),
  });
  const j: any = await res.json().catch(() => ({}));
  if (!res.ok || !j.access_token) {
    if (j.error === 'invalid_grant') {
      await save(null);
      throw new Error(
        'Gmail sign-in expired or was revoked. Ask the user to reconnect in Settings › Gmail. (If the Google project is in “Testing” mode, sign-in lasts only 7 days.)',
      );
    }
    throw new Error(`Gmail sign-in refresh failed: ${j.error_description || j.error || res.status}`);
  }
  access = { token: j.access_token, exp: Date.now() + (j.expires_in ?? 3600) * 1000 - 60_000 };
  return access.token;
}

async function api(path: string, init: { method?: string; body?: any } = {}): Promise<any> {
  const call = async (token: string) =>
    fetch(`${API}${path}`, {
      method: init.method ?? 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: init.body ? JSON.stringify(init.body) : undefined,
    });

  let res = await call(await accessToken());
  if (res.status === 401) res = await call(await accessToken(true));
  const j: any = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg: string = j?.error?.message ?? `HTTP ${res.status}`;
    if (res.status === 403 && /not been used|disabled|accessNotConfigured/i.test(msg)) {
      throw new Error(
        'The Gmail API is not enabled in the user’s Google Cloud project. Enable “Gmail API” there, then retry.',
      );
    }
    if (res.status === 403 && /insufficient/i.test(msg)) {
      throw new Error('Gmail permission is missing. Ask the user to reconnect Gmail in Settings.');
    }
    if (res.status === 429) throw new Error('Gmail rate limit reached; try again in a minute.');
    throw new Error(`Gmail: ${msg}`);
  }
  return j;
}

/* -------------------------------- actions -------------------------------- */

export async function searchMail(query: string, max = 8): Promise<string> {
  const q = query.trim();
  const list = await api(
    `/messages?maxResults=${Math.min(Math.max(max, 1), 15)}${q ? `&q=${encodeURIComponent(q)}` : ''}`,
  );
  const ids: string[] = (list.messages ?? []).map((m: any) => m.id);
  if (!ids.length) return q ? `No Gmail messages matched “${q}”.` : 'The inbox is empty.';
  const msgs = await Promise.all(
    ids.map(id =>
      api(
        `/messages/${id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`,
      ).catch(() => null),
    ),
  );
  return msgs
    .filter(Boolean)
    .map(m => summarizeMessage(m))
    .join('\n');
}

export interface ReadMail {
  text: string;
  from: string;
  subject: string;
  date: string;
  attachments: string[];
}

export async function readMail(id: string, maxChars = 6000): Promise<ReadMail> {
  if (!/^[0-9a-zA-Z]+$/.test(id)) throw new Error('invalid message id');
  const m = await api(`/messages/${id}?format=full`);
  const { text, attachments } = extractBody(m.payload as GPart);
  return {
    text: text.length > maxChars ? `${text.slice(0, maxChars)}\n…[truncated]` : text,
    from: headerOf(m.payload, 'From'),
    subject: headerOf(m.payload, 'Subject') || '(no subject)',
    date: headerOf(m.payload, 'Date'),
    attachments,
  };
}

/** When replying: threadId + the headers Gmail needs to keep the thread together. */
async function replyContext(messageId: string) {
  const m = await api(
    `/messages/${messageId}?format=metadata&metadataHeaders=Message-ID&metadataHeaders=Message-Id&metadataHeaders=References&metadataHeaders=From&metadataHeaders=Reply-To&metadataHeaders=Subject`,
  );
  const mid = headerOf(m.payload, 'Message-ID') || headerOf(m.payload, 'Message-Id');
  const refs = headerOf(m.payload, 'References');
  return {
    threadId: m.threadId as string,
    inReplyTo: mid,
    references: [refs, mid].filter(Boolean).join(' '),
    replyTo: headerOf(m.payload, 'Reply-To') || headerOf(m.payload, 'From'),
    subject: headerOf(m.payload, 'Subject'),
  };
}

export interface ComposeArgs {
  to?: string;
  cc?: string;
  bcc?: string;
  subject?: string;
  body: string;
  reply_to_message_id?: string;
}

/** Resolve a model request into a finished message (and the thread it joins). */
export async function prepareMail(a: ComposeArgs): Promise<{ mail: OutgoingMail; threadId?: string }> {
  let threadId: string | undefined;
  let to = (a.to ?? '').trim();
  let subject = (a.subject ?? '').trim();
  let inReplyTo: string | undefined;
  let references: string | undefined;
  if (a.reply_to_message_id) {
    if (!/^[0-9a-zA-Z]+$/.test(a.reply_to_message_id)) throw new Error('invalid message id');
    const ctx = await replyContext(a.reply_to_message_id);
    threadId = ctx.threadId;
    inReplyTo = ctx.inReplyTo || undefined;
    references = ctx.references || undefined;
    if (!to) to = ctx.replyTo;
    if (!subject) subject = /^re:/i.test(ctx.subject) ? ctx.subject : `Re: ${ctx.subject}`;
  }
  if (!to) throw new Error('an email needs a recipient (to)');
  if (!subject) throw new Error('an email needs a subject');
  const body = (a.body ?? '').trim();
  if (!body) throw new Error('an email needs a body');
  const mail: OutgoingMail = { to, cc: a.cc, bcc: a.bcc, subject, body, inReplyTo, references };
  buildRawMessage(mail); // validates addresses now, before anything is shown or sent
  return { mail, threadId };
}

export async function createDraft(mail: OutgoingMail, threadId?: string): Promise<string> {
  const d = await api('/drafts', {
    method: 'POST',
    body: { message: { raw: buildRawMessage(mail), ...(threadId ? { threadId } : {}) } },
  });
  return d.id as string;
}

export async function sendMail(mail: OutgoingMail, threadId?: string): Promise<string> {
  const r = await api('/messages/send', {
    method: 'POST',
    body: { raw: buildRawMessage(mail), ...(threadId ? { threadId } : {}) },
  });
  return r.id as string;
}
