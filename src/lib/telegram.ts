import { NativeModules } from 'react-native';
import {
  TG_MAX,
  TgDialog,
  TgMsg,
  cleanPhone,
  looksLikeApiHash,
  looksLikeApiId,
  nameOf,
  summarizeDialog,
  summarizeMessage,
  resolveGramJsConstructors,
  isDialogCacheReusable,
  isTelegramLoginAttemptCurrent,
  TGF,
  FindResult,
  ForwardOutcome,
  TgFile,
  clampLimits,
  fileFromMessage,
  forwardInBatches,
  parseFloodWait,
  safeFileName,
  scanForPdfs,
} from './telegramCore';

/**
 * Telegram access as the user themself (MTProto, through the GramJS library):
 * the user's own account, all chats, not a bot.
 *
 * Sign-in: phone number → code Telegram sends → (cloud password if set).
 * The api_id / api_hash are the user's own, from my.telegram.org. After sign-in
 * only a session string is kept, in the same private on-device store as the
 * Google tokens. It is never in Settings, a backup export or the chat history.
 *
 * GramJS is loaded lazily (first use), so a problem with the library can never
 * stop the rest of the app from starting.
 *
 * The assistant only reads and, with the user's tap each time, sends. It never
 * deletes, edits, joins, leaves or changes any account setting.
 */

const native = NativeModules.AmitVoice;
const STORE = 'amitai:telegram:v2';

interface Stored {
  apiId: number;
  apiHash: string;
  session: string;
  me?: string;
}

let stored: Stored | null = null;
let loaded = false;
let loading: Promise<Stored | null> | null = null;
let client: any = null;
let clientPromise: Promise<any> | null = null;
let restoringClient: any = null;
let dialogCache: { owner: any; at: number; list: any[] } | null = null;
// Invalidates in-flight restore/connect work when login, logout or cancellation starts.
let clientGeneration = 0;
// Serialize native Keystore writes: concurrent login/logout operations must not
// let an older session overwrite a newer one.
let sessionWriteQueue: Promise<void> = Promise.resolve();

function invalidateClient(): void {
  clientGeneration += 1;
  // Dialog entities are tied to the MTProto authorization/client. Never reuse
  // them after logout, account switch, cancellation, or reconnect invalidation.
  dialogCache = null;
  const active = client;
  const restoring = restoringClient;
  const pendingLogin = pendingLoginClient;
  client = null;
  clientPromise = null;
  restoringClient = null;
  pendingLoginClient = null;
  for (const candidate of new Set([active, restoring, pendingLogin])) {
    if (!candidate || typeof candidate.disconnect !== 'function') continue;
    try { void Promise.resolve(candidate.disconnect()).catch(() => {}); } catch {}
  }
}
const listeners = new Set<() => void>();

export const hasTelegramStore = () => !!native?.saveSecureJson && !!native?.loadSecureJson;
export function onTelegramChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
const emit = () => listeners.forEach(f => f());

async function load(): Promise<Stored | null> {
  if (loaded) return stored;
  if (loading) return loading;
  loading = (async () => {
    if (!native || typeof native.loadSecureJson !== 'function') {
      throw new Error('Telegram encrypted storage is unavailable in this build. Update AmitVoice native module.');
    }
    let raw: string | null = null;
    try {
      raw = await native.loadSecureJson(STORE);
    } catch (secureError) {
      // A first run after upgrade may have only the previous app-private
      // plaintext entry. Migrate it once into Android Keystore encryption.
      if (typeof native.loadJson !== 'function' || typeof native.saveSecureJson !== 'function') {
        throw secureError;
      }
    }
    // The encrypted slot being empty is also a migration case (not an error).
    if (!raw && typeof native.loadJson === 'function' && typeof native.saveSecureJson === 'function') {
      const legacy = await native.loadJson(STORE);
      if (legacy) {
        await native.saveSecureJson(STORE, legacy);
        await native.saveJson(STORE, '');
        raw = legacy;
      }
    }
    if (raw) {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed.session !== 'string' || !parsed.session ||
          !Number.isInteger(parsed.apiId) || typeof parsed.apiHash !== 'string') {
        throw new Error('Saved Telegram session is invalid. Sign in again.');
      }
      stored = parsed as Stored;
    }
    loaded = true;
    return stored;
  })();
  try {
    return await loading;
  } finally {
    loading = null;
  }
}
async function save(s: Stored | null, isCurrent: () => boolean = () => true): Promise<void> {
  if (!native || typeof native.saveSecureJson !== 'function') {
    throw new Error('Telegram encrypted storage is unavailable. Session was not saved; update the Android AmitVoice native module.');
  }
  const operation = sessionWriteQueue.catch(() => {}).then(async () => {
    if (!isCurrent()) throw new Error('Telegram session update was superseded.');
    const previous = stored;
    // Persist first. Never report a successful login while silently losing the session.
    await native.saveSecureJson(STORE, s ? JSON.stringify(s) : '');
    if (!isCurrent()) {
      // A login can be cancelled while the native Keystore call is in flight.
      // Restore the previous value before allowing the next queued write.
      await native.saveSecureJson(STORE, previous ? JSON.stringify(previous) : '');
      throw new Error('Telegram session update was superseded.');
    }
    stored = s;
    loaded = true;
    emit();
  });
  sessionWriteQueue = operation;
  await operation;
}

