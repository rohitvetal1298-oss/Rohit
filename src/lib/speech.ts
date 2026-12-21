import { useEffect, useReducer } from 'react';
import { DeviceEventEmitter } from 'react-native';
import * as nativeBridge from './native';
import { cacheLocalClip, playClip, preloadLocal, hasTTS, speak, stopSpeaking, speakLocal, stopLocal, prepareLocal, speakPreparedLocal, discardPreparedLocal, synthesizeOnServer } from './native';
import { ToastAndroid } from 'react-native';
import { Settings } from '../types';

/** Module-level copy of the settings that matter for speaking, so the
 *  per-message hook does not need to thread settings through every bubble. */
let voiceConfig: Pick<Settings, 'ttsProvider' | 'ttsVoice' | 'ttsSpeed'> & { voiceServerUrl?: string } = {
  ttsProvider: 'device',
  ttsVoice: 0,
  ttsSpeed: 1,
};

/** Which voice engine is active (lets callers pick Devanagari vs Latin text). */
export const currentTtsProvider = () => voiceConfig.ttsProvider;

export function configureVoice(cfg: typeof voiceConfig) {
  voiceConfig = cfg;
}

/** Strip markdown so the engine reads prose, not formatting noise. */
function cleanForSpeech(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' code block ')
    // table separator rows (|---|---|) carry no meaning when spoken
    .replace(/^\s*\|?[\s:|-]{4,}\|?\s*$/gm, '')
    // remaining table cells read better as a list than as pipes
    .replace(/\|/g, ', ')
    .replace(/[*_#>`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 2500);
}

/** Turn a rejected native call into something worth showing the user. */
function describeSpeechError(e: any): string {
  const raw = String(e?.message ?? e ?? '');
  if (/localtts_/.test(raw)) {
    return 'The offline voice could not run on this phone - pick Device voice in Settings.';
  }
  if (/network|timeout|resolve host|connect/i.test(raw)) {
    return 'No network - check the connection';
  }
  return raw || 'Speech failed';
}

/**
 * Decide whether Devanagari text is Marathi (otherwise it is spoken as Hindi).
 * Script alone cannot tell them apart, so words are scored:
 *  - STRONG words exist only in Marathi (1 point each),
 *  - WEAK words are Marathi-leaning but also appear in everyday Hindi (0.5),
 *  - HINDI words exist only in Hindi.
 * Words that are plain Hindi too (धन्यवाद, बोला, नक्की, the letter ॲ) used to be
 * "strong Marathi cues", which sent ordinary Hindi replies to the Marathi voice.
 */
const MARATHI_STRONG = new Set([
  'आहे', 'आहेत', 'आहात', 'आहोत', 'नाही', 'नाहीत', 'मला', 'माझा', 'माझी', 'माझे', 'माझं', 'माझ्या',
  'तुम्ही', 'तुम्हाला', 'आम्ही', 'आम्हाला', 'आणि', 'कसं', 'कशी', 'काय', 'इथे', 'तिथे', 'म्हणजे',
  'झाले', 'झालं', 'झाली', 'असं', 'करायचं', 'पाहिजे', 'त्याला', 'याला', 'म्हणून', 'मी', 'मराठी',
  'मराठीत', 'तुमच्याशी', 'बरं', 'चालेल', 'सांगा', 'सांगतो', 'सांगते', 'कुठे', 'घ्या', 'द्या',
]);
const MARATHI_WEAK = new Set(['नक्की', 'कसे', 'असे', 'करा', 'होत']);
const HINDI_ONLY = new Set([
  'है', 'हैं', 'नहीं', 'मैं', 'आप', 'और', 'क्या', 'हूँ', 'हूं', 'था', 'थी', 'थे', 'रहा', 'रही', 'रहे',
  'लिए', 'कि', 'यह', 'वह', 'में', 'को', 'मुझे', 'हमें', 'तुम्हें', 'बहुत', 'गया', 'गई', 'किया',
  'दिया', 'लिया', 'करो', 'करें', 'करना', 'चाहिए', 'अभी', 'आपका', 'आपकी', 'आपके', 'मेरा', 'मेरी',
  'मेरे', 'उसने', 'इसने', 'कैसे', 'कहाँ', 'कौन', 'क्यों', 'लेकिन', 'क्योंकि', 'तो', 'भी', 'पूरा',
]);

function isMarathiText(text: string): boolean {
  // U+0964/0965 (danda) sit inside the Devanagari block; keep them out of words
  // so a sentence-final "है।" still matches "है".
  const words = text.match(/[\u0900-\u0963\u0966-\u097F]+/g) ?? [];
  let marathi = 0;
  let hindi = 0;
  for (const word of words) {
    if (MARATHI_STRONG.has(word)) marathi += 1;
    else if (MARATHI_WEAK.has(word)) marathi += 0.5;
    else if (HINDI_ONLY.has(word)) hindi += 1;
  }
  const hasLla = /[ळ]/u.test(text); // Marathi letter; Hindi does not use it
  if (hasLla && hindi <= 1) return true;
  if (marathi >= 1 && hindi === 0) return true;
  return marathi >= 2 && marathi > hindi;
}

/**
 * Voice routing for the existing "Hindi + English" setting:
 * Marathi -> Piper Marathi, Hindi -> Pratham, English -> Ryan.
 * Mixed text still follows the dominant script unless Marathi markers identify it.
 */
export function pickBilingualEngine(text: string): 'marathi' | 'hindi' | 'piper' {
  if (isMarathiText(text)) return 'marathi';
  const deva = (text.match(/[\u0900-\u097F]/g) ?? []).length;
  const latin = (text.match(/[A-Za-z]/g) ?? []).length;
  return deva > 0 && deva >= latin ? 'hindi' : 'piper';
}

/** Speak with whichever voice the user picked, under a caller-chosen id. */
function localVoiceFor(text: string): { engine: 'piper' | 'kitten' | 'hindi' | 'marathi'; voiceId: number } | null {
  const provider = voiceConfig.ttsProvider;
  if (provider === 'hindi') return { engine: pickBilingualEngine(text), voiceId: 0 };
  if (provider === 'piper' || provider === 'kitten') {
    return { engine: provider, voiceId: voiceConfig.ttsVoice };
  }
  return null;
}

/**
 * Saved phrases: text -> WAV path, keyed with the voice settings they were made
 * for. `warmPhrase` makes the file in the background (and loads the voice);
 * `cachedPhrase` is a synchronous lookup used at the moment of the wake word.
 */
const phraseClips = new Map<string, string>();
const phraseKey = (text: string) =>
  `${voiceConfig.ttsProvider}|${voiceConfig.ttsVoice}|${voiceConfig.ttsSpeed}|${text}`;

/**
 * Load the offline voice(s) the chosen provider can use, before the first answer.
 * "Hindi + English" speaks Hindi sentences with Pratham and English sentences with
 * Ryan, so both are loaded; otherwise a Hindi reply with one English sentence would
 * stall for seconds at that sentence while the English model loads.
 * Safe to call repeatedly: the native side loads each voice once.
 */
export function warmLocalVoices(): void {
  if (!hasTTS) return;
  const p = voiceConfig.ttsProvider;
  if (p === 'device') (nativeBridge as any).warmDeviceTts?.();
  const engines: Array<'piper' | 'kitten' | 'hindi'> =
    p === 'hindi' ? ['hindi', 'piper'] : p === 'piper' || p === 'kitten' ? [p] : [];
  // One after another: loading two 60 MB models at once only makes both slower.
  engines.reduce(
    (chain, e) => chain.then(() => preloadLocal(e)).catch(() => {}),
    Promise.resolve(),
  );
}

export function cachedPhrase(text: string): string | null {
  return phraseClips.get(phraseKey(text)) ?? null;
}

export async function warmPhrase(text: string): Promise<void> {
  const local = localVoiceFor(text);
  if (!local || !hasTTS) return;
  const key = phraseKey(text);
  if (phraseClips.has(key)) return;
  try {
    phraseClips.set(key, await cacheLocalClip(text, local.engine, local.voiceId, voiceConfig.ttsSpeed));
  } catch {}
}

const SERVER_CLIP = 'server:';

function serverVoice(text: string): string {
  const lang = pickBilingualEngine(text);
  return lang === 'marathi' ? 'mr-IN-AarohiNeural' : lang === 'hindi' ? 'hi-IN-SwaraNeural' : 'en-IN-NeerjaNeural';
}

/** Bumped by stopAllSpeech so a late server reply is never played. */
let stopGeneration = 0;
let lastServerToastAt = 0;

async function speakViaServer(text: string, utteranceId: string): Promise<void> {
  const mine = stopGeneration;
  try {
    const path = await synthesizeOnServer(voiceConfig.voiceServerUrl!, text, serverVoice(text));
    if (mine === stopGeneration) await playClip(path, utteranceId);
  } catch {
    if (mine !== stopGeneration) return;
    // Once per outage, not once per sentence: native now fails fast while the server is down.
    if (Date.now() - lastServerToastAt > 20000) {
      lastServerToastAt = Date.now();
      ToastAndroid.show('Voice Server nahi mila, phone ki awaaz chal rahi hai', ToastAndroid.SHORT);
    }
    speak(text, voiceConfig.ttsSpeed, utteranceId);
  }
}

export async function speakWithConfig(text: string, utteranceId: string): Promise<void> {
  const clean = cleanForSpeech(text);
  if (!clean) return;

  const local = localVoiceFor(clean);
  if (local) {
    await speakLocal(clean, local.engine, local.voiceId, voiceConfig.ttsSpeed, utteranceId);
    return;
  }
  if (voiceConfig.ttsProvider === 'server' && voiceConfig.voiceServerUrl) {
    await speakViaServer(clean, utteranceId);
    return;
  }
  speak(clean, voiceConfig.ttsSpeed, utteranceId);
}

/** Pre-synthesize one future sentence; device TTS continues using its own queue. */
async function prepareSpeechChunk(text: string): Promise<string | null> {
  const clean = cleanForSpeech(text);
  if (!clean) return null;
  // Fetch the next sentence's audio while the current one is still playing.
  if (voiceConfig.ttsProvider === 'server' && voiceConfig.voiceServerUrl) {
    return SERVER_CLIP + (await synthesizeOnServer(voiceConfig.voiceServerUrl, clean, serverVoice(clean)));
  }
  const local = localVoiceFor(clean);
  if (!local) return null;
  return prepareLocal(clean, local.engine, local.voiceId, voiceConfig.ttsSpeed);
}

/**
 * One-speaker-at-a-time TTS state.
 *
 * Every event from the native side carries the utterance id we handed it, so a
 * "finished" event for an utterance we already replaced can never be mistaken
 * for the end of the speech that is currently playing. That was the bug that
 * flipped the speaker button back to "speak" mid-sentence: every tap restarted
 * the answer from the top, so it looked impossible to stop.
 */

/** message id currently being read aloud, for the bubble button state */
let currentMessage: string | null = null;
/** native utterance id we are waiting on */
let activeUtterance: string | null = null;
/** one-shot success / failure callbacks per utterance */
const waiters = new Map<string, () => void>();
const errorHandlers = new Map<string, (message: string) => void>();
/** one-shot "audio actually started" callbacks per utterance */
const startHandlers = new Map<string, () => void>();
/** Device engines start within a beat; silence this long is a real failure. */
const START_TIMEOUT_MS = 2500;
/** Offline neural voices synthesize on the CPU first, so they get longer. */
const NEURAL_START_TIMEOUT_MS = 30000;
let seq = 0;

const nextId = () => `amitai-${Date.now()}-${++seq}`;

const listeners = new Set<() => void>();
const notify = () => listeners.forEach(fn => fn());

/**
 * End one utterance. A failure runs the error callback instead of the
 * completion callback, so callers never mistake a broken engine for a finished
 * answer (voice mode would otherwise advance on silence).
 */
function settle(id: string, failure?: string) {
  const onDone = waiters.get(id);
  const onError = errorHandlers.get(id);
  waiters.delete(id);
  errorHandlers.delete(id);
  startHandlers.delete(id);

  if (activeUtterance === id) {
    activeUtterance = null;
    currentMessage = null;
    notify();
  }
  progressHandlers.delete(id);

  if (failure !== undefined) onError?.(failure);
  else onDone?.();
}

DeviceEventEmitter.addListener('AmitVoiceSpeakingStart', (e: any) => {
  const id = typeof e?.id === 'string' ? e.id : activeUtterance;
  if (!id) return;
  const onStart = startHandlers.get(id);
  if (!onStart) return;
  startHandlers.delete(id);
  onStart();
});

/** Progress of the utterance currently playing, 0..1. */
export type SpeechProgress = { fraction: number };
const progressHandlers = new Map<string, (p: SpeechProgress) => void>();

/**
 * Word-by-word follow along: native reports the player position while the
 * offline voice speaks, so the transcript can scroll with the audio instead of
 * guessing. Device TTS has no position API; callers fall back to a timer.
 */
export function watchSpeechProgress(id: string, cb: (p: SpeechProgress) => void): () => void {
  progressHandlers.set(id, cb);
  return () => {
    if (progressHandlers.get(id) === cb) progressHandlers.delete(id);
  };
}

DeviceEventEmitter.addListener('AmitVoiceProgress', (e: any) => {
  const id = typeof e?.id === 'string' ? e.id : null;
  if (!id) return;
  const cb = progressHandlers.get(id);
  if (!cb) return;
  const duration = Number(e?.duration) || 0;
  if (duration <= 0) return;
  const position = Number(e?.position) || 0;
  cb({ fraction: Math.max(0, Math.min(1, position / duration)) });
});

DeviceEventEmitter.addListener('AmitVoiceSpeakingEnd', (e: any) => {
  const id = typeof e?.id === 'string' ? e.id : null;
  if (id) {
    settle(id);
    return;
  }
  // Older bridges send no id: treat it as the end of whatever is playing.
  if (activeUtterance) settle(activeUtterance);
});

DeviceEventEmitter.addListener('AmitVoiceError', (e: any) => {
  // Recognition failures arrive on this same event. A silence timeout while the
  // mic is open for barge-in says nothing about the answer being spoken, but it
  // used to settle the utterance — cutting voice mode out of "speaking" in the
  // middle of an answer. Native builds tag the source; an untagged event is a
  // recogniser error when it carries a recogniser code, which TTS never sends.
  if (e?.source === 'stt') return;
  if (e?.source !== 'tts' && typeof e?.code === 'number') return;

  const message = e?.message ?? 'Speech failed';
  const id = typeof e?.id === 'string' ? e.id : activeUtterance;
  if (id) settle(id, message);
  else notify();
});

export function isSpeakingMessage(id: string): boolean {
  return currentMessage === id;
}

/** Cut everything: native engines, UI state, and any pending continuation. */
export function stopAllSpeech() {
  stopGeneration++;
  const id = activeUtterance;
  activeUtterance = null;
  currentMessage = null;
  // While stopping, a queued continuation (e.g. voice mode's "listen again")
  // must NOT fire — the user asked for silence.
  if (id) {
    waiters.delete(id);
    errorHandlers.delete(id);
    startHandlers.delete(id);
    progressHandlers.delete(id);
  }
  // Chained device sentences have their own ids; none of them may fire after a stop.
  waiters.clear();
  errorHandlers.clear();
  startHandlers.clear();
  progressHandlers.clear();
  notify();
  stopSpeaking();
  stopLocal();
}

/**
 * Speak `text` outside the chat bubbles (voice mode, settings preview).
 *
 * `onDone` runs only if the speech finishes on its own — never after a stop or
 * a failure — so an interruption cannot restart the conversation loop, and a
 * broken engine reports the reason instead of hanging in "speaking".
 */
export function speakAloud(
  text: string,
  onDone?: () => void,
  onError?: (message: string) => void,
  onStart?: () => void,
  preparedId?: string | null,
  clipPath?: string | null,
): string {
  // One speaker: anything previously pending is stale.
  waiters.clear();
  errorHandlers.clear();
  startHandlers.clear();

  const id = nextId();
  if (onDone) waiters.set(id, onDone);
  if (onError) errorHandlers.set(id, onError);
  activeUtterance = id;

  // The neural voices need a few seconds to synthesize before anything plays.
  const neural = voiceConfig.ttsProvider !== 'device';
  if (onStart) startHandlers.set(id, onStart);
  else startHandlers.set(id, () => {}); // watchdog only

  const startPromise = clipPath
    ? playClip(clipPath, id).catch(() => speakWithConfig(text, id))
    : preparedId?.startsWith(SERVER_CLIP)
      ? playClip(preparedId.slice(SERVER_CLIP.length), id).catch(() => speakWithConfig(text, id))
      : preparedId
      ? speakPreparedLocal(preparedId, id)
      : speakWithConfig(text, id);
  startPromise.catch(e => settle(id, describeSpeechError(e)));

  setTimeout(() => {
    if (!startHandlers.has(id)) return; // it started (or was stopped)
    settle(
      id,
      neural
        ? 'The offline voice could not run on this phone - pick Device voice in Settings.'
        : 'The voice engine is not playing audio - open Settings › Text-to-speech and install a voice.',
    );
  }, neural ? NEURAL_START_TIMEOUT_MS : START_TIMEOUT_MS);

  return id;
}


/**
 * Incremental sentence queue for voice mode. Text can arrive while the current
 * sentence is being synthesized/played; only one native utterance is active.
 * Cancelling the queue is separate from stopAllSpeech so callers can invalidate
 * pending chunks before stopping the current native utterance.
 */
export type SpeechQueue = {
  enqueue: (text: string) => void;
  finish: () => void;
  cancel: () => void;
};

/**
 * Device voice: every sentence goes straight into the phone engine's own queue
 * (QUEUE_ADD) the moment it is ready. The engine starts sentence N+1 as soon as N
 * ends, so there is no pause while "finished" travels to JS and the next sentence
 * travels back, and the first sentence starts with no queue hop at all.
 */
function createDeviceChainQueue(
  onDone: () => void,
  onError: (message: string) => void,
  onStart: (utteranceId: string, text: string) => void,
): SpeechQueue {
  let closed = false;
  let cancelled = false;
  let started = false;
  let first = true;
  let outstanding = 0;

  const maybeDone = () => {
    if (!cancelled && closed && outstanding === 0) onDone();
  };

  const bridge = nativeBridge as any;

  return {
    enqueue(text) {
      if (cancelled || closed) return;
      const clean = cleanForSpeech(text);
      if (!clean) return;
      const isFirst = first;
      first = false;
      outstanding++;
      const id = nextId();
      waiters.set(id, () => {
        outstanding--;
        maybeDone();
      });
      errorHandlers.set(id, message => {
        if (cancelled) return;
        cancelled = true;
        onError(message);
      });
      startHandlers.set(id, () => {
        if (!started && !cancelled) {
          started = true;
          onStart(id, clean);
        }
      });
      if (isFirst) {
        // One speaker: anything previously pending is stale.
        activeUtterance = id;
        bridge.speak(clean, voiceConfig.ttsSpeed, id);
        setTimeout(() => {
          if (!startHandlers.has(id)) return;
          settle(id, 'The voice engine is not playing audio - open Settings › Text-to-speech and install a voice.');
        }, START_TIMEOUT_MS);
      } else {
        bridge.speakQueued(clean, voiceConfig.ttsSpeed, id);
      }
    },
    finish() {
      if (cancelled || closed) return;
      closed = true;
      maybeDone();
    },
    cancel() {
      cancelled = true;
    },
  };
}

export function createSpeechQueue(
  onDone: () => void,
  onError: (message: string) => void,
  onStart: (utteranceId: string, text: string) => void,
): SpeechQueue {
  if (voiceConfig.ttsProvider === 'device' && hasTTS && (nativeBridge as any).hasQueuedTts) {
    // First call of a turn: forget handlers of the previous turn.
    waiters.clear();
    errorHandlers.clear();
    startHandlers.clear();
    return createDeviceChainQueue(onDone, onError, onStart);
  }
  const pending: string[] = [];
  let closed = false;
  let cancelled = false;
  let playing = false;
  let currentStarted = false;
  let started = false;
  let preparing = false;
  let preparingText: string | null = null;
  let prepared: { text: string; id: string } | null = null;

  const discardPrepared = () => {
    if (prepared) discardPreparedLocal(prepared.id);
    prepared = null;
  };

  const prepareNext = () => {
    if (cancelled || !playing || !currentStarted || preparing || prepared || pending.length === 0) return;
    const nextText = pending[0];
    preparing = true;
    preparingText = nextText;
    prepareSpeechChunk(nextText).then(id => {
      preparing = false;
      preparingText = null;
      if (!id) {
        // Device TTS or an older native binary: continue with the normal path.
        pump();
        return;
      }
      if (cancelled || pending[0] !== nextText) {
        discardPreparedLocal(id);
        pump();
        return;
      }
      prepared = { text: nextText, id };
      pump();
    }).catch(() => {
      // Preparation is an optimization. If it fails, synthesize normally when
      // this sentence reaches the front; the regular error path remains intact.
      preparing = false;
      preparingText = null;
      pump();
    });
  };

  const pump = () => {
    if (cancelled || playing) return;
    const next = pending[0];
    if (!next) {
      if (closed) onDone();
      return;
    }
    if (preparing && preparingText === next) return;

    pending.shift();
    const preparedId = prepared?.text === next ? prepared.id : null;
    if (preparedId) prepared = null;
    playing = true;
    currentStarted = false;
    let utteranceId = '';
    utteranceId = speakAloud(
      next,
      () => {
        playing = false;
        currentStarted = false;
        pump();
      },
      message => {
        if (cancelled) return;
        cancelled = true;
        pending.length = 0;
        discardPrepared();
        onError(message);
      },
      () => {
        currentStarted = true;
        if (!started) {
          started = true;
          onStart(utteranceId, next);
        }
        // The current chunk has finished synthesis and is now playing from a
        // WAV, so sherpa can safely synthesize exactly one next chunk.
        prepareNext();
      },
      preparedId,
    );
    // If text arrives while this chunk is already playing, enqueue() also
    // calls prepareNext() and starts the background synthesis promptly.
  };

  return {
    enqueue(text) {
      if (cancelled || closed) return;
      const clean = text.trim();
      if (!clean) return;
      pending.push(clean);
      if (playing) prepareNext();
      else pump();
    },
    finish() {
      if (cancelled || closed) return;
      closed = true;
      pump();
    },
    cancel() {
      cancelled = true;
      pending.length = 0;
      discardPrepared();
    },
  };
}

export function useSpeech(
  id: string,
  text: string,
  onError?: (message: string) => void,
  enabled = true,
) {
  const [, force] = useReducer((n: number) => n + 1, 0);

  useEffect(() => {
    const fn = () => force();
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  }, []);

  const speaking = currentMessage === id;

  const toggle = () => {
    if (!hasTTS) return;
    if (speaking) {
      stopAllSpeech();
      return;
    }
    // Stop anything else first, then claim the UI synchronously so the button
    // shows "stop" immediately — not after a round-trip through the bridge.
    stopAllSpeech();
    const utter = nextId();
    activeUtterance = utter;
    currentMessage = id;
    if (onError) errorHandlers.set(utter, onError);
    notify();

    speakWithConfig(text, utter).catch(e => settle(utter, describeSpeechError(e)));

    // Safety net: if the engine never reports back (some OEMs drop the
    // callback), don't leave the UI stuck in the "stop" state forever.
    const mine = id;
    const words = Math.max(1, Math.ceil(text.split(/\s+/).length / 2.5));
    setTimeout(() => {
      if (currentMessage === mine) {
        stopAllSpeech();
      }
    }, Math.min(180000, words * 1000 + 4000));
  };

  return { speaking, toggle, enabled: enabled && hasTTS };
}

