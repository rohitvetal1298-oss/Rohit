import { NativeModules, DeviceEventEmitter, PermissionsAndroid, Platform, ToastAndroid } from 'react-native';
import { cleanServerTranscript } from './voiceServer';

/**
 * Native bridges.
 *
 * Voice is our own Kotlin module (android/.../AmitVoiceModule.kt) so there is
 * no third-party dependency to rot. The image picker is a maintained package.
 * Everything is guarded: if a bridge is missing the button hides instead of
 * the app crashing.
 */

const AmitVoice: any = NativeModules.AmitVoice;
const GeminiLiveAudio: any = NativeModules.GeminiLiveAudio;
const AmitAssistant: any = NativeModules.AmitAssistant;
const AmitScheduler: any = NativeModules.AmitScheduler;
const PickerMod: any = (() => {
  try {
    return require('react-native-image-picker');
  } catch {
    return null;
  }
})();

export const hasVoice = !!AmitVoice;
export const hasSTT = hasVoice;
export const hasTTS = hasVoice;
export const hasPicker = !!PickerMod?.launchImageLibrary;


/* ------------------------- Gemini Live raw audio ------------------------- */

export const hasGeminiLiveAudio = !!GeminiLiveAudio;

export type GeminiLivePcmFrame = {
  base64: string;
  mimeType: 'audio/pcm;rate=16000';
  sampleRate: 16000;
  channels: 1;
  bitsPerSample: 16;
};

export type GeminiLiveVadEvent = {
  speech: boolean;
  rms: number;
  threshold: number;
};

/** Start 16 kHz mono PCM capture; frames arrive through AmitGeminiLivePcm. */
export async function requestMicrophonePermission(): Promise<boolean> {
  return ensureMicPermission();
}

export async function startGeminiLiveCapture(): Promise<boolean> {
  if (!GeminiLiveAudio?.startCapture) throw new Error('Gemini Live microphone module उपलब्ध नहीं है।');
  const granted = await ensureMicPermission();
  if (!granted) throw new Error('Gemini Live के लिए माइक्रोफोन की अनुमति आवश्यक है।');
  return !!(await GeminiLiveAudio.startCapture());
}

export async function stopGeminiLiveCapture(): Promise<void> {
  await GeminiLiveAudio?.stopCapture?.();
}

/** Start the 24 kHz mono PCM streaming output track. */
export async function startGeminiLivePlayback(): Promise<boolean> {
  if (!GeminiLiveAudio?.startPlayback) throw new Error('Gemini Live audio output उपलब्ध नहीं है।');
  return !!(await GeminiLiveAudio.startPlayback());
}

/** Queue a decoded Gemini PCM chunk for streaming playback. */
export async function playGeminiLivePcm(base64: string): Promise<boolean> {
  if (!GeminiLiveAudio?.playPcmBase64) return false;
  return !!(await GeminiLiveAudio.playPcmBase64(base64));
}

/** Flush immediately when serverContent.interrupted or local barge-in fires. */
export async function interruptGeminiLivePlayback(): Promise<void> {
  await GeminiLiveAudio?.interruptPlayback?.();
}

export async function stopGeminiLivePlayback(): Promise<void> {
  await GeminiLiveAudio?.stopPlayback?.();
}

export async function stopGeminiLiveAudio(): Promise<void> {
  await GeminiLiveAudio?.stopAll?.();
}


export function onGeminiLivePcm(handler: (frame: GeminiLivePcmFrame) => void) {
  return DeviceEventEmitter.addListener('AmitGeminiLivePcm', handler);
}

export function onGeminiLiveSpeechActivity(handler: (event: GeminiLiveVadEvent) => void) {
  return DeviceEventEmitter.addListener('AmitGeminiLiveSpeechActivity', handler);
}

export function onGeminiLiveAudioError(handler: (event: { code: string; message: string }) => void) {
  return DeviceEventEmitter.addListener('AmitGeminiLiveAudioError', handler);
}