export async function telegramStatus(): Promise<{ connected: boolean; me?: string }> {
  const s = await load();
  return { connected: !!s?.session, me: s?.me };
}
export const telegramLooksConnected = () => !!stored?.session;
export const warmTelegram = () => load().then(() => emit());

/* ------------------------------- the library ----------------------------- */

function lib() {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const telegramModule = require('telegram');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const sessionsModule = require('telegram/sessions');
    return resolveGramJsConstructors(telegramModule, sessionsModule);
  } catch (e: any) {
    throw new Error(`The Telegram library could not start in this build: ${e?.message ?? e}`);
  }
}

function makeClient(apiId: number, apiHash: string, session: string) {
  const { TelegramClient, StringSession } = lib();
  const ws = (globalThis as any).WebSocket || (globalThis as any).window?.WebSocket;
  if (typeof ws !== 'function') {
    throw new Error('This Android runtime has no WebSocket implementation. Telegram requires WebSocket-TLS; check React Native WebSocket support.');
  }
  const crypto = (globalThis as any).crypto;
  if (!crypto || typeof crypto.getRandomValues !== 'function') {
    throw new Error('Secure random generator is unavailable. Telegram cannot create an MTProto authorization key on this device.');
  }
  const c = new TelegramClient(new StringSession(session), apiId, apiHash, {
    connectionRetries: 5,
    useWSS: true, // React Native has WebSocket-TLS, but no raw TCP sockets.
    deviceModel: 'AmitAI Android',
    // Pass every string GramJS would otherwise read from Node's `os` module.
    systemVersion: 'Android',
    appVersion: '1.0',
    langCode: 'en',
    systemLangCode: 'en',
  });
  if (!c || typeof c.start !== 'function') {
    throw new Error('GramJS client was created, but its start() login method is missing. Check the bundled telegram package version.');
  }
  if (!c.session || typeof c.session.save !== 'function') {
    throw new Error('GramJS session is missing its save() method. Check telegram/sessions bundling.');
  }
  try {
    if (typeof c.setLogLevel === 'function') c.setLogLevel('none');
  } catch {}
  return c;
}



/** Prevent a stalled Android WebSocket/native bridge from leaving the login UI
 * permanently busy. The underlying request is also invalidated by the login
 * attempt token and the catch path disconnects the client.
 */
function withTelegramTimeout<T>(
  promise: Promise<T>,
  label: string,
  timeoutMs = 45_000,
  onTimeout?: () => void,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      // GramJS requests do not expose a reliable AbortSignal. Disconnect the
      // owning client immediately so a timed-out MTProto operation cannot keep
      // using the same authorization transport in the background.
      try { onTimeout?.(); } catch {}
      reject(new Error(`${label} timed out after ${Math.round(timeoutMs / 1000)} seconds. The Telegram connection was closed; retry the operation.`));
    }, timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

const NOT_CONNECTED = 'Telegram is not connected. Ask the user to sign in in Settings › Telegram.';

async function getClient(): Promise<any> {
  const s = await load();
  if (!s?.session) throw new Error(NOT_CONNECTED);
  if (client) return client;

  const generation = clientGeneration;
  let pending = clientPromise;
  if (!pending) {
    pending = (async () => {
      const candidate = makeClient(s.apiId, s.apiHash, s.session);
      restoringClient = candidate;
      try {
        if (!candidate.connected) {
          await withTelegramTimeout(Promise.resolve(candidate.connect()), 'Telegram reconnect', 45_000, () => {
            if (generation === clientGeneration) clientGeneration += 1;
            try { void Promise.resolve(candidate.disconnect?.()).catch(() => {}); } catch {}
          });
        }
        if (generation !== clientGeneration) throw new Error('Telegram connection was superseded. Please retry.');
        if (typeof candidate.checkAuthorization === 'function') {
          const authorized = await withTelegramTimeout(Promise.resolve(candidate.checkAuthorization()), 'Telegram session verification', 45_000, () => {
            if (generation === clientGeneration) clientGeneration += 1;
            try { void Promise.resolve(candidate.disconnect?.()).catch(() => {}); } catch {}
          });
          if (generation !== clientGeneration) throw new Error('Telegram connection was superseded. Please retry.');
          if (!authorized) {
            // Do not let a stale restore clear a newer login's saved session.
            if (generation === clientGeneration) await save(null);
            throw new Error('Telegram session is no longer authorized. Sign in again in Settings › Telegram.');
          }
        }
        if (generation !== clientGeneration) throw new Error('Telegram connection was superseded. Please retry.');
        return candidate;
      } catch (error) {
        // Invalidate this restore so a late native/WebSocket completion cannot
        // publish a client after its timeout or after a newer login began.
        if (generation === clientGeneration) clientGeneration += 1;
        try { await candidate.disconnect?.(); } catch {}
        throw error;
      } finally {
        if (restoringClient === candidate) restoringClient = null;
      }
    })();
    clientPromise = pending;
  }

  try {
    const candidate = await pending;
    if (generation !== clientGeneration) {
      try { await candidate.disconnect?.(); } catch {}
      throw new Error('Telegram connection was superseded. Please retry.');
    }
    client = candidate;
    return candidate;
  } finally {
    if (clientPromise === pending) clientPromise = null;
  }
}

