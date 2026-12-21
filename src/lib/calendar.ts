import { Linking, NativeModules } from 'react-native';
import { buildAuthUrl, codeChallenge, parseRedirect, randomString, redirectUriFor } from './gmailCore';
import {
  CALENDAR_SCOPES,
  CAL_STATE_PREFIX,
  CalEvent,
  EventArgs,
  buildEventBody,
  summarizeEvent,
} from './calendarCore';

/**
 * Google Calendar access (full calendar scope).
 *
 * Completely separate from Gmail: its own refresh token in its own store key,
 * its own pending sign-in, its own state prefix. Signing in, expiring or
 * disconnecting one service never touches the other. Same Google account and
 * same Client ID are fine; Google issues one token per consent.
 */

const native = NativeModules.AmitVoice;
const STORE = 'amitai:google:calendar:v1';
const PENDING = 'amitai:google:calendar:pending:v1';
const API = 'https://www.googleapis.com/calendar/v3';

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

export const hasCalendarStore = () => !!native?.saveJson && !!native?.loadJson;
export function onCalendarChange(fn: () => void): () => void {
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

export async function calendarStatus(): Promise<{ connected: boolean; email?: string }> {
  const s = await load();
  return { connected: !!s?.refreshToken, email: s?.email };
}
export const calendarLooksConnected = () => !!stored?.refreshToken;
export const warmCalendar = () => load().then(() => emit());

const form = (o: Record<string, string>) =>
  Object.entries(o)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');

/* ------------------------------- sign-in --------------------------------- */

export async function startCalendarSignIn(clientId: string): Promise<void> {
  const id = clientId.trim();
  if (!/^[\w-]+\.apps\.googleusercontent\.com$/.test(id)) {
    throw new Error('That does not look like a Google Client ID (…apps.googleusercontent.com)');
  }
  if (!hasCalendarStore()) throw new Error('This build has no secure storage module');
  const verifier = randomString(64);
  const state = CAL_STATE_PREFIX + randomString(24);
  const pending: Pending = { verifier, state, clientId: id, at: Date.now() };
  await native.saveJson(PENDING, JSON.stringify(pending));
  // No include_granted_scopes: this grant stays its own, separate from Gmail's.
  await Linking.openURL(buildAuthUrl(id, state, codeChallenge(verifier), CALENDAR_SCOPES));
}

/** Returns null unless the URL is the redirect of a Calendar sign-in. */
export async function handleCalendarRedirect(
  url: string,
): Promise<{ ok: boolean; message: string } | null> {
  const r = parseRedirect(url);
  if (!r || !r.state || !r.state.startsWith(CAL_STATE_PREFIX)) return null;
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
      message: r.error === 'access_denied' ? 'Calendar sign-in was cancelled' : `Google: ${r.error}`,
    };
  }
  if (!pending || !r.code || r.state !== pending.state) {
    return { ok: false, message: 'Sign-in could not be verified — start again from Settings › Calendar' };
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
        'Google did not return a refresh token. Remove the app’s Calendar access at myaccount.google.com › Security › Third-party access and sign in again.',
      );
    }
    access = { token: j.access_token, exp: Date.now() + (j.expires_in ?? 3600) * 1000 - 60_000 };
    let email: string | undefined;
    try {
      const p = await (
        await fetch(`${API}/calendars/primary`, { headers: { Authorization: `Bearer ${j.access_token}` } })
      ).json();
      email = p?.id;
    } catch {}
    const keep = access;
    await save({ refreshToken: j.refresh_token, clientId: pending.clientId, email });
    access = keep;
    return { ok: true, message: email ? `Calendar connected: ${email}` : 'Calendar connected' };
  } catch (e: any) {
    return { ok: false, message: `Calendar sign-in failed: ${e?.message ?? e}` };
  }
}