export function onGeminiLiveCaptureEnded(handler: () => void) {
  return DeviceEventEmitter.addListener('AmitGeminiLiveCaptureEnded', handler);
}

export function onGeminiLiveHostResumed(handler: () => void) {
  return DeviceEventEmitter.addListener('AmitGeminiLiveHostResumed', handler);
}

/* ------------------------------- speech in ------------------------------- */

type Handler = (text: string, final: boolean) => void;
export type VoiceError = { message: string; code?: number };
type ErrorHandler = (err: VoiceError) => void;

let current: Handler | null = null;
let currentError: ErrorHandler | null = null;
let currentEnd: (() => void) | null = null;
let currentFinalResult = false;
let currentErrorDelivered = false;
let subs: { remove: () => void }[] = [];

async function ensureMicPermission(): Promise<boolean> {
  if (Platform.OS !== 'android') return true;
  const alreadyGranted = await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO);
  if (alreadyGranted) return true;
  const res = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO, {
    title: 'Microphone',
    message: 'प्रथम needs the microphone to turn your speech into text.',
    buttonPositive: 'Allow',
    buttonNegative: 'Cancel',
  });
  return res === PermissionsAndroid.RESULTS.GRANTED;
}

const VoiceServer: any = NativeModules.AmitVoiceServer;
/** Offline streaming recogniser (sherpa-onnx). Absent on builds without the model. */
const Sherpa: any = NativeModules.AmitSherpaAsr;
let sherpaOn = false;
let lastSherpaToastAt = 0;
export const hasSherpaStt = !!Sherpa;
export function configureSherpaStt(on: boolean) {
  sherpaOn = !!on && !!Sherpa;
  // Load the model in the background so the first sentence is not delayed.
  if (sherpaOn) {
    try {
      Sherpa.warmUp?.();
    } catch {}
  }
}
/** Is the model installed and loadable? Settings uses this to explain a dead switch. */
export async function sherpaReady(): Promise<boolean> {
  try {
    return !!(Sherpa && (await Sherpa.isReady()));
  } catch {
    return false;
  }
}
let serverSttUrl = '';
export function configureServerStt(url: string) {
  serverSttUrl = url;
}

/** Server STT is uploading / transcribing: the mic is closed on purpose, not dead. */
let serverBusyAt = 0;
if (VoiceServer) {
  DeviceEventEmitter.addListener('AmitVoiceServerBusy', () => {
    serverBusyAt = Date.now();
  });
}
/** True for a while after the server started transcribing (guards the "dead mic" watchdog). */
export const isServerSttBusy = (windowMs = 20000) => Date.now() - serverBusyAt < windowMs;

/** Bumped by every start / cancel so a slow start can notice it was replaced. */
let listenToken = 0;
let lastFallbackToastAt = 0;