function friendly(e: any, owner?: any): Error {
  const m = String(e?.errorMessage ?? e?.message ?? e);
  if (/AUTH_KEY_UNREGISTERED|SESSION_REVOKED|SESSION_EXPIRED|AUTH_KEY_DUPLICATED/.test(m)) {
    // An old request from a superseded client must never erase a newer login.
    if (!owner || owner === client) {
      invalidateClient();
      void save(null).catch(() => {});
    }
    return new Error('Telegram sign-in was ended (the session was revoked). Ask the user to sign in again in Settings › Telegram.');
  }
  if (/FLOOD_WAIT/.test(m)) {
    const sec = m.match(/(\d+)/)?.[1];
    return new Error(`Telegram says slow down: wait ${sec ?? 'a few'} seconds and retry.`);
  }
  return new Error(`Telegram: ${m}`);
}

/* -------------------------------- sign-in -------------------------------- */

export type LoginStage = 'idle' | 'connecting' | 'need_code' | 'need_password' | 'done' | 'error';
export interface LoginState {
  stage: LoginStage;
  message?: string;
}

let login: LoginState = { stage: 'idle' };
type LoginResolver = { attemptId: number; resolve: (v: string) => void; reject: (e: Error) => void };
let codeResolver: LoginResolver | null = null;
let passResolver: LoginResolver | null = null;
let pendingLoginClient: any = null;
let loginAttemptId = 0;
const loginListeners = new Set<(s: LoginState) => void>();

export const getLoginState = () => login;
export function onLoginState(fn: (s: LoginState) => void): () => void {
  loginListeners.add(fn);
  return () => {
    loginListeners.delete(fn);
  };
}
const setLogin = (s: LoginState) => {
  login = s;
  loginListeners.forEach(f => f(s));
};

/** Starts sign-in using GramJS's documented connect() → sendCode() flow.
 * Keeping the same client instance for code verification is important: Telegram
 * binds phoneCodeHash to the MTProto session that requested it.
 */
