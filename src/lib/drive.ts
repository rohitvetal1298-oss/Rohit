import { Linking, NativeModules } from 'react-native';
import { buildAuthUrl, codeChallenge, parseRedirect, randomString, redirectUriFor } from './gmailCore';
import {
  DRIVE_SCOPES,
  DRIVE_STATE_PREFIX,
  DriveFile,
  FILE_FIELDS,
  escapeQ,
  exportMimeFor,
  isTextMime,
  summarizeFile,
} from './driveCore';

/**
 * Google Drive access (full drive scope).
 *
 * Completely separate from Gmail: its own refresh token in its own store key,
 * its own pending sign-in, its own state prefix. Signing in, expiring or
 * disconnecting one service never touches the other. Same Google account and
 * same Client ID are fine; Google issues one token per consent.
 */

const native = NativeModules.AmitVoice;
const STORE = 'amitai:google:drive:v1';
const PENDING = 'amitai:google:drive:pending:v1';
const API = 'https://www.googleapis.com/drive/v3';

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

export const hasDriveStore = () => !!native?.saveJson && !!native?.loadJson;
export function onDriveChange(fn: () => void): () => void {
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

export async function driveStatus(): Promise<{ connected: boolean; email?: string }> {
  const s = await load();
  return { connected: !!s?.refreshToken, email: s?.email };
}
export const driveLooksConnected = () => !!stored?.refreshToken;
export const warmDrive = () => load().then(() => emit());

const form = (o: Record<string, string>) =>
  Object.entries(o)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');

/* ------------------------------- sign-in --------------------------------- */

export async function startDriveSignIn(clientId: string): Promise<void> {
  const id = clientId.trim();
  if (!/^[\w-]+\.apps\.googleusercontent\.com$/.test(id)) {
    throw new Error('That does not look like a Google Client ID (…apps.googleusercontent.com)');
  }
  if (!hasDriveStore()) throw new Error('This build has no secure storage module');
  const verifier = randomString(64);
  const state = DRIVE_STATE_PREFIX + randomString(24);
  const pending: Pending = { verifier, state, clientId: id, at: Date.now() };
  await native.saveJson(PENDING, JSON.stringify(pending));
  // No include_granted_scopes: this grant stays its own, separate from Gmail's.
  await Linking.openURL(buildAuthUrl(id, state, codeChallenge(verifier), DRIVE_SCOPES));
}

/** Returns null unless the URL is the redirect of a Drive sign-in. */
export async function handleDriveRedirect(
  url: string,
): Promise<{ ok: boolean; message: string } | null> {
  const r = parseRedirect(url);
  if (!r || !r.state || !r.state.startsWith(DRIVE_STATE_PREFIX)) return null;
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
      message: r.error === 'access_denied' ? 'Drive sign-in was cancelled' : `Google: ${r.error}`,
    };
  }
  if (!pending || !r.code || r.state !== pending.state) {
    return { ok: false, message: 'Sign-in could not be verified — start again from Settings › Drive' };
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
        'Google did not return a refresh token. Remove the app’s Drive access at myaccount.google.com › Security › Third-party access and sign in again.',
      );
    }
    access = { token: j.access_token, exp: Date.now() + (j.expires_in ?? 3600) * 1000 - 60_000 };
    let email: string | undefined;
    try {
      const p = await (
        await fetch(`${API}/about?fields=user(emailAddress)`, { headers: { Authorization: `Bearer ${j.access_token}` } })
      ).json();
      email = p?.user?.emailAddress;
    } catch {}
    const keep = access;
    await save({ refreshToken: j.refresh_token, clientId: pending.clientId, email });
    access = keep;
    return { ok: true, message: email ? `Drive connected: ${email}` : 'Drive connected' };
  } catch (e: any) {
    return { ok: false, message: `Drive sign-in failed: ${e?.message ?? e}` };
  }
}