export async function startListening(
  onText: Handler,
  onError?: ErrorHandler,
  onEnd?: () => void,
  /** Barge-in uses the phone recognizer: fast, and built to hear commands over speech. */
  localOnly = false,
): Promise<boolean> {
  if (!hasVoice) return false;

  const granted = await ensureMicPermission();
  if (!granted) return false;

  current = onText;
  currentError = onError ?? null;
  currentEnd = onEnd ?? null;
  currentFinalResult = false;
  currentErrorDelivered = false;
  subs.forEach(s => s.remove());
  subs = [
    DeviceEventEmitter.addListener('AmitVoiceResult', (e: any) => {
      const final = !!e?.final;
      let text: string = e?.text ?? '';
      if (e?.server) {
        // Whisper answers noise / silence with its own prompt ("मैं देवनागरी में ही
        // बोलूँगा"): strip that out, and treat what is left as silence when empty.
        // Not marked as a result, so the End event reopens the mic as usual.
        const cleaned = cleanServerTranscript(text);
        if (cleaned.junk) return;
        text = cleaned.text;
      }
      if (final && String(text).trim()) currentFinalResult = true;
      current?.(text, final);
    }),
    // Forward the real reason (no speech, busy, no network…) instead of
    // swallowing it: a silent mic is impossible to diagnose otherwise.
    DeviceEventEmitter.addListener('AmitVoiceError', (e: any) => {
      // Playback failures share this event; they are not listening failures.
      if (e?.source === 'tts') return;
      currentErrorDelivered = true;
      currentError?.({ message: e?.message ?? 'Speech error', code: e?.code });
    }),
    DeviceEventEmitter.addListener('AmitVoiceEnd', () => {
      // Android can finish a recognition window with no transcript and no
      // error event. Reopen only that empty session; errors are handled by onError.
      if (!currentFinalResult && !currentErrorDelivered) currentEnd?.();
      currentFinalResult = false;
      currentErrorDelivered = false;
    }),
  ];

  if (VoiceServer) {
    subs.push(
      DeviceEventEmitter.addListener('AmitVoiceServerSttFail', (e: any) => {
        // Say it once per outage, not on every turn while the server stays down.
        if (e?.first !== false && Date.now() - lastFallbackToastAt > 20000) {
          lastFallbackToastAt = Date.now();
          ToastAndroid.show('Voice Server nahi mila, phone se sun raha hoon. Dobara bolo.', ToastAndroid.LONG);
        }
        AmitVoice.startListening();
      }),
    );
  }

  if (Sherpa) {
    subs.push(
      DeviceEventEmitter.addListener('AmitVoiceSherpaFail', () => {
        // The offline model could not start: say so once, then use the phone recogniser.
        if (Date.now() - lastSherpaToastAt > 20000) {
          lastSherpaToastAt = Date.now();
          ToastAndroid.show('Offline sunna chalu nahi hua, phone se sun raha hoon. Dobara bolo.', ToastAndroid.LONG);
        }
        AmitVoice.startListening();
      }),
    );
  }

  try {
    const token = ++listenToken;
    VoiceServer?.cancel();
    Sherpa?.cancel();
    // Barge-in (localOnly) keeps the phone recogniser: it is built to hear commands over speech.
    let useSherpa = false;
    if (sherpaOn && !localOnly) {
      try {
        useSherpa = !!(await Sherpa.isReady());
      } catch {}
      if (token !== listenToken) return true; // cancelled or replaced while asking
    }
    let useServer = !useSherpa && !!(VoiceServer && serverSttUrl && !localOnly);
    if (useServer && VoiceServer.isDown) {
      // A server that just failed is skipped: straight to the phone recogniser,
      // so the user is never asked to speak into a dead server again.
      try {
        if (await VoiceServer.isDown()) useServer = false;
      } catch {}
      if (token !== listenToken) return true; // cancelled or replaced while asking
    }
    if (useSherpa) Sherpa.listen();
    else if (useServer) VoiceServer.listen(serverSttUrl);
    else AmitVoice.startListening();
    return true;
  } catch (e: any) {
    currentError?.({ message: e?.message ?? 'Could not start listening' });
    return false;
  }
}

/** Pre-bind Google's recogniser so the first tap is instant. */
export function warmUp() {
  try {
    AmitVoice?.warmUp?.();
  } catch {}
}

export async function stopListening() {
  if (!hasVoice) return;
  try {
    VoiceServer?.stop();
    Sherpa?.stop();
    AmitVoice.stopListening();
  } catch {}
}

export async function cancelListening() {
  listenToken++;
  if (!hasVoice) return;
  try {
    VoiceServer?.cancel();
    Sherpa?.cancel();
    AmitVoice.cancelListening();
  } catch {}
  current = null;
  currentError = null;
  currentEnd = null;
  currentFinalResult = false;
  currentErrorDelivered = false;
  subs.forEach(s => s.remove());
  subs = [];
}

/* ------------------------------- speech out ------------------------------ */

/**
 * Speak text with the device engine.
 *
 * `utteranceId` is chosen by the caller so the native side can tag its
 * progress events: JS must be able to tell a stale "finished" event (from an
 * utterance it already replaced) apart from the one it is waiting for.
 */