export async function startTelegramLogin(apiIdText: string, apiHash: string, phoneText: string): Promise<void> {
  if (login.stage === 'connecting' || login.stage === 'need_code' || login.stage === 'need_password') {
    throw new Error('A sign-in is already in progress');
  }
  if (!looksLikeApiId(apiIdText)) throw new Error('api_id is a number (from my.telegram.org)');
  if (!looksLikeApiHash(apiHash)) throw new Error('api_hash is 32 letters/digits (from my.telegram.org)');
  if (!hasTelegramStore()) throw new Error('This build has no secure storage module');
  const phone = cleanPhone(phoneText);
  const apiId = Number(apiIdText.trim());
  const hash = apiHash.trim().toLowerCase();
  const credentials = { apiId, apiHash: hash };

  invalidateClient();
  const attemptId = ++loginAttemptId;
  const assertAttemptActive = () => {
    if (!isTelegramLoginAttemptCurrent(attemptId, loginAttemptId)) throw new Error('Telegram sign-in cancelled by user');
  };
  const setAttemptLogin = (state: LoginState) => {
    if (isTelegramLoginAttemptCurrent(attemptId, loginAttemptId)) setLogin(state);
  };
  setAttemptLogin({ stage: 'connecting', message: 'Connecting securely to Telegram…' });
  let c: any;
  let sessionToClear: string | null = null;
  let phase = 'loading GramJS';
  try {
    c = makeClient(apiId, hash, '');
    pendingLoginClient = c;

    phase = 'opening Telegram connection';
    if (typeof c.connect !== 'function') throw new Error('GramJS connect() method is unavailable in this build');
    await withTelegramTimeout(Promise.resolve(c.connect()), 'Telegram connection', 45_000, () => {
      if (pendingLoginClient === c) pendingLoginClient = null;
      try { void Promise.resolve(c.disconnect?.()).catch(() => {}); } catch {}
    });
    assertAttemptActive();

    phase = 'requesting Telegram login code';
    if (typeof c.sendCode !== 'function') throw new Error('GramJS sendCode() method is unavailable in this build');
    const sent = await withTelegramTimeout(Promise.resolve(c.sendCode(credentials, phone)), 'Telegram OTP request', 45_000, () => {
      try { void Promise.resolve(c.disconnect?.()).catch(() => {}); } catch {}
    });
    assertAttemptActive();
    const phoneCodeHash = sent?.phoneCodeHash;
    if (typeof phoneCodeHash !== 'string' || !phoneCodeHash) {
      throw new Error('Telegram did not return a phoneCodeHash for this login request');
    }

    const telegramModule = require('telegram');
    const Api = telegramModule?.Api ?? telegramModule?.default?.Api;
    if (typeof Api?.auth?.SignIn !== 'function') {
      throw new Error('GramJS Api.auth.SignIn export is missing from the Android bundle');
    }

    let authorizedUser: any = null;
    while (!authorizedUser) {
      phase = 'waiting for Telegram login code';
      const code = await new Promise<string>((resolve, reject) => {
        codeResolver = { attemptId, resolve, reject };
        setAttemptLogin({
          stage: 'need_code',
          message: sent.isCodeViaApp
            ? 'Telegram sent the code inside the Telegram app. Enter that code here.'
            : 'Telegram sent a login code. Enter it here.',
        });
      });

      try {
        phase = 'verifying Telegram login code';
        const result = await withTelegramTimeout(Promise.resolve(c.invoke(new Api.auth.SignIn({ phoneNumber: phone, phoneCodeHash, phoneCode: code }))), 'Telegram OTP verification', 45_000, () => { try { void Promise.resolve(c.disconnect?.()).catch(() => {}); } catch {} });
        assertAttemptActive();
        if (result?.user) {
          authorizedUser = result.user;
        } else if (result instanceof Api.auth.AuthorizationSignUpRequired || result?.className === 'auth.AuthorizationSignUpRequired') {
          throw new Error('This phone number is not registered with Telegram. Sign up in the official Telegram app first.');
        } else {
          authorizedUser = result;
        }
      } catch (codeError: any) {
        const message = String(codeError?.errorMessage ?? codeError?.message ?? codeError);
        if (/SESSION_PASSWORD_NEEDED/.test(message)) {
          phase = 'waiting for Telegram two-step password';
          const password = await new Promise<string>((resolve, reject) => {
            passResolver = { attemptId, resolve, reject };
            setAttemptLogin({ stage: 'need_password', message: 'Enter your Telegram two-step verification password.' });
          });
          phase = 'verifying Telegram two-step password';
          authorizedUser = await withTelegramTimeout(Promise.resolve(c.signInWithPassword(credentials, {
            password: async () => password,
            onError: async (err: any) => {
              const m = String(err?.errorMessage ?? err?.message ?? err);
              setAttemptLogin({ stage: 'error', message: friendlyLoginError(m) });
              return true;
            },
          })), 'Telegram two-step verification', 45_000, () => { try { void Promise.resolve(c.disconnect?.()).catch(() => {}); } catch {} });
          assertAttemptActive();
        } else if (/PHONE_CODE_INVALID|PHONE_CODE_EMPTY/.test(message)) {
          setAttemptLogin({ stage: 'need_code', message: 'That code was incorrect. Enter the latest Telegram code.' });
        } else {
          throw codeError;
        }
      }
    }

    phase = 'saving Telegram session';
    const session: string = c.session.save();
    sessionToClear = session;
    const u = await withTelegramTimeout(Promise.resolve(c.getMe()), 'Telegram account verification', 45_000, () => { try { void Promise.resolve(c.disconnect?.()).catch(() => {}); } catch {} });
    assertAttemptActive();
    if (!u || (!u.id && !u.username && !u.firstName)) {
      throw new Error('Telegram authorized the request but did not return a valid account profile.');
    }
    const me = [nameOf({ firstName: u.firstName, lastName: u.lastName, username: u.username }), phone].join(' · ');
    // Save the session successfully before publishing a connected state.
    assertAttemptActive();
    await save({ apiId, apiHash: hash, session, me }, () => isTelegramLoginAttemptCurrent(attemptId, loginAttemptId));
    assertAttemptActive();
    client = c;
    pendingLoginClient = null;
    setAttemptLogin({ stage: 'done', message: me ? `Telegram connected: ${me}` : 'Telegram connected' });
  } catch (e: any) {
    const raw = String(e?.errorMessage ?? e?.message ?? e);
    if (!isTelegramLoginAttemptCurrent(attemptId, loginAttemptId) || /sign-in cancelled by user/i.test(raw)) {
      try { if (c?.disconnect) await c.disconnect(); } catch {}
      if (sessionToClear) {
        try { await save(null, () => stored?.session === sessionToClear); } catch {}
      }
      if (pendingLoginClient === c) pendingLoginClient = null;
      if (codeResolver?.attemptId === attemptId) codeResolver = null;
      if (passResolver?.attemptId === attemptId) passResolver = null;
      // A cancelled/older attempt must never mutate the state or resolvers
      // owned by a newer login started after the cancellation.
      if (isTelegramLoginAttemptCurrent(attemptId, loginAttemptId)) setAttemptLogin({ stage: 'idle' });
      return;
    }
    const stack = typeof e?.stack === 'string'
      ? e.stack.split('\n').slice(0, 5).map((line: string) => line.trim().slice(0, 140)).join(' | ')
      : '';
    const diagnostic = `${friendlyLoginError(raw)}\nStage: ${phase}${stack ? `\n${stack}` : ''}`;
    setAttemptLogin({ stage: 'error', message: diagnostic });
    try { if (c?.disconnect) await c.disconnect(); } catch {}
    if (pendingLoginClient === c) pendingLoginClient = null;
    if (codeResolver?.attemptId === attemptId) codeResolver = null;
    if (passResolver?.attemptId === attemptId) passResolver = null;
  }
}

function friendlyLoginError(m: string): string {
  if (/undefined is not a function|is not a function/i.test(m)) {
    return `Android Telegram runtime compatibility error: ${m}. Check WebSocket/crypto shim exports and the bundled GramJS version.`;
  }
  if (/API_ID_INVALID/.test(m)) return 'Telegram rejected the api_id / api_hash. Check them at my.telegram.org.';
  if (/PHONE_NUMBER_INVALID/.test(m)) return 'Telegram says the phone number is invalid.';
  if (/PHONE_NUMBER_BANNED/.test(m)) return 'Telegram says this number is banned.';
  if (/PHONE_PASSWORD_FLOOD|FLOOD/.test(m)) return 'Too many attempts. Wait a while and try again.';
  if (/AUTH_USER_CANCEL/.test(m)) return 'Sign-in stopped.';
  return `Telegram sign-in failed: ${m}`;
}