export async function signOutDrive(): Promise<void> {
  const s = await load();
  if (s?.refreshToken) {
    fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(s.refreshToken)}`, {
      method: 'POST',
    }).catch(() => {});
  }
  await save(null);
}

/* ------------------------------ access token ----------------------------- */

const NOT_CONNECTED = 'Google Drive is not connected. Ask the user to connect it in Settings › Drive.';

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
      throw new Error('Drive sign-in expired or was revoked. Ask the user to reconnect in Settings › Drive.');
    }
    throw new Error(`Drive sign-in refresh failed: ${j.error_description || j.error || res.status}`);
  }
  access = { token: j.access_token, exp: Date.now() + (j.expires_in ?? 3600) * 1000 - 60_000 };
  return access.token;
}

async function api(
  path: string,
  init: { method?: string; body?: any; raw?: boolean; text?: string; blob?: { data: any; type: string }; base?: string } = {},
): Promise<any> {
  const call = async (token: string) =>
    fetch(`${init.base ?? API}${path}`, {
      method: init.method ?? 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...(init.text !== undefined ? { 'Content-Type': 'text/plain; charset=UTF-8' } : {}),
        ...(init.blob ? { 'Content-Type': init.blob.type } : {}),
      },
      body: init.blob
        ? init.blob.data
        : init.text !== undefined ? init.text : init.body ? JSON.stringify(init.body) : undefined,
    });
  let res = await call(await accessToken());
  if (res.status === 401) res = await call(await accessToken(true));
  if (res.status === 204) return {};
  if (init.raw && res.ok) return res.text();
  const j: any = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg: string = j?.error?.message ?? `HTTP ${res.status}`;
    if (res.status === 403 && /not been used|disabled|accessNotConfigured/i.test(msg)) {
      throw new Error('The Google Drive API is not enabled in the user’s Google Cloud project. Enable “Google Drive API” there, then retry.');
    }
    if (res.status === 403 && /insufficient/i.test(msg)) {
      throw new Error('Drive permission is missing. Ask the user to reconnect Drive in Settings.');
    }
    if (res.status === 429) throw new Error('Drive rate limit reached; try again in a minute.');
    throw new Error(`Drive: ${msg}`);
  }
  return j;
}

/* -------------------------------- actions -------------------------------- */

const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const idOk = (id: string) => {
  if (!/^[0-9a-zA-Z_-]+$/.test(id)) throw new Error('invalid file id');
  return id;
};
const FIELDS = encodeURIComponent(FILE_FIELDS);

export async function searchFiles(query: string, max = 15): Promise<string> {
  // plain words → name/content search; a query using Drive syntax (contains, =, in) is passed as is
  const raw = query.trim();
  const syntax = /\b(contains|in parents|mimeType|trashed|modifiedTime|=)\b/.test(raw);
  const q = !raw ? 'trashed = false' : syntax ? raw : `fullText contains '${escapeQ(raw)}' and trashed = false`;
  const j = await api(
    `/files?q=${encodeURIComponent(q)}&pageSize=${Math.min(Math.max(max, 1), 30)}&orderBy=modifiedTime desc&fields=files(${FIELDS})`,
  );
  const files: DriveFile[] = j.files ?? [];
  if (!files.length) return raw ? `No Drive files matched “${raw}”.` : 'Drive is empty.';
  return files.map(summarizeFile).join('\n');
}

/** Raw file list for a Drive query (used by the Drive-backed notes). */
export async function listFilesRaw(q: string, max = 30): Promise<DriveFile[]> {
  const j = await api(
    `/files?q=${encodeURIComponent(q)}&pageSize=${Math.min(Math.max(max, 1), 100)}&orderBy=modifiedTime desc&fields=files(${FIELDS})`,
  );
  return j.files ?? [];
}

export async function getMeta(id: string): Promise<DriveFile> {
  return api(`/files/${idOk(id)}?fields=${FIELDS}`);
}

export async function readFile(id: string, maxChars = 6000): Promise<{ meta: DriveFile; text: string }> {
  const meta = await getMeta(id);
  const mime = meta.mimeType ?? '';
  let text: string;
  const exp = exportMimeFor(mime);
  if (exp) text = await api(`/files/${idOk(id)}/export?mimeType=${encodeURIComponent(exp)}`, { raw: true });
  else if (isTextMime(mime) || /\.(txt|md|csv|json|html?)$/i.test(meta.name ?? '')) {
    text = await api(`/files/${idOk(id)}?alt=media`, { raw: true });
  } else throw new Error(`“${meta.name}” is a ${mime || 'binary'} file; only text, Docs, Sheets and Slides can be read.`);
  return { meta, text: text.length > maxChars ? `${text.slice(0, maxChars)}\n…[truncated]` : text };
}

export async function createFolder(name: string, parent?: string): Promise<DriveFile> {
  return api(`/files?fields=${FIELDS}`, {
    method: 'POST',
    body: { name, mimeType: 'application/vnd.google-apps.folder', ...(parent ? { parents: [idOk(parent)] } : {}) },
  });
}

/** New text file (UTF-8). Two calls: create the entry, then upload the content. */
export async function createTextFile(name: string, content: string, parent?: string): Promise<DriveFile> {
  const meta: DriveFile = await api(`/files?fields=${FIELDS}`, {
    method: 'POST',
    body: { name, mimeType: 'text/plain', ...(parent ? { parents: [idOk(parent)] } : {}) },
  });
  return api(`/files/${meta.id}?uploadType=media&fields=${FIELDS}`, { method: 'PATCH', text: content, base: UPLOAD });
}

/** Replace the text of a plain-text file. Google Docs/Sheets are not rewritten here. */
export async function overwriteTextFile(id: string, content: string): Promise<DriveFile> {
  const meta = await getMeta(id);
  if (meta.mimeType?.startsWith('application/vnd.google-apps.')) {
    throw new Error('That is a Google Doc/Sheet/Slide; only plain-text files can be rewritten. Offer to create a new text file instead.');
  }
  return api(`/files/${idOk(id)}?uploadType=media&fields=${FIELDS}`, { method: 'PATCH', text: content, base: UPLOAD });
}

export async function renameOrMove(id: string, a: { name?: string; move_to?: string }): Promise<DriveFile> {
  const cur = await api(`/files/${idOk(id)}?fields=parents`);
  const qs = [`fields=${FIELDS}`];
  if (a.move_to) {
    qs.push(`addParents=${encodeURIComponent(idOk(a.move_to))}`);
    if (cur.parents?.length) qs.push(`removeParents=${encodeURIComponent(cur.parents.join(','))}`);
  }
  return api(`/files/${idOk(id)}?${qs.join('&')}`, { method: 'PATCH', body: a.name ? { name: a.name } : {} });
}

/** Move to Drive trash (recoverable for 30 days). Nothing here deletes permanently. */
export async function trashFile(id: string): Promise<void> {
  await api(`/files/${idOk(id)}`, { method: 'PATCH', body: { trashed: true } });
}

/* ---------------------------- save a web file ---------------------------- */

const MAX_DOWNLOAD_BYTES = 80 * 1024 * 1024;
// Google recommends 256 KiB multiples for resumable chunks. 8 MiB keeps
// memory/network pressure modest on Android while avoiding one huge request.
const RESUMABLE_CHUNK_BYTES = 8 * 1024 * 1024;

async function readBlobPrefix(blob: any, count = 8): Promise<Uint8Array> {
  if (!blob || typeof blob.slice !== 'function') {
    throw new Error('Android could not create a readable download Blob.');
  }
  const part = blob.slice(0, Math.min(count, Number(blob.size) || count));
  if (typeof part.arrayBuffer === 'function') {
    const buffer = await part.arrayBuffer();
    return new Uint8Array(buffer).subarray(0, count);
  }
  if (typeof FileReader === 'undefined') {
    throw new Error('This Android runtime cannot inspect downloaded file bytes (FileReader unavailable).');
  }
  return new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const value = reader.result;
      if (!(value instanceof ArrayBuffer)) {
        reject(new Error('Android returned an unreadable binary result while checking the PDF signature.'));
        return;
      }
      resolve(new Uint8Array(value).subarray(0, count));
    };
    reader.onerror = () => reject(new Error('Android failed to read the downloaded file bytes for PDF verification.'));
    reader.onabort = () => reject(new Error('PDF signature verification was interrupted.'));
    try {
      reader.readAsArrayBuffer(part);
    } catch (error: any) {
      reject(new Error(`PDF signature verification failed: ${error?.message ?? String(error)}`));
    }
  });
}

function ascii(bytes: Uint8Array): string {
  let value = '';
  for (let i = 0; i < bytes.length; i += 1) value += String.fromCharCode(bytes[i]);
  return value;
}

async function responseError(res: any, prefix: string): Promise<Error> {
  let detail = '';
  try {
    const raw = await res.text();
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        detail = parsed?.error?.message || parsed?.error_description || raw.slice(0, 500);
      } catch {
        detail = raw.slice(0, 500);
      }
    }
  } catch {}
  return new Error(`${prefix} (HTTP ${res.status})${detail ? `: ${detail}` : ''}`);
}

async function uploadBlobResumable(
  metadata: Record<string, any>,
  blob: any,
  type: string,
  bytes: number,
): Promise<DriveFile> {
  const begin = async (token: string) => fetch(`${UPLOAD}/files?uploadType=resumable&fields=${FIELDS}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Type': type,
      'X-Upload-Content-Length': String(bytes),
    },
    body: JSON.stringify(metadata),
  });

  let token = await accessToken();
  let init = await begin(token);
  if (init.status === 401) {
    token = await accessToken(true);
    init = await begin(token);
  }
  if (!init.ok) throw await responseError(init, 'Google Drive could not start the resumable upload');
  const sessionUrl = init.headers?.get?.('Location') || init.headers?.get?.('location');
  if (!sessionUrl || !/^https:\/\/www\.googleapis\.com\/upload\/drive\/v3\//i.test(sessionUrl)) {
    throw new Error('Google Drive did not return a valid resumable upload session URL.');
  }

  let offset = 0;
  let uploaded: any = null;
  while (offset < bytes) {
    const endExclusive = Math.min(offset + RESUMABLE_CHUNK_BYTES, bytes);
    const chunk = blob.slice(offset, endExclusive, type);
    const sendChunk = (bearer: string) => fetch(sessionUrl, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${bearer}`,
        'Content-Type': type,
        'Content-Range': `bytes ${offset}-${endExclusive - 1}/${bytes}`,
      },
      body: chunk,
    });

    let res = await sendChunk(token);
    if (res.status === 401) {
      token = await accessToken(true);
      res = await sendChunk(token);
    }
    if (res.status === 308) {
      const range = res.headers?.get?.('Range') || res.headers?.get?.('range') || '';
      const match = /bytes=0-(\d+)/i.exec(range);
      const nextOffset = match ? Number(match[1]) + 1 : 0;
      if (!Number.isFinite(nextOffset) || nextOffset <= offset) {
        throw new Error('Google Drive resumable upload made no progress; the server did not confirm the uploaded byte range.');
      }
      offset = nextOffset;
      continue;
    }
    if (!res.ok) throw await responseError(res, 'Google Drive rejected the PDF upload chunk');
    uploaded = await res.json().catch(() => null);
    offset = endExclusive;
  }

  const id = uploaded?.id;
  if (!id) throw new Error('Google Drive accepted the upload but did not return a file ID, so the save could not be verified.');
  const saved = await getMeta(String(id));
  if (saved.mimeType !== type) {
    throw new Error(`Google Drive upload verification failed: expected ${type}, received ${saved.mimeType || 'unknown MIME type'}.`);
  }
  const savedBytes = Number(saved.size);
  if (!Number.isFinite(savedBytes) || savedBytes !== bytes) {
    throw new Error(`Google Drive upload verification failed: expected ${bytes} bytes, found ${saved.size || 'unknown size'}.`);
  }
  return saved;
}

function nameFromResponse(url: string, res: any, wanted?: string): string {
  const clean = (n: string) => n.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (wanted && clean(wanted)) return clean(wanted);
  const cd: string = res?.headers?.get?.('content-disposition') ?? '';
  const star = /filename\*\s*=\s*(?:UTF-8'')?([^;]+)/i.exec(cd)?.[1];
  const plain = /filename\s*=\s*"?([^";]+)"?/i.exec(cd)?.[1];
  let fromHeader = star ?? plain;
  if (fromHeader) {
    try { fromHeader = decodeURIComponent(fromHeader); } catch {}
    if (clean(fromHeader)) return clean(fromHeader);
  }
  try {
    const last = decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean).pop() ?? '');
    if (clean(last)) return clean(last);
  } catch {}
  return 'download';
}

/**
 * Download the file at `url` and store the exact bytes in Drive. No judgement
 * about the source is made here: whatever link the user gives is fetched as is.
 * The only refusals are technical (not a file, too big, Drive not connected).
 */
export async function saveUrlToDrive(
  url: string,
  opts: { name?: string; folder_id?: string; requirePdf?: boolean } = {},
): Promise<{ file: DriveFile; bytes: number; type: string }> {
  const u = url.trim();
  if (!/^https?:\/\//i.test(u)) throw new Error('give the full link, starting with http:// or https://');
  await accessToken(); // fail early, with a clear message, if Drive is not connected

  let res: any;
  try {
    res = await fetch(u, {
      redirect: 'follow',
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36',
        Accept: 'application/pdf,application/octet-stream,*/*;q=0.8',
      },
    } as any);
  } catch (error: any) {
    throw new Error(`The external website could not be reached: ${error?.message ?? String(error)}`);
  }
  if (!res.ok) throw new Error(`the link answered HTTP ${res.status}, so the file could not be downloaded`);
  if (typeof res.blob !== 'function') {
    throw new Error('This Android networking runtime cannot return a binary Blob; update the download adapter before uploading files.');
  }

  let blob: any;
  try {
    blob = await res.blob();
  } catch (error: any) {
    throw new Error(`The website responded, but Android could not read the downloaded file: ${error?.message ?? String(error)}`);
  }
  const bytes: number = Number(blob?.size) || 0;
  if (!bytes) throw new Error('the link returned an empty file');
  if (bytes > MAX_DOWNLOAD_BYTES) throw new Error(`the file is ${(bytes / 1048576).toFixed(0)} MB; the limit is 80 MB`);

  let type: string = String(blob?.type || res.headers?.get?.('content-type') || '').split(';')[0].trim().toLowerCase();
  const prefix = await readBlobPrefix(blob, 8);
  const head = ascii(prefix);
  const looksPdf = head.startsWith('%PDF');
  const looksHtml = /^\s*</.test(head) || type === 'text/html' || type === 'application/xhtml+xml';
  if (looksHtml) {
    throw new Error('that link returned a web page, login screen or error page instead of a direct file download');
  }
  if (looksPdf) type = 'application/pdf';
  if (!type || type === 'application/octet-stream') type = looksPdf ? 'application/pdf' : 'application/octet-stream';
  if (opts.requirePdf && !looksPdf) {
    throw new Error(`The downloaded file is not a verified PDF (first bytes: ${head || 'unreadable'}); it was not uploaded.`);
  }

  let name = nameFromResponse(u, res, opts.name);
  if (type === 'application/pdf' && !/\.pdf$/i.test(name)) name += '.pdf';
  const metadata = {
    name,
    mimeType: type,
    ...(opts.folder_id ? { parents: [idOk(opts.folder_id)] } : {}),
  };
  const file = await uploadBlobResumable(metadata, blob, type, bytes);
  return { file, bytes, type };
}