export async function signOutCalendar(): Promise<void> {
  const s = await load();
  if (s?.refreshToken) {
    fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(s.refreshToken)}`, {
      method: 'POST',
    }).catch(() => {});
  }
  await save(null);
}

/* ------------------------------ access token ----------------------------- */

const NOT_CONNECTED = 'Google Calendar is not connected. Ask the user to connect it in Settings › Calendar.';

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
      throw new Error('Calendar sign-in expired or was revoked. Ask the user to reconnect in Settings › Calendar.');
    }
    throw new Error(`Calendar sign-in refresh failed: ${j.error_description || j.error || res.status}`);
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
      throw new Error('The Google Calendar API is not enabled in the user’s Google Cloud project. Enable “Google Calendar API” there, then retry.');
    }
    if (res.status === 403 && /insufficient/i.test(msg)) {
      throw new Error('Calendar permission is missing. Ask the user to reconnect Calendar in Settings.');
    }
    if (res.status === 429) throw new Error('Calendar rate limit reached; try again in a minute.');
    throw new Error(`Calendar: ${msg}`);
  }
  return j;
}

const idOk = (id: string) => {
  if (!/^[0-9a-zA-Z_-]+$/.test(id)) throw new Error('invalid event id');
  return id;
};

/* -------------------------------- actions -------------------------------- */

export async function listCalendars(): Promise<string> {
  const j = await api('/users/me/calendarList?maxResults=50');
  const items: any[] = j.items ?? [];
  if (!items.length) return 'No calendars.';
  return items.map(c => `id:${c.id} · ${c.summary}${c.primary ? ' (primary)' : ''} · ${c.accessRole}`).join('\n');
}

export async function listEvents(a: {
  time_min?: string;
  time_max?: string;
  query?: string;
  max?: number;
  calendar_id?: string;
}): Promise<string> {
  const now = new Date();
  const min = a.time_min ? new Date(a.time_min) : now;
  const max = a.time_max ? new Date(a.time_max) : new Date(min.getTime() + 7 * 86400_000);
  if (isNaN(min.getTime()) || isNaN(max.getTime())) throw new Error('time_min / time_max must be ISO dates');
  const q = [
    `timeMin=${encodeURIComponent(min.toISOString())}`,
    `timeMax=${encodeURIComponent(max.toISOString())}`,
    'singleEvents=true',
    'orderBy=startTime',
    `maxResults=${Math.min(Math.max(a.max ?? 20, 1), 50)}`,
  ];
  if (a.query?.trim()) q.push(`q=${encodeURIComponent(a.query.trim())}`);
  const cal = encodeURIComponent(a.calendar_id?.trim() || 'primary');
  const j = await api(`/calendars/${cal}/events?${q.join('&')}`);
  const items: CalEvent[] = j.items ?? [];
  if (!items.length) return 'No events in that time range.';
  return items.map(summarizeEvent).join('\n');
}

export async function createEvent(a: EventArgs & { calendar_id?: string }): Promise<CalEvent> {
  const body = buildEventBody(a, true);
  const cal = encodeURIComponent(a.calendar_id?.trim() || 'primary');
  return api(`/calendars/${cal}/events`, { method: 'POST', body });
}

export async function updateEvent(id: string, a: EventArgs & { calendar_id?: string }): Promise<CalEvent> {
  const body = buildEventBody(a, false);
  if (!Object.keys(body).length) throw new Error('nothing to change');
  const cal = encodeURIComponent(a.calendar_id?.trim() || 'primary');
  return api(`/calendars/${cal}/events/${idOk(id)}`, { method: 'PATCH', body });
}

export async function getEvent(id: string, calendarId?: string): Promise<CalEvent> {
  return api(`/calendars/${encodeURIComponent(calendarId?.trim() || 'primary')}/events/${idOk(id)}`);
}

export async function deleteEvent(id: string, calendarId?: string): Promise<void> {
  await api(`/calendars/${encodeURIComponent(calendarId?.trim() || 'primary')}/events/${idOk(id)}`, {
    method: 'DELETE',
  });
}