export function submitTelegramCode(code: string): void {
  const c = code.replace(/\s/g, '');
  if (!/^\d{4,8}$/.test(c)) throw new Error('The code is 5 digits (sometimes 6).');
  if (!codeResolver || codeResolver.attemptId !== loginAttemptId) throw new Error('Not waiting for a code');
  const pending = codeResolver;
  codeResolver = null;
  setLogin({ stage: 'connecting', message: 'Checking the code…' });
  pending.resolve(c);
}

export function submitTelegramPassword(pw: string): void {
  if (!pw) throw new Error('Enter the password');
  if (!passResolver || passResolver.attemptId !== loginAttemptId) throw new Error('Not waiting for a password');
  const pending = passResolver;
  passResolver = null;
  setLogin({ stage: 'connecting', message: 'Checking the password…' });
  pending.resolve(pw);
}

export function cancelTelegramLogin(): void {
  const cancelledAttemptId = loginAttemptId;
  loginAttemptId += 1;
  const cancelled = new Error('Telegram sign-in cancelled by user');
  const pendingCode = codeResolver?.attemptId === cancelledAttemptId ? codeResolver : null;
  const pendingPassword = passResolver?.attemptId === cancelledAttemptId ? passResolver : null;
  if (pendingCode) codeResolver = null;
  if (pendingPassword) passResolver = null;
  pendingCode?.reject(cancelled);
  pendingPassword?.reject(cancelled);
  const c = pendingLoginClient;
  pendingLoginClient = null;
  invalidateClient();
  try { if (c?.disconnect) void Promise.resolve(c.disconnect()).catch(() => {}); } catch {}
  setLogin({ stage: 'idle' });
}

export async function signOutTelegram(): Promise<void> {
  const signOutAttemptId = loginAttemptId;
  try {
    if (stored?.session) {
      // lib() intentionally returns constructors only; Api lives on the
      // top-level GramJS module export.
      const telegramModule = require('telegram');
      const Api = telegramModule?.Api ?? telegramModule?.default?.Api;
      if (typeof Api?.auth?.LogOut !== 'function') {
        throw new Error('GramJS Api.auth.LogOut export is missing; local session will still be cleared.');
      }
      const c = await getClient();
      await withTelegramTimeout(Promise.resolve(c.invoke(new Api.auth.LogOut())), 'Telegram logout', 20_000, () => { try { void Promise.resolve(c.disconnect?.()).catch(() => {}); } catch {} });
      await c.disconnect();
    }
  } finally {
    // A newer login/account switch owns the session now; an older logout must
    // never erase that newly-authenticated session.
    if (signOutAttemptId === loginAttemptId) {
      invalidateClient();
      await save(null);
      setLogin({ stage: 'idle' });
    }
  }
}

/* -------------------------------- actions -------------------------------- */

function assertCurrentClient(c: any): void {
  if (!c || c !== client || !c.connected) {
    throw new Error('Telegram connection changed during this operation. Please retry.');
  }
}

/** Bound every user-facing MTProto operation. A timed-out operation invalidates
 * its owning client so its late completion cannot be used by a later action. */
function withClientTimeout<T>(c: any, promise: Promise<T>, label: string, timeoutMs = 45_000): Promise<T> {
  return withTelegramTimeout(promise, label, timeoutMs, () => {
    if (c === client || c === restoringClient) invalidateClient();
    else {
      try { void Promise.resolve(c?.disconnect?.()).catch(() => {}); } catch {}
    }
  });
}

async function dialogs(c: any, force = false): Promise<any[]> {
  assertCurrentClient(c);
  if (!force && dialogCache && isDialogCacheReusable(dialogCache.owner, c, dialogCache.at, Date.now())) {
    return dialogCache.list;
  }
  const list = await withClientTimeout(c, Promise.resolve(c.getDialogs({ limit: 200 })), 'Telegram chat list');
  assertCurrentClient(c);
  // Do not publish results if this client was replaced while getDialogs ran.
  if (c === client) dialogCache = { owner: c, at: Date.now(), list: Array.from(list) };
  return Array.from(list);
}

export async function listChats(a: { max?: number; only_unread?: boolean; query?: string }): Promise<string> {
  let operationClient: any = null;
  try {
    const c = await getClient();
    operationClient = c;
    let list = (await dialogs(c, true)) as TgDialog[];
    if (a.only_unread) list = list.filter(d => (d.unreadCount ?? 0) > 0);
    const q = a.query?.trim().toLowerCase();
    if (q) list = list.filter(d => String(d.title ?? d.name ?? '').toLowerCase().includes(q));
    list = list.slice(0, Math.min(Math.max(a.max ?? 15, 1), 40));
    if (!list.length) return a.only_unread ? 'No unread chats.' : 'No matching chats.';
    return list.map(summarizeDialog).join('\n');
  } catch (e) {
    throw friendly(e, operationClient);
  }
}

export interface SavedMsg { id: number; text: string; out: boolean; date: number }

/**
 * Sovereign · Module 6 (Telegram relay): Saved Messages newer than [afterId], oldest first. Saved Messages is the user's own
 * private chat, so only the account owner can put a command there. `afterId` null = just the latest few (used to set a baseline).
 */
