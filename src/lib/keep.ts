import { Linking, NativeModules } from 'react-native';
import { buildAuthUrl, codeChallenge, parseRedirect, randomString, redirectUriFor } from './gmailCore';
import {
  KEEP_SCOPES,
  KEEP_STATE_PREFIX,
  CreateNoteArgs,
  KeepNote,
  buildNoteBody,
  summarizeNote,
} from './keepCore';

/**
 * Google Keep access (keep scope).
 *
 * Completely separate from Gmail, Drive and Tasks: its own refresh token in its
 * own store key, its own pending sign-in, its own state prefix. Signing in,
 * expiring or disconnecting one service never touches the others. Same Google
 * account and same Client ID are fine; Google issues one token per consent.
 *
 * Note: Google offers the Keep API to Google Workspace accounts. A personal
 * @gmail.com account usually signs in but then gets a permission error.
 */

const native = NativeModules.AmitVoice;
const STORE = 'amitai:google:keep:v1';
const PENDING = 'amitai:google:keep:pending:v1';
const API = 'https://keep.googleapis.com/v1';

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

export const hasKeepStore = () => !!native?.saveJson && !!native?.loadJson;
export function onKeepChange(fn: () => void): () => void {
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

export async function keepStatus(): Promise<{ connected: boolean; email?: string }> {
  const s = await load();
  return { connected: !!s?.refreshToken, email: s?.email };
}
export const keepLooksConnected = () => !!stored?.refreshToken;
export const warmKeep = () => load().then(() => emit());

const form = (o: Record<string, string>) =>
  Object.entries(o)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');

/* ------------------------------- sign-in --------------------------------- */

export async function startKeepSignIn(clientId: string): Promise<void> {
  const id = clientId.trim();
  if (!/^[\w-]+\.apps\.googleusercontent\.com$/.test(id)) {
    throw new Error('That does not look like a Google Client ID (…apps.googleusercontent.com)');
  }
  if (!hasKeepStore()) throw new Error('This build has no secure storage module');
  const verifier = randomString(64);
  const state = KEEP_STATE_PREFIX + randomString(24);
  const pending: Pending = { verifier, state, clientId: id, at: Date.now() };
  await native.saveJson(PENDING, JSON.stringify(pending));
  // No include_granted_scopes: this grant stays its own, separate from Gmail's.
  await Linking.openURL(buildAuthUrl(id, state, codeChallenge(verifier), KEEP_SCOPES));
}

/** Returns null unless the URL is the redirect of a Keep sign-in. */
export async function handleKeepRedirect(
  url: string,
): Promise<{ ok: boolean; message: string } | null> {
  const r = parseRedirect(url);
  if (!r || !r.state || !r.state.startsWith(KEEP_STATE_PREFIX)) return null;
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
      message: r.error === 'access_denied' ? 'Keep sign-in was cancelled' : `Google: ${r.error}`,
    };
  }
  if (!pending || !r.code || r.state !== pending.state) {
    return { ok: false, message: 'Sign-in could not be verified — start again from Settings › Keep' };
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
    if (!res.ok || !j.access_token) throw new Error(j.error_description || j.error || `HTTP ${res.status}`);
    if (!j.refresh_token) {
      throw new Error(
        'Google did not return a refresh token. Remove the app’s Keep access at myaccount.google.com › Security › Third-party access and sign in again.',
      );
    }
    access = { token: j.access_token, exp: Date.now() + (j.expires_in ?? 3600) * 1000 - 60_000 };
    const email: string | undefined = undefined; // the Keep API has no profile endpoint
    const keep = access;
    await save({ refreshToken: j.refresh_token, clientId: pending.clientId, email });
    access = keep;
    return { ok: true, message: 'Keep connected' };
  } catch (e: any) {
    return { ok: false, message: `Keep sign-in failed: ${e?.message ?? e}` };
  }
}

export async function signOutKeep(): Promise<void> {
  const s = await load();
  if (s?.refreshToken) {
    fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(s.refreshToken)}`, {
      method: 'POST',
    }).catch(() => {});
  }
  await save(null);
}

/* ------------------------------ access token ----------------------------- */

const NOT_CONNECTED = 'Google Keep is not connected. Ask the user to connect it in Settings › Keep.';

async function accessToken(force = false): Promise<string> {
  const s = await load();
  if (!s?.refreshToken) throw new Error(NOT_CONNECTED);
  if (!force && access && access.exp > Date.now()) return access.token;
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form({ client_id: s.clientId, refresh_token: s.refreshToken, grant_type: 'refresh_token' }),
  });
  const j: any = await res.json().catch(() => ({}));
  if (!res.ok || !j.access_token) {
    if (j.error === 'invalid_grant') {
      await save(null);
      throw new Error('Keep sign-in expired or was revoked. Ask the user to reconnect in Settings › Keep.');
    }
    throw new Error(`Keep sign-in refresh failed: ${j.error_description || j.error || res.status}`);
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
  if (res.status === 204) return {};
  const j: any = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg: string = j?.error?.message ?? `HTTP ${res.status}`;
    if (res.status === 403 && /not been used|disabled|accessNotConfigured/i.test(msg)) {
      throw new Error('The Google Keep API is not enabled in the user’s Google Cloud project. Enable “Google Keep API” there, then retry.');
    }
    if (res.status === 403 || res.status === 401) {
      throw new Error(
        'Google refused Keep access. The Keep API is only offered to Google Workspace accounts, so a personal @gmail.com account usually cannot use it. Tell the user this; do not retry.',
      );
    }
    if (res.status === 404) throw new Error('Keep: that note was not found.');
    if (res.status === 429) throw new Error('Keep rate limit reached; try again in a minute.');
    throw new Error(`Keep: ${msg}`);
  }
  return j;
}

/* -------------------------------- actions -------------------------------- */

const idOk = (id: string) => {
  const x = id.trim().replace(/^notes\//, '');
  if (!/^[0-9a-zA-Z_-]+$/.test(x)) throw new Error('invalid note id');
  return x;
};

export async function listNotes(a: { max?: number; query?: string; include_trashed?: boolean }): Promise<string> {
  const want = Math.min(Math.max(a.max ?? 20, 1), 50);
  const q = a.query?.trim().toLowerCase();
  const found: KeepNote[] = [];
  let token = '';
  // The API has no text search, so pages are filtered here (bounded to 5 pages).
  for (let page = 0; page < 5 && found.length < want; page++) {
    const j = await api(`/notes?pageSize=100${token ? `&pageToken=${encodeURIComponent(token)}` : ''}`);
    for (const n of (j.notes ?? []) as KeepNote[]) {
      if (n.trashTime && !a.include_trashed) continue;
      if (q) {
        const hay = `${n.title ?? ''}\n${summarizeNote(n, true)}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      found.push(n);
      if (found.length >= want) break;
    }
    token = j.nextPageToken ?? '';
    if (!token) break;
  }
  if (!found.length) return q ? `No notes matched “${a.query}”.` : 'No notes.';
  return found.map(n => summarizeNote(n)).join('\n');
}

export async function getNote(id: string): Promise<KeepNote> {
  return api(`/notes/${idOk(id)}`);
}

export async function createNote(a: CreateNoteArgs): Promise<KeepNote> {
  return api('/notes', { method: 'POST', body: buildNoteBody(a) });
}

export async function deleteNote(id: string): Promise<void> {
  await api(`/notes/${idOk(id)}`, { method: 'DELETE' });
}
