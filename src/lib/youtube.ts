import { Linking, NativeModules } from 'react-native';
import { buildAuthUrl, codeChallenge, parseRedirect, randomString, redirectUriFor } from './gmailCore';
import { YOUTUBE_SCOPES, YOUTUBE_STATE_PREFIX, isYouTubeState } from './youtubeCore';
export { YOUTUBE_SCOPES, YOUTUBE_STATE_PREFIX } from './youtubeCore';

/** YouTube credentials are isolated from every other Google service. */
const native = NativeModules.AmitVoice;
const STORE = 'amitai:google:youtube:v1';
const PENDING = 'amitai:google:youtube:pending:v1';
const API_KEY_STORE = 'amitai:google:youtube:api-key:v1';

interface Stored { refreshToken: string; clientId: string; }
interface Pending { verifier: string; state: string; clientId: string; at: number; }
let stored: Stored | null = null;
let loaded = false;
let apiKey: string | null = null;
let apiKeyLoaded = false;
let access: { token: string; exp: number } | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach(fn => fn());
const form = (o: Record<string, string>) => Object.entries(o).map(([k,v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');
export const hasYouTubeStore = () => !!native?.saveJson && !!native?.loadJson;
export const hasYouTubeApiKey = () => !!apiKey;
export const hasYouTubeOAuth = () => !!stored?.refreshToken;
export const onYouTubeChange = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };

async function loadOAuth(): Promise<Stored | null> {
  if (loaded) return stored;
  loaded = true;
  try { const raw = await native?.loadJson?.(STORE); if (raw) stored = JSON.parse(raw); } catch { stored = null; }
  return stored;
}
async function saveOAuth(value: Stored | null): Promise<void> {
  stored = value; access = null;
  await native?.saveJson?.(STORE, value ? JSON.stringify(value) : '');
  emit();
}
async function loadApiKey(): Promise<string | null> {
  if (apiKeyLoaded) return apiKey;
  apiKeyLoaded = true;
  try { const raw = await native?.loadJson?.(API_KEY_STORE); if (raw) apiKey = JSON.parse(raw)?.apiKey ?? null; } catch { apiKey = null; }
  return apiKey;
}
export async function youtubeStatus(): Promise<{ oauthConnected: boolean; apiKeySaved: boolean }> {
  const [s, k] = await Promise.all([loadOAuth(), loadApiKey()]);
  return { oauthConnected: !!s?.refreshToken, apiKeySaved: !!k };
}
export const warmYouTube = () => Promise.all([loadOAuth(), loadApiKey()]).then(emit);
export async function saveYouTubeApiKey(value: string): Promise<void> {
  const key = value.trim();
  if (!/^AIza[\w-]{20,}$/.test(key)) throw new Error('That does not look like a Google API key (starts with AIza…).');
  if (!hasYouTubeStore()) throw new Error('This build has no secure storage module.');
  await native.saveJson(API_KEY_STORE, JSON.stringify({ apiKey: key }));
  apiKey = key; apiKeyLoaded = true; emit();
}
export async function removeYouTubeApiKey(): Promise<void> {
  await native?.saveJson?.(API_KEY_STORE, ''); apiKey = null; apiKeyLoaded = true; emit();
}
export async function startYouTubeSignIn(clientId: string): Promise<void> {
  const id = clientId.trim();
  if (!/^[\w-]+\.apps\.googleusercontent\.com$/.test(id)) throw new Error('Enter a valid Google OAuth Client ID in Settings › Gmail first.');
  if (!hasYouTubeStore()) throw new Error('This build has no secure storage module.');
  const verifier = randomString(64);
  const state = YOUTUBE_STATE_PREFIX + randomString(24);
  const pending: Pending = { verifier, state, clientId: id, at: Date.now() };
  await native.saveJson(PENDING, JSON.stringify(pending));
  // Narrow read-only YouTube scope only. Do not combine grants with other Google services.
  await Linking.openURL(buildAuthUrl(id, state, codeChallenge(verifier), YOUTUBE_SCOPES));
}
export async function handleYouTubeRedirect(url: string): Promise<{ ok: boolean; message: string } | null> {
  const r = parseRedirect(url);
  if (!isYouTubeState(r?.state)) return null;
  let pending: Pending | null = null;
  try { const raw = await native?.loadJson?.(PENDING); if (raw) pending = JSON.parse(raw); } catch { pending = null; }
  await native?.saveJson?.(PENDING, '');
  if (r.error) return { ok: false, message: r.error === 'access_denied' ? 'YouTube sign-in was cancelled.' : `Google YouTube OAuth: ${r.error}` };
  if (!pending || !r.code || r.state !== pending.state) return { ok: false, message: 'YouTube sign-in state could not be verified. Start again in Settings › YouTube.' };
  if (Date.now() - pending.at > 15 * 60_000) return { ok: false, message: 'YouTube sign-in expired. Start again.' };
  try {
    const res = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form({ client_id: pending.clientId, code: r.code, code_verifier: pending.verifier, grant_type: 'authorization_code', redirect_uri: redirectUriFor() }) });
    const j: any = await res.json().catch(() => ({}));
    if (!res.ok || !j.access_token) throw new Error(j.error_description || j.error || `HTTP ${res.status}`);
    if (!j.refresh_token) throw new Error('Google did not return a refresh token. Revoke only प्रथम YouTube access in your Google Account and reconnect.');
    access = { token: j.access_token, exp: Date.now() + (j.expires_in ?? 3600) * 1000 - 60_000 };
    await saveOAuth({ refreshToken: j.refresh_token, clientId: pending.clientId });
    return { ok: true, message: 'YouTube read-only account access connected.' };
  } catch (e: any) { return { ok: false, message: `YouTube sign-in failed: ${e?.message ?? e}` }; }
}
export async function signOutYouTube(): Promise<void> {
  const s = await loadOAuth();
  if (s?.refreshToken) fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(s.refreshToken)}`, { method: 'POST' }).catch(() => {});
  await saveOAuth(null);
}
export async function youtubeAccessToken(): Promise<string> {
  const s = await loadOAuth();
  if (!s?.refreshToken) throw new Error('YouTube account is not connected. Connect it in Settings › YouTube.');
  if (access && access.exp > Date.now()) return access.token;
  const res = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form({ client_id: s.clientId, refresh_token: s.refreshToken, grant_type: 'refresh_token' }) });
  const j: any = await res.json().catch(() => ({}));
  if (!res.ok || !j.access_token) {
    if (j.error === 'invalid_grant') { await saveOAuth(null); throw new Error('YouTube authorization expired or was revoked. Reconnect in Settings › YouTube.'); }
    throw new Error(`YouTube token refresh failed: ${j.error_description || j.error || res.status}`);
  }
  access = { token: j.access_token, exp: Date.now() + (j.expires_in ?? 3600) * 1000 - 60_000 };
  return access.token;
}
/** Public-data API key is deliberately separate from OAuth and never grants channel access. */
export async function youtubePublicSearch(query: string): Promise<any> {
  const key = await loadApiKey();
  if (!key) throw new Error('Save a YouTube Data API key in Settings › YouTube first.');
  const url = `https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&maxResults=5&q=${encodeURIComponent(query)}&key=${encodeURIComponent(key)}`;
  const res = await fetch(url);
  const j: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j?.error?.message || `YouTube API HTTP ${res.status}`);
  return j.items ?? [];
}


/** Read the signed-in channel using the YouTube-only OAuth token. */
export async function youtubeMyChannel(): Promise<any> {
  const token = await youtubeAccessToken();
  const res = await fetch('https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics,contentDetails&mine=true', { headers: { Authorization: `Bearer ${token}` } });
  const j: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j?.error?.message || `YouTube channel API HTTP ${res.status}`);
  const channel = j.items?.[0];
  if (!channel) throw new Error('No YouTube channel was found for this Google account.');
  return channel;
}

/** Read recent uploads from the authenticated channel; never writes to YouTube. */
export async function youtubeMyRecentVideos(maxResults = 5): Promise<any[]> {
  const channel = await youtubeMyChannel();
  const uploads = channel?.contentDetails?.relatedPlaylists?.uploads;
  if (!uploads) return [];
  const token = await youtubeAccessToken();
  const count = Math.max(1, Math.min(10, Math.floor(maxResults) || 5));
  const url = `https://www.googleapis.com/youtube/v3/playlistItems?part=snippet,contentDetails&playlistId=${encodeURIComponent(uploads)}&maxResults=${count}`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  const j: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j?.error?.message || `YouTube uploads API HTTP ${res.status}`);
  return j.items ?? [];
}