export function speak(text: string, rate = 1, utteranceId = `amitai-${Date.now()}`) {
  if (!hasVoice) return;
  const clean = text
    .replace(/```[\s\S]*?```/g, ' code block ')
    .replace(/[*_#>`]/g, '')
    // tables: "| a | b |" should be read as "a, b", not splattered pipes
    .replace(/^\s*\|?[\s:|-]{4,}\|?\s*$/gm, '') // separator rows
    .replace(/\|/g, ', ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 4000);
  if (!clean) return;
  // Let failures surface: callers report them instead of playing silence.
  AmitVoice.speak(clean, rate, utteranceId);
}

/** Lets the user install/enable a speech engine when the device has none. */
export function openTtsSettings() {
  try {
    AmitVoice?.openTtsSettings?.();
  } catch {}
}

/** Which engine/language the native side actually managed to initialise. */
export async function ttsStatus(): Promise<{
  ready: boolean;
  engine: string;
  language: string;
} | null> {
  try {
    if (!AmitVoice?.ttsStatus) return null;
    return await AmitVoice.ttsStatus();
  } catch {
    return null;
  }
}

export function stopSpeaking() {
  if (!hasVoice) return;
  try {
    AmitVoice.stopSpeaking();
  } catch {}
  try {
    AmitVoice.stopCloud();
  } catch {}
}

/** Offline neural TTS (piper / kitten / hindi / marathi), bundled — no key, no network. */
export async function speakLocal(
  text: string,
  engine: 'piper' | 'kitten' | 'hindi' | 'marathi',
  voiceId: number,
  speed = 1,
  utteranceId = `amitai-local-${Date.now()}`,
): Promise<void> {
  if (!AmitVoice?.speakLocal) throw new Error('Offline voice is not available in this build');
  await AmitVoice.speakLocal(text, engine, voiceId, speed, utteranceId);
}

/** Prepare an offline sentence while the current sentence is playing. */
export async function prepareLocal(
  text: string,
  engine: 'piper' | 'kitten' | 'hindi' | 'marathi',
  voiceId: number,
  speed = 1,
): Promise<string> {
  if (!AmitVoice?.prepareLocal) throw new Error('Prepared offline voice is not available in this build');
  return await AmitVoice.prepareLocal(text, engine, voiceId, speed);
}

/** True when this build can queue sentences inside the engine (gapless speech). */
export const hasQueuedTts = !!(hasVoice && AmitVoice?.speakAdd);

/** Queue a sentence behind the one speaking, without interrupting it. */
export function speakQueued(text: string, rate = 1, utteranceId = `amitai-${Date.now()}`) {
  if (!hasQueuedTts || !text.trim()) return;
  AmitVoice.speakAdd(text, rate, utteranceId);
}

/** Wake the phone's own TTS engine so the first sentence starts without a cold-start delay. */
export function warmDeviceTts(): void {
  try {
    AmitVoice?.warmDeviceTts?.();
  } catch {}
}

/** Load an offline voice into memory ahead of its first sentence. */
export async function preloadLocal(engine: 'piper' | 'kitten' | 'hindi' | 'marathi'): Promise<void> {
  if (!AmitVoice?.preloadLocal) return;
  await AmitVoice.preloadLocal(engine);
}

/** Synthesize a fixed phrase once and keep it on disk; resolves with its file path. */
export async function cacheLocalClip(
  text: string,
  engine: 'piper' | 'kitten' | 'hindi' | 'marathi',
  voiceId: number,
  speed = 1,
): Promise<string> {
  if (!AmitVoice?.cacheLocalClip) throw new Error('Saved phrases are not available in this build');
  return await AmitVoice.cacheLocalClip(text, engine, voiceId, speed);
}

/** Play a phrase saved by cacheLocalClip. */
export async function playClip(path: string, utteranceId: string): Promise<void> {
  if (!AmitVoice?.playClip) throw new Error('Saved phrases are not available in this build');
  await AmitVoice.playClip(path, utteranceId);
}

/** Play a sentence whose WAV was prepared ahead of time. */
export async function speakPreparedLocal(preparationId: string, utteranceId: string): Promise<void> {
  if (!AmitVoice?.speakPreparedLocal) throw new Error('Prepared offline voice is not available in this build');
  await AmitVoice.speakPreparedLocal(preparationId, utteranceId);
}

export function discardPreparedLocal(preparationId: string) {
  try {
    AmitVoice?.discardPreparedLocal?.(preparationId);
  } catch {}
}

/** Stop whatever media playback the offline voices started. */
export function stopLocal() {
  try {
    AmitVoice?.stopCloud?.();
  } catch {}
}

/* ------------------------------- clipboard -------------------------------- */

export const hasClipboard = !!AmitVoice?.setClipboard;
export const hasClipboardRead = !!AmitVoice?.getClipboard;

/** Real clipboard copy — no Share sheet. Returns false if the bridge is absent. */
export async function copyText(text: string): Promise<boolean> {
  if (!AmitVoice?.setClipboard) return false;
  try {
    return await AmitVoice.setClipboard(text);
  } catch {
    return false;
  }
}

/**
 * Read the clipboard.
 *
 * Android 10+ only lets the *focused* app read the clipboard, and some OEMs
 * show a "AmitAI pasted from…" toast — both are the platform's rules, not ours.
 * An empty string just means there was no text.
 */
export async function readClipboard(): Promise<string> {
  if (!AmitVoice?.getClipboard) return '';
  try {
    const text = await AmitVoice.getClipboard();
    return typeof text === 'string' ? text : '';
  } catch {
    return '';
  }
}


/* -------------------------------- storage -------------------------------- */

export type StorageInfo = {
  path: string;
  legacy: boolean;
  writable: boolean;
  freeMb: number;
};

export async function storageInfo(): Promise<StorageInfo | null> {
  try {
    if (!AmitVoice?.storageInfo) return null;
    return await AmitVoice.storageInfo();
  } catch {
    return null;
  }
}

/** Opens the Android "All files access" screen (Android 11+). */
export async function requestAllFiles(): Promise<boolean> {
  try {
    if (!AmitVoice?.requestAllFiles) return false;
    return await AmitVoice.requestAllFiles();
  } catch {
    return false;
  }
}

/* -------------------------------- images --------------------------------- */

export const MAX_IMAGES = 8;

/**
 * Pick up to `limit` photos. `selectionLimit` is honoured by the Android photo
 * picker; older pickers return one and the user can tap + again, which is why
 * the caller appends instead of replacing.
 */
export async function pickImages(limit = MAX_IMAGES): Promise<string[]> {
  if (!PickerMod?.launchImageLibrary) return [];
  const res = await PickerMod.launchImageLibrary({
    mediaType: 'photo',
    selectionLimit: Math.max(1, limit),
    quality: 0.7,
    maxWidth: 1280,
    maxHeight: 1280,
    includeBase64: false,
  });
  if (res?.didCancel) return [];
  return (res?.assets ?? [])
    .map((a: any) => a?.uri)
    .filter((u: any): u is string => typeof u === 'string' && !!u);
}

export async function pickImage(): Promise<string | null> {
  const [first] = await pickImages(1);
  return first ?? null;
}

/* ---------------------------- share into AmitAI -------------------------- */

export type SharedPayload = {
  text: string;
  images: string[];
  at: number;
};

/**
 * Text/images shared into AmitAI from another app (Chrome, Gallery, Files…).
 *
 * Native copies shared images into the app cache first, because `content://`
 * URIs from another app die when that app's permission grant expires — a
 * `file://` path keeps working after the user sends the message.
 */
export async function consumeShare(): Promise<SharedPayload | null> {
  if (!AmitAssistant?.consumeShare) return null;
  try {
    const p = await AmitAssistant.consumeShare();
    if (!p) return null;
    const text = typeof p.text === 'string' ? p.text : '';
    const images = Array.isArray(p.images) ? p.images.filter((u: any) => typeof u === 'string') : [];
    if (!text && !images.length) return null;
    return { text, images, at: typeof p.at === 'number' ? p.at : Date.now() };
  } catch {
    return null;
  }
}

/** Fires when a share arrives while the app is already running. */
export function onShare(handler: (p: SharedPayload) => void): () => void {
  const sub = DeviceEventEmitter.addListener('AmitShared', (e: any) => {
    const text = typeof e?.text === 'string' ? e.text : '';
    const images = Array.isArray(e?.images) ? e.images.filter((u: any) => typeof u === 'string') : [];
    if (text || images.length) handler({ text, images, at: Date.now() });
  });
  return () => sub.remove();
}

/* ---------------------------- MCP (opencode) ----------------------------- */

export type McpInfo = { url: string; token: string; running: boolean; service: boolean };

/** Loopback MCP endpoint exposing AmitAI's tools to the opencode agent. */
export async function mcpInfo(): Promise<McpInfo | null> {
  if (!AmitAssistant?.mcpInfo) return null;
  try {
    const s = await AmitAssistant.mcpInfo();
    return {
      url: String(s?.url ?? ''),
      token: String(s?.token ?? ''),
      running: !!s?.running,
      service: !!s?.service,
    };
  } catch {
    return null;
  }
}

/**
 * Keeps the endpoint reachable while AmitAI is backgrounded (foreground
 * service). Off = the server only answers while the app is on screen.
 */
export async function setMcpService(enabled: boolean): Promise<boolean> {
  if (!AmitAssistant?.mcpService) return false;
  try {
    await AmitAssistant.mcpService(enabled);
    return true;
  } catch {
    return false;
  }
}

/* ------------------------------- scheduler ------------------------------- */

export interface SchedulerStatus {
  exact: boolean;
  notifications: boolean;
  alarms: number;
}

export const hasScheduler = !!AmitScheduler?.replaceAll;

export async function schedulerStatus(): Promise<SchedulerStatus | null> {
  if (!AmitScheduler?.status) return null;
  try {
    const s = await AmitScheduler.status();
    return {
      exact: !!s?.exact,
      notifications: !!s?.notifications,
      alarms: Number(s?.alarms ?? 0),
    };
  } catch {
    return null;
  }
}

/** Android 12+ gates exact alarms behind a system toggle. */
export async function requestExactAlarms(): Promise<boolean> {
  if (!AmitScheduler?.requestExact) return false;
  try {
    return await AmitScheduler.requestExact();
  } catch {
    return false;
  }
}

/** Post the finished scheduled answer as a notification. */
export async function notify(title: string, body: string, id = `task-${Date.now()}`): Promise<boolean> {
  if (!AmitScheduler?.notify) return false;
  try {
    return await AmitScheduler.notify(id, title, body);
  } catch {
    return false;
  }
}

/** Ask for POST_NOTIFICATIONS on Android 13+ (needed before the first job). */
export async function ensureNotificationPermission(): Promise<boolean> {
  if (Platform.OS !== 'android') return true;
  if (Number(Platform.Version) < 33) return true;
  const res = await PermissionsAndroid.request(
    PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS,
    {
      title: 'Notifications',
      message: 'प्रथम needs notifications to deliver scheduled answers.',
      buttonPositive: 'Allow',
      buttonNegative: 'Not now',
    },
  );
  return res === PermissionsAndroid.RESULTS.GRANTED;
}

/**
 * FLAG_SECURE on the main window: no screenshots, blank recents card.
 *
 * Part of the app lock. Returns false when the bridge or the activity is not
 * there yet (cold start), which the caller simply retries on the next toggle —
 * nothing in the app depends on it having succeeded.
 */
export async function setSecureScreen(secure: boolean): Promise<boolean> {
  if (!AmitVoice?.setSecureScreen) return false;
  try {
    return !!(await AmitVoice.setSecureScreen(secure));
  } catch {
    return false;
  }
}

export async function synthesizeOnServer(base: string, text: string, voice: string): Promise<string> {
  if (!VoiceServer) throw new Error('Voice Server is not available in this build');
  return VoiceServer.synthesize(base, text, voice);
}