export async function readSavedSince(afterId: number | null, limit = 20): Promise<SavedMsg[]> {
  let operationClient: any = null;
  try {
    const c = await getClient();
    operationClient = c;
    const n = Math.min(Math.max(limit, 1), 50);
    const msgs: TgMsg[] = Array.from(
      await withClientTimeout(c, Promise.resolve(c.getMessages('me', { limit: n, ...(afterId ? { minId: afterId } : {}) })), 'Telegram message retrieval'),
    );
    assertCurrentClient(c);
    return msgs
      .filter(m => typeof m.id === 'number')
      .map(m => ({ id: m.id as number, text: String(m.message ?? ''), out: !!m.out, date: Number(m.date ?? 0) }))
      .filter(m => !afterId || m.id > afterId)
      .sort((a, b) => a.id - b.id);
  } catch (e) {
    throw friendly(e, operationClient);
  }
}

/** "me" = Saved Messages; a number = chat_id from listChats; "@name" / a phone is resolved by Telegram. */
async function entityFor(c: any, chat: string): Promise<any> {
  const x = chat.trim();
  if (!x || /^(me|saved|saved messages)$/i.test(x)) return 'me';
  if (/^-?\d+$/.test(x)) {
    const hit = (await dialogs(c)).find(d => d.id?.toString() === x) ?? (await dialogs(c, true)).find(d => d.id?.toString() === x);
    if (!hit) throw new Error(`No chat with chat_id ${x}. Call telegram_chats to get a current chat_id.`);
    const entity = hit.entity ?? hit.inputEntity;
    if (!entity) throw new Error(`Chat ${x} is in the dialog cache but has no resolvable Telegram entity. Refresh chats and retry.`);
    return entity;
  }
  if (/^@?[A-Za-z0-9_]{4,32}$/.test(x) || /^\+\d{8,15}$/.test(x)) return x.startsWith('@') || x.startsWith('+') ? x : `@${x}`;
  throw new Error('chat must be a chat_id from telegram_chats, “me” (Saved Messages) or an @username');
}

export async function readChat(a: { chat: string; max?: number; search?: string }): Promise<string> {
  let operationClient: any = null;
  try {
    const c = await getClient();
    operationClient = c;
    const entity = await entityFor(c, a.chat);
    const limit = Math.min(Math.max(a.max ?? 15, 1), 50);
    const msgs: TgMsg[] = Array.from(
      await withClientTimeout(c, Promise.resolve(c.getMessages(entity, { limit, ...(a.search?.trim() ? { search: a.search.trim() } : {}) })), 'Telegram message retrieval'),
    );
    assertCurrentClient(c);
    if (!msgs.length) return a.search ? `No messages matched “${a.search}”.` : 'No messages in this chat.';
    return msgs.reverse().map(summarizeMessage).join('\n'); // oldest first
  } catch (e) {
    throw friendly(e, operationClient);
  }
}

export interface TelegramSendApproval { readonly label: string }
const sendApprovalDetails = new WeakMap<object, { client: any; generation: number; chat: string; entity: any }>();

/** Resolve and pin the exact client + recipient shown in the approval dialog. */
export async function prepareTelegramSend(chat: string): Promise<TelegramSendApproval> {
  let operationClient: any = null;
  try {
    const c = await getClient();
    operationClient = c;
    const x = chat.trim();
    let entity: any;
    let label: string;
    if (!x || /^(me|saved|saved messages)$/i.test(x)) {
      entity = 'me';
      label = 'Saved Messages (you)';
    } else if (/^-?\d+$/.test(x)) {
      const hit: any = (await dialogs(c, true)).find(d => d.id?.toString() === x);
      if (!hit) throw new Error(`Cannot verify recipient ${x}. Refresh Telegram chats and select a current chat.`);
      entity = hit.entity ?? hit.inputEntity;
      if (!entity) throw new Error(`Telegram did not provide a resolvable entity for recipient ${x}.`);
      const title = String(hit.title ?? hit.name ?? '').trim();
      if (!title) throw new Error(`Telegram did not provide a readable name for recipient ${x}.`);
      label = `${title} (${x})`;
    } else {
      // Resolve usernames/phone numbers through Telegram before displaying the
      // confirmation prompt. Never present an unverified raw destination as a name.
      entity = await withClientTimeout(c, Promise.resolve(c.getEntity(x)), 'Telegram recipient lookup');
      assertCurrentClient(c);
      const title = String(entity?.title || [entity?.firstName, entity?.lastName].filter(Boolean).join(' ') || (entity?.username ? `@${entity.username}` : '')).trim();
      if (!title) throw new Error('Telegram could not verify a readable recipient name.');
      label = `${title}${entity?.username ? ` (@${entity.username})` : ''}`;
    }
    assertCurrentClient(c);
    const approval: TelegramSendApproval = Object.freeze({ label });
    sendApprovalDetails.set(approval as object, { client: c, generation: clientGeneration, chat: x, entity });
    return approval;
  } catch (e) {
    throw friendly(e, operationClient);
  }
}

export async function describeChat(chat: string): Promise<string> {
  return (await prepareTelegramSend(chat)).label;
}

export async function sendText(chat: string, text: string, approval?: TelegramSendApproval): Promise<void> {
  let operationClient: any = null;
  const t = text.trim();
  if (!t) throw new Error('a message needs text');
  if (t.length > TG_MAX) throw new Error(`message is ${t.length} characters; Telegram allows ${TG_MAX}. Shorten it.`);
  try {
    const c = await getClient();
    operationClient = c;
    let entity: any;
    if (approval) {
      const pinned = sendApprovalDetails.get(approval as object);
      if (!pinned || pinned.chat !== chat.trim() || pinned.client !== c || pinned.generation !== clientGeneration) {
        throw new Error('Telegram account or connection changed after approval. Review the recipient and approve again.');
      }
      entity = pinned.entity;
    } else {
      entity = await entityFor(c, chat);
    }
    assertCurrentClient(c);
    await withClientTimeout(c, Promise.resolve(c.sendMessage(entity, { message: t })), 'Telegram message sending');
    // A response from a client invalidated while sending must never be reported
    // as a successful send to the caller.
    assertCurrentClient(c); // plain text, nothing in it is interpreted
  } catch (e) {
    throw friendly(e, operationClient);
  }
}

/* --------------------------- public PDF finder --------------------------- */

const delay = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

function apiNs(): any {
  const telegramModule = require('telegram');
  const Api = telegramModule?.Api ?? telegramModule?.default?.Api;
  if (!Api) throw new Error('GramJS Api export is missing from this build');
  return Api;
}

export interface PublicChat {
  chat: string; // @username, the only handle the other tools accept for a chat you have not joined
  title: string;
  type: 'group' | 'channel';
  members: number | null;
  can_forward: boolean;
}

/**
 * Public groups/channels by name (contacts.search). Only ones with a public
 * @username, and not ones the user is already in. Never joins anything.
 */
export async function searchPublic(query: string, limit = 10): Promise<PublicChat[]> {
  const q = query.trim();
  if (q.length < 2) throw new Error('search text needs at least 2 characters');
  const n = Math.min(Math.max(Math.trunc(limit) || 10, 1), TGF.SEARCH_MAX);
  let operationClient: any = null;
  try {
    const c = await getClient();
    operationClient = c;
    const Api = apiNs();
    const res: any = await withClientTimeout(c, Promise.resolve(c.invoke(new Api.contacts.Search({ q, limit: n }))), 'Telegram public search');
    assertCurrentClient(c);
    const mine = new Set<string>((res?.myResults ?? []).map((p: any) => String(p?.channelId ?? p?.chatId ?? p?.userId ?? '')));
    const out: PublicChat[] = [];
    for (const ch of res?.chats ?? []) {
      const cls = ch?.className;
      if (cls !== 'Channel' && cls !== 'Chat') continue;
      const username = typeof ch.username === 'string' ? ch.username : '';
      if (!username) continue; // no public handle: not a public chat
      if (mine.has(String(ch.id)) || ch.left === false) continue; // already joined
      out.push({
        chat: `@${username}`,
        title: String(ch.title ?? username).slice(0, 120),
        type: ch.broadcast ? 'channel' : 'group',
        members: Number.isFinite(Number(ch.participantsCount)) ? Number(ch.participantsCount) : null,
        can_forward: !ch.noforwards,
      });
      if (out.length >= n) break;
    }
    return out;
  } catch (e) {
    throw friendly(e, operationClient);
  }
}

export interface PublicSource {
  entity: any;
  label: string;
  protectedChat: boolean;
}

/** Resolve a group/channel (never a person). @username goes through Telegram, a number must be one of the user's own chats. */
async function resolveGroupSource(c: any, chat: string): Promise<PublicSource> {
  const x = chat.trim();
  let entity: any;
  if (/^-?\d+$/.test(x)) {
    const hit: any = (await dialogs(c)).find(d => d.id?.toString() === x);
    entity = hit?.entity ?? hit?.inputEntity;
    if (!entity) throw new Error(`Chat ${x} is not one of your chats. For a public chat you have not joined, use its @username from telegram_search_public.`);
  } else if (/^@?[A-Za-z][A-Za-z0-9_]{3,31}$/.test(x)) {
    entity = await withClientTimeout(c, Promise.resolve(c.getEntity(x.startsWith('@') ? x : `@${x}`)), 'Telegram chat lookup');
  } else {
    throw new Error('chat must be an @username from telegram_search_public, or a chat_id of a group/channel from telegram_chats');
  }
  assertCurrentClient(c);
  const cls = entity?.className;
  if (cls !== 'Channel' && cls !== 'Chat') {
    throw new Error('This is a person or a private chat. Only public groups and channels can be searched for files.');
  }
  const title = String(entity.title ?? '').trim() || (entity.username ? `@${entity.username}` : '');
  if (!title) throw new Error('Telegram did not return a readable chat name.');
  return {
    entity,
    label: `${title}${entity.username ? ` (@${entity.username})` : ''}`,
    protectedChat: !!entity.noforwards,
  };
}

/** One scan of a chat's history. The caller (job runner) owns background / resume. */
export async function findFiles(a: {
  chat: string;
  query?: string;
  since?: string;
  until?: string;
  max_files?: number;
  startOffset?: number;
  seed?: TgFile[];
  isCancelled?: () => boolean;
  onProgress?: (p: { pages: number; messages: number; found: number; next_offset: number | null; files: TgFile[] }) => void;
}): Promise<{ label: string; result: FindResult; protectedChat: boolean }> {
  const limits = clampLimits({ max_files: a.max_files, since: a.since, until: a.until });
  let operationClient: any = null;
  try {
    const c = await getClient();
    operationClient = c;
    const src = await resolveGroupSource(c, a.chat);
    const Api = apiNs();
    const q = a.query?.trim() ?? '';
    const result = await scanForPdfs(
      { limits, query: q, startOffset: a.startOffset, seed: a.seed },
      {
        chatProtected: src.protectedChat,
        isCancelled: a.isCancelled,
        onProgress: a.onProgress,
        sleep: delay,
        fetchPage: async ({ offsetId, offsetDate, limit, filtered }) => {
          assertCurrentClient(c);
          const list = await withClientTimeout(
            c,
            Promise.resolve(c.getMessages(src.entity, {
              limit,
              ...(offsetId ? { offsetId } : {}),
              ...(offsetDate ? { offsetDate } : {}),
              ...(filtered ? { filter: new Api.InputMessagesFilterDocument(), ...(q ? { search: q } : {}) } : {}),
            })),
            'Telegram file search',
          );
          assertCurrentClient(c);
          return Array.from(list as any[]);
        },
      },
    );
    return { label: src.label, result, protectedChat: src.protectedChat };
  } catch (e) {
    throw friendly(e, operationClient);
  }
}

export interface ForwardApproval {
  readonly sourceLabel: string;
  readonly destLabel: string;
  readonly files: ReadonlyArray<{ message_id: number; file_name: string; size_mb: number }>;
  readonly skipped: ReadonlyArray<ForwardOutcome>;
}
const forwardPinned = new WeakMap<object, { client: any; generation: number; source: any; dest: any; ids: number[] }>();

/**
 * Looks up the REAL messages by id (not the model's description), keeps only
 * forwardable PDFs, and resolves the destination. What this returns is exactly
 * what the confirmation dialog shows.
 */
export async function prepareForward(a: { chat: string; message_ids: number[]; destination: 'saved' | 'chat'; dest_chat?: string }): Promise<ForwardApproval> {
  let operationClient: any = null;
  try {
    const ids = Array.from(new Set((a.message_ids ?? []).map(n => Math.trunc(Number(n))).filter(n => Number.isFinite(n) && n > 0)));
    if (!ids.length) throw new Error('message_ids is empty. Call telegram_find_files first and use its message_id values.');
    const c = await getClient();
    operationClient = c;
    const src = await resolveGroupSource(c, a.chat);
    let dest: any = 'me';
    let destLabel = 'Saved Messages (you)';
    if (a.destination === 'chat') {
      if (!a.dest_chat?.trim()) throw new Error('dest_chat is needed when destination is "chat"');
      const d = await prepareTelegramSend(a.dest_chat);
      const pinned = sendApprovalDetails.get(d as object);
      dest = pinned?.entity;
      destLabel = d.label;
      if (!dest) throw new Error('Could not resolve the destination chat.');
    }
    const msgs: any[] = Array.from(
      await withClientTimeout(c, Promise.resolve(c.getMessages(src.entity, { ids: ids.slice(0, TGF.MAX_FILES) })), 'Telegram message lookup'),
    ).filter(Boolean);
    assertCurrentClient(c);
    const files: Array<{ message_id: number; file_name: string; size_mb: number }> = [];
    const skipped: ForwardOutcome[] = [];
    const byId = new Map<number, any>(msgs.map(m => [m.id, m]));
    for (const id of ids.slice(0, TGF.MAX_FILES)) {
      const m = byId.get(id);
      const f = m ? fileFromMessage(m) : null;
      if (!f) { skipped.push({ message_id: id, file_name: '?', status: 'skipped', reason: m ? 'not a PDF' : 'message not found' }); continue; }
      if (src.protectedChat || f.protected) { skipped.push({ message_id: id, file_name: f.file_name, status: 'skipped', reason: 'protected content (forwarding is blocked by the owner)' }); continue; }
      files.push({ message_id: id, file_name: f.file_name, size_mb: f.size_mb });
    }
    for (const id of ids.slice(TGF.MAX_FILES)) skipped.push({ message_id: id, file_name: '?', status: 'skipped', reason: `over the ${TGF.MAX_FILES}-file limit per run` });
    const approval: ForwardApproval = Object.freeze({ sourceLabel: src.label, destLabel, files: Object.freeze(files), skipped: Object.freeze(skipped) });
    forwardPinned.set(approval as object, { client: c, generation: clientGeneration, source: src.entity, dest, ids: files.map(f => f.message_id) });
    return approval;
  } catch (e) {
    throw friendly(e, operationClient);
  }
}

/** Forward exactly what was approved: batches of 10, 2 s apart. Per-file result. */
export async function forwardFiles(approval: ForwardApproval, isCancelled?: () => boolean): Promise<ForwardOutcome[]> {
  let operationClient: any = null;
  try {
    const pinned = forwardPinned.get(approval as object);
    const c = await getClient();
    operationClient = c;
    if (!pinned || pinned.client !== c || pinned.generation !== clientGeneration) {
      throw new Error('Telegram account or connection changed after approval. Review the files and approve again.');
    }
    const done = await forwardInBatches(approval.files as any, {
      isCancelled,
      sleep: delay,
      forwardBatch: async ids => {
        assertCurrentClient(c);
        await withClientTimeout(c, Promise.resolve(c.forwardMessages(pinned.dest, { messages: ids, fromPeer: pinned.source })), 'Telegram forwarding');
        assertCurrentClient(c);
      },
    });
    return [...done, ...approval.skipped];
  } catch (e) {
    throw friendly(e, operationClient);
  }
}

export { safeFileName, parseFloodWait };
