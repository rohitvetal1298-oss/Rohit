import React, { useCallback, useEffect, useRef, useState, useMemo } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import Ionicons from '@react-native-vector-icons/ionicons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme, font, radius, space, ThemeColors } from '../theme';
import {
  cancelListening,
  hasGeminiLiveAudio,
  hasSTT,
  isServerSttBusy,
  requestMicrophonePermission,
  startListening,
  stopListening,
  VoiceError,
} from '../lib/native';
import { cachedPhrase, currentTtsProvider, createSpeechQueue, warmLocalVoices, speakAloud, stopAllSpeech, watchSpeechProgress } from '../lib/speech';
import type { SpeechQueue } from '../lib/speech';
import { VoiceHud } from '../components/VoiceHud';
import { TranscriptCard } from '../components/TranscriptCard';
import { leaveApp, onHoldResume, onVoiceCallAction, startHoldListening, startVoiceCall, stopHoldListening, stopVoiceCall } from '../lib/assistant';
import { isRealUserSpeech, isSpeakerEcho, isStopWord } from '../lib/barge';
import { isExitCommand, parseHoldCommand, parseVoiceEngineSwitch } from '../lib/voiceCommands';
import { takeSpeechChunks } from '../lib/speechChunks';
import { GeminiLiveAudioController } from '../lib/geminiLiveAudioController';
import { attachTalkAiGeminiController, detachTalkAiGeminiController, setTalkAiVoiceModeEngine } from '../lib/talkAiGeminiSession';
import { parseTalkAiVoiceControl } from '../lib/talkAiVoiceCommands';
import { JARVIS_SERVER_DOWN, pingJarvis } from '../lib/chatMockVoice';
import type { GeminiLiveConnectionState } from '../lib/GeminiLiveSessionManager';


type Phase = 'listening' | 'thinking' | 'speaking' | 'paused' | 'error';
type VoiceEngine = 'standard' | 'gemini' | 'jarvis';

const ENGINE_LABEL: Record<VoiceEngine, string> = {
  standard: 'Standard Voice',
  gemini: 'Gemini Live',
  jarvis: 'Jarvis Live (GPT)',
};
const handOverStatus = (e: VoiceEngine) => `आपके आदेश पर ${ENGINE_LABEL[e]} चालू हो रहा है…`;

/** ERROR_SPEECH_TIMEOUT / ERROR_NO_MATCH — silence, not a broken mic. */
const SILENCE_CODES = [6, 7];

/** Recogniser failures (not silence) retried before the call is ended cleanly. */
const MAX_LISTEN_RETRIES = 40;
/** Error-state recoveries (mic, network, Gemini) before the call is ended cleanly. */
const MAX_RECOVERIES = 40;
/** No recogniser callback at all for this long while "listening" = a dead mic; reopen it. */
const LISTEN_WATCHDOG_MS = 25000;
/** What the assistant is asked after "Jarvis, kya keh rahe the". */
const REPEAT_PROMPT = 'आप अभी क्या कह रहे थे? अपनी पिछली बात संक्षेप में फिर से बताइए।';

/**
 * The mic stays closed while the answer plays.
 *
 * Opening the recogniser mid-playback makes the system switch audio routing to
 * "communication", which on many phones (Xiaomi/MIUI especially) kills the
 * MediaPlayer track after a fraction of a second — long answers simply stopped.
 * The tap on the orb still interrupts, and the
 * recognised side effects of echo are gone with it.
 */
const BARGE_IN = false;

/**
 * Hands-free conversation loop with instant barge-in / interruption:
 *
 *   listen → final transcript → ask the model → speak the answer → listen again
 *
 * If the user interrupts while the assistant is speaking or thinking:
 *  - TTS audio is cut instantly.
 *  - Old in-flight responses are strictly discarded via queryEpoch counter.
 *  - The microphone stays focused on the user's new query.
 */

export function VoiceMode({
  onClose,
  onAsk,
  onGeminiExchange,
  onOpenTalkAiDashboard,
  voiceLabel,
  initialEngine = 'standard',
}: {
  /** Engine the call opens with. The wake word asks for 'gemini'; the call icon keeps 'standard'. 'jarvis' = GPT via ChatMock. */
  initialEngine?: VoiceEngine;
  onClose: () => void;
  /** `via: 'jarvis'` sends the same turn (same tools and memory) to the GPT / ChatMock route. */
  onAsk: (text: string, onDelta?: (delta: string) => void, via?: 'jarvis') => Promise<string>;
  onGeminiExchange?: (userText: string, assistantText: string) => void;
  onOpenTalkAiDashboard?: () => void;
  voiceLabel: string;
}) {
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const [phase, setPhase] = useState<Phase>('listening');
  const [engine, setEngine] = useState<VoiceEngine>(
    initialEngine === 'gemini' && hasGeminiLiveAudio ? 'gemini' : initialEngine === 'jarvis' ? 'jarvis' : 'standard',
  );
  // Read by long-lived callbacks (recogniser handlers, barge-in) that must see the live engine.
  const engineRef = useRef<VoiceEngine>(engine);
  engineRef.current = engine;
  useEffect(() => {
    // Jarvis owns no Gemini socket: for Talk AI it is just another Standard-style call.
    setTalkAiVoiceModeEngine(engine === 'gemini' ? 'gemini' : 'standard');
    return () => setTalkAiVoiceModeEngine(null);
  }, [engine]);
  const [geminiStatus, setGeminiStatus] = useState('');
  const [geminiRestart, setGeminiRestart] = useState(false);
  const geminiControllerRef = useRef<GeminiLiveAudioController | null>(null);
  const geminiExchangeRef = useRef(onGeminiExchange);
  geminiExchangeRef.current = onGeminiExchange;
  const geminiInputActiveRef = useRef(false);
  const geminiInputTextRef = useRef('');
  const engineSwitchingRef = useRef(false);
  const geminiOutputActiveRef = useRef(false);
  const [heard, setHeard] = useState('');
  /** "Ruko": the call stays open, the assistant stays silent until "bolo Jarvis". */
  const [held, setHeld] = useState(false);
  const heldRef = useRef(false);
  /**
   * Who listens during a hold:
   *  'vosk'    the wake-word engine (offline, light) - the call's recogniser lets go of the mic
   *  'pending' hold just started, the choice is being made
   *  'js'      wake word is off/missing, so the call's own recogniser keeps listening
   *  'none'    not on hold
   */
  const holdModeRef = useRef<'none' | 'pending' | 'vosk' | 'js'>('none');
  const [reply, setReply] = useState('');
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const alive = useRef(true);
  const phaseRef = useRef<Phase>('listening');
  const handlerRef = useRef<((t: string, final: boolean) => void) | null>(null);
  const safety = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** cleanup for the mic kept open while the answer is being spoken */
  const bargeStop = useRef<(() => void) | null>(null);
  /** Sequence counter for queries; incremented on interruption to drop stale responses */
  const queryEpoch = useRef(0);
  const speechQueueRef = useRef<SpeechQueue | null>(null);
  /** User tapped the orb to stop listening: do not auto-reopen the mic. */
  const pausedRef = useRef(false);
  /** Muted from the call card: the mic stays closed until Unmute. */
  const mutedRef = useRef(false);
  /** The last answer we spoke — used to recognise the speaker's own echo. */
  const lastSpokenRef = useRef('');
  /** Stop functions for the transcript follow-along (native events + timer). */
  const followStop = useRef<(() => void) | null>(null);

  const stopFollow = useCallback(() => {
    followStop.current?.();
    followStop.current = null;
  }, []);

  /**
   * Follow the voice word by word.
   *
   * The offline engines report the real player position. Device TTS has no such
   * API, so if no position arrives shortly after playback starts, a timer
   * advances at a human reading pace instead — the transcript still moves, it
   * just cannot be frame-accurate.
   */
  const followAlong = useCallback(
    (utterId: string, answer: string) => {
      stopFollow();
      let native = false;
      const unwatch = watchSpeechProgress(utterId, p => {
        native = true;
        setProgress(p.fraction);
      });
      const startedAt = Date.now();
      const estimate = Math.max(1400, answer.length * 62);
      const timer = setInterval(() => {
        if (native) return;
        setProgress(Math.min(0.98, (Date.now() - startedAt) / estimate));
      }, 150);
      followStop.current = () => {
        unwatch();
        clearInterval(timer);
      };
    },
    [stopFollow],
  );
  /** When that answer stopped playing: the echo guard only applies for a beat
   *  afterwards, because after that the speaker cannot still be heard. */
  const lastSpokenAt = useRef(0);
  /** A question said over the answer; asked as soon as the answer ends. */
  const pendingQuery = useRef('');
  /** Last question, so a recogniser that reports twice does not ask twice. */
  const lastQueryRef = useRef('');
  const lastQueryAt = useRef(0);
  /** Consecutive silent timeouts — never fatal, just used to stop hinting. */
  const listenedQuiet = useRef(0);
  /** A final transcript arrived for the current listen cycle. */
  const gotFinal = useRef(false);
  /** Rapid timeout restarts are capped so a broken mic cannot spin. */
  const listenAttempts = useRef(0);
  /** Error-state recoveries since the last real exchange. */
  const recoverCount = useRef(0);
  /** Last time the recogniser did anything; a long gap means a dead mic. */
  const lastListenEventAt = useRef(Date.now());
  /** Handler + restart hook for the mic that stays open during playback. */
  const bargeHandlerRef = useRef<((t: string, final: boolean) => void) | null>(null);
  const bargeErrRef = useRef<((e: VoiceError) => void) | null>(null);
  const restartBarge = useRef<() => void>(() => {});

  /** Give the mic back to the call after a hold that Vosk was listening through. */
  const resumeMicAfterHold = () => {
    if (!alive.current || heldRef.current || mutedRef.current) return;
    if (engine === 'gemini') {
      void geminiControllerRef.current
        ?.resumeCapture()
        .then(() => {
          if (alive.current && geminiControllerRef.current?.isConnected()) setPhaseBoth('listening');
        })
        .catch(e => setError(e?.message || 'माइक्रोफोन शुरू नहीं हुआ।'));
    } else {
      pausedRef.current = false;
      listenRef.current();
    }
  };

  /**
   * "Ruko" / "bolo Jarvis".
   *
   * During a hold the call's own recogniser (Android, or Gemini's mic) lets go
   * of the mic and the offline wake-word engine (Vosk) listens for "Jarvis".
   * If the wake word is off or its model is missing, the call's recogniser
   * keeps listening instead (mode 'js'), as before.
   */
  const setHold = (on: boolean) => {
    heldRef.current = on;
    setHeld(on);
    geminiControllerRef.current?.setHold(on);
    if (on) {
      // Cut whatever is playing right now.
      queryEpoch.current++;
      pendingQuery.current = '';
      speechQueueRef.current?.cancel();
      speechQueueRef.current = null;
      stopAllSpeech();
      setHeard('');
      setProgress(0);
      if (holdModeRef.current !== 'none') return;
      holdModeRef.current = 'pending';
      void (async () => {
        // Release the call's mic first, then hand it to Vosk.
        cancelListening();
        await geminiControllerRef.current?.pauseCapture().catch(() => {});
        await new Promise<void>(r => setTimeout(r, 350));
        const ok = await startHoldListening();
        if (!alive.current || !heldRef.current) {
          if (ok) void stopHoldListening();
          return;
        }
        if (ok) {
          holdModeRef.current = 'vosk';
          return;
        }
        // No wake-word engine: the call's recogniser keeps listening for "bolo Jarvis".
        holdModeRef.current = 'js';
        if (engine === 'gemini') {
          void geminiControllerRef.current?.resumeCapture().catch(() => {});
        } else {
          pausedRef.current = false;
          listenRef.current();
        }
      })();
      return;
    }
    const was = holdModeRef.current;
    holdModeRef.current = 'none';
    if (was === 'vosk' || was === 'pending') {
      void stopHoldListening();
      // Vosk needs a moment to let go of the mic before the call takes it back.
      setTimeout(resumeMicAfterHold, 400);
    }
  };

  const setPhaseBoth = (p: Phase) => {
    phaseRef.current = p;
    setPhase(p);
  };

  // `think` and `listen` call each other, so each holds a ref to the other.
  const thinkRef = useRef<(text: string) => void>(() => {});
  const listenRef = useRef<() => void>(() => {});

  /**
   * Quiet-room timeouts are normal (the recogniser ends the session after a
   * few silent seconds). Keeping the loop alive and reopening the mic is the
   * whole point of hands-free mode — it must not turn into a red error that
   * makes the screen look broken. Only genuine failures (no recogniser, mic
   * busy, permission) get the error state, and the message now says which.
   */
  const handleRecognitionError = useCallback((err: VoiceError) => {
    if (!alive.current || pausedRef.current) return;
    lastListenEventAt.current = Date.now();

    if (phaseRef.current === 'speaking') {
      setTimeout(() => restartBarge.current(), 220);
      return;
    }
    if (phaseRef.current !== 'listening' || gotFinal.current) return;

    const silence = err.code !== undefined && SILENCE_CODES.includes(err.code);
    if (silence) {
      listenedQuiet.current++;
      if (listenedQuiet.current === 3) setHeard('');
      setTimeout(() => {
        if (alive.current && phaseRef.current === 'listening' && !gotFinal.current) {
          listenRef.current();
        }
      }, 60);
      return;
    }

    if (listenAttempts.current >= MAX_LISTEN_RETRIES) {
      setError(
        err.message || 'Microphone unavailable - check the app mic permission',
      );
      // Out of retries: the recovery effect ends the call cleanly (mic and call
      // card released) so the wake word can start a fresh one.
      recoverCount.current = MAX_RECOVERIES;
      setPhaseBoth('error');
      return;
    }
    listenAttempts.current++;
    const backoff = Math.min(400 + listenAttempts.current * 150, 2500);
    setTimeout(() => {
      if (alive.current && phaseRef.current === 'listening' && !gotFinal.current) {
        listenRef.current();
      }
    }, backoff);
  }, []);

  /**
   * A recognition session can end without a usable question — on the speaker's
   * own tail, or on a duplicate final. Nothing reports an error in that case,
   * so without this the microphone stays shut while the screen still reads
   * "listening…" and the assistant silently stops answering for the rest of
   * the call.
   */
  const reopenMic = useCallback(() => {
    lastListenEventAt.current = Date.now();
    setTimeout(() => {
      if (!alive.current || pausedRef.current) return;
      if (phaseRef.current !== 'listening' || gotFinal.current) return;
      listenRef.current();
    }, 100);
  }, []);

  const listen = useCallback(async () => {
    if (!alive.current) return;
    // On hold, Vosk owns the mic (or is about to): never reopen the recogniser under it.
    if (heldRef.current && holdModeRef.current !== 'js') return;
    if (mutedRef.current) {
      pausedRef.current = true;
      setHeard('');
      setPhaseBoth('paused');
      return;
    }
    setPhaseBoth('listening');
    setHeard('');
    setError(null);
    gotFinal.current = false;
    pausedRef.current = false;
    lastListenEventAt.current = Date.now();

    const handler = (text: string, final: boolean) => {
      if (!alive.current) return;
      lastListenEventAt.current = Date.now();

      // The loudspeaker bleeds into the mic for a moment after each answer.
      // Without this guard the assistant's own tail came back as a fresh
      // question, so it answered itself and spoke again — forever. It has to
      // stay narrow, though: comparing each new question with the whole
      // previous answer threw away every follow-up that shared an ordinary
      // word ("what", "is", "the") with it.
      if (
        text &&
        isSpeakerEcho(text, lastSpokenRef.current, Date.now() - lastSpokenAt.current)
      ) {
        if (final) reopenMic();
        return;
      }

      // "Ruko" / "bolo Jarvis": while held, only the resume phrase is acted on.
      const hold = final ? parseHoldCommand(text) : null;
      if (heldRef.current) {
        if (final) {
          if (hold === 'resume' || hold === 'resume_repeat') {
            setHold(false);
            lastQueryRef.current = text.trim();
            lastQueryAt.current = Date.now();
            if (hold === 'resume_repeat') {
              gotFinal.current = true;
              handlerRef.current = null;
              thinkRef.current(REPEAT_PROMPT);
              return;
            }
          }
          reopenMic();
        }
        return;
      }
      if (hold === 'hold') {
        setHold(true);
        lastQueryRef.current = text.trim();
        lastQueryAt.current = Date.now();
        reopenMic();
        return;
      }

      setHeard(text);
      if (final && text.trim()) {
        const said = text.trim();
        const now = Date.now();
        // Some recognisers deliver the same final twice: ask the model once.
        if (
          said.toLowerCase() === lastQueryRef.current.toLowerCase() &&
          now - lastQueryAt.current < 5000
        ) {
          reopenMic();
          return;
        }
        lastQueryRef.current = said;
        lastQueryAt.current = now;
        gotFinal.current = true;
        listenAttempts.current = 0;
        listenedQuiet.current = 0;
        handlerRef.current = null;
        // "Stop": leave live mode and the app; the wake word brings it back.
        if (isExitCommand(said)) {
          exitRef.current();
          return;
        }
        const requested = parseVoiceEngineSwitch(said, engineRef.current);
        if (requested && requested !== engineRef.current) {
          // Spoken hand-over: Gemini Live, Jarvis Live (GPT) or Standard Voice.
          mutedRef.current = false;
          pausedRef.current = false;
          setGeminiStatus(handOverStatus(requested));
          setPhaseBoth('thinking');
          setEngine(requested);
          return;
        }
        if (requested) {
          // Already on that mode: acknowledge and keep listening.
          setGeminiStatus(`${ENGINE_LABEL[requested]} पहले से चालू है`);
          reopenMic();
          return;
        }
        thinkRef.current(said);
      }
    };
    handlerRef.current = handler;

    const started = await startListening(
      handler,
      handleRecognitionError,
      () => {
        if (alive.current && phaseRef.current === 'listening' && !gotFinal.current) {
          reopenMic();
        }
      },
    );
    if (!started && alive.current) {
      // Not an instant failure: the recogniser is often just busy for a moment.
      handleRecognitionError({ message: 'Microphone unavailable - check the app mic permission' });
    }
  }, [engine, handleRecognitionError, reopenMic]);

  listenRef.current = () => {
    listen().catch(() => {});
  };

  /** Stop background barge listening */
  const stopBarge = () => {
    if (bargeStop.current) {
      bargeStop.current();
      bargeStop.current = null;
    }
  };

  /** Open mic while answer is being spoken for seamless barge-in interruption */
  const startBarge = useCallback((spoken: string) => {
    if (!hasSTT || !BARGE_IN) return;
    /** Audio just started: the loudest, most mis-recognised moment. */
    const openedAt = Date.now();

    const handler = (text: string, final: boolean) => {
      if (!alive.current || !text) return;
      // Don't let the first noisy fragment of the answer silence it.
      if (Date.now() - openedAt < 500) return;

      if (!isRealUserSpeech(text, lastSpokenRef.current || spoken)) {
        // The speaker's own words, not an interruption. If the session ended on
        // them, open the mic again so barge-in keeps working for the whole
        // answer instead of going deaf until the answer finishes.
        if (final) setTimeout(() => restartBarge.current(), 220);
        return;
      }

      // Only an explicit command may cut the answer short. Anything else said
      // during playback is remembered and asked the moment the answer ends.
      // Cutting on a guessed or half-heard phrase is what silenced replies:
      // the recogniser's own noisy echo was often "real speech" by the old
      // rule, so the answer died after a few words with only text left on
      // screen.
      // "Stop" while it is talking: cut the voice and leave the app.
      if (isExitCommand(text) && (final || isStopWord(text))) {
        speechQueueRef.current?.cancel();
        speechQueueRef.current = null;
        stopAllSpeech();
        exitRef.current();
        return;
      }

      if (!isStopWord(text)) {
        setHeard(text);
        // "Gemini Live / Jarvis Live ko bulao" said while the answer is still playing: hand over now.
        const handOver = final ? parseVoiceEngineSwitch(text, engineRef.current) : null;
        if (handOver && handOver !== engineRef.current) {
          queryEpoch.current++;
          speechQueueRef.current?.cancel();
          speechQueueRef.current = null;
          stopBarge();
          mutedRef.current = false;
          pausedRef.current = false;
          pendingQuery.current = '';
          setGeminiStatus(handOverStatus(handOver));
          setPhaseBoth('thinking');
          setEngine(handOver);
          return;
        }
        if (final) {
          if (phaseRef.current === 'speaking') {
            pendingQuery.current = text.trim(); // asked when the answer ends
          } else {
            // The answer was already cut (a "stop" a moment ago): ask now.
            stopBarge();
            thinkRef.current(text.trim());
          }
        }
        return;
      }

      // "stop" / "wait" / "no": cut the audio now.
      queryEpoch.current++; // Invalidate previous query immediately so it never speaks
      speechQueueRef.current?.cancel();
      speechQueueRef.current = null;
      stopAllSpeech();
      setPhaseBoth('listening');
      setHeard(text);

      if (!final) return; // the cut already happened; wait for the utterance to end
      // Never ask the model to answer the word "stop".
      stopBarge();
      listenRef.current();
    };

    // Keep the handler so the mic can be re-opened after a silence timeout
    // instead of going deaf for the rest of the answer.
    const onBargeError = (err: VoiceError) => {
      if (!alive.current) return;
      const silence = err.code !== undefined && SILENCE_CODES.includes(err.code);
      if (phaseRef.current === 'speaking') {
        if (silence) setTimeout(() => restartBarge.current(), 220);
        return; // a real failure while speaking: keep the answer going
      }
      // The answer was cut with a stop word, so this session is now the
      // listening one and must recover like any other listen session.
      if (phaseRef.current === 'listening' && silence) listenRef.current();
    };

    bargeHandlerRef.current = handler;
    bargeErrRef.current = onBargeError;
    restartBarge.current = () => {
      if (!alive.current || phaseRef.current !== 'speaking') return;
      const h = bargeHandlerRef.current;
      if (h) void startListening(h, bargeErrRef.current ?? undefined, undefined, true);
    };

    handlerRef.current = handler;
    void startListening(handler, onBargeError, undefined, true);
    bargeStop.current = () => {
      // cancel, not stop: stopListening() delivers a last recognition result,
      // which could ask the model the same question a second time.
      cancelListening();
      handlerRef.current = null;
      bargeHandlerRef.current = null;
    };
  }, []);

  const think = useCallback(
    async (text: string) => {
      if (!alive.current) return;
      const epoch = ++queryEpoch.current;
      recoverCount.current = 0;
      listenAttempts.current = 0;
      pendingQuery.current = '';
      speechQueueRef.current?.cancel();
      speechQueueRef.current = null;
      setPhaseBoth('thinking');
      setReply('');
      setProgress(0);

      let streamedText = '';
      let speechBuffer = '';
      let firstPlaybackStarted = false;
      let firstChunkTaken = false;
      let queueFinished = false;
      let queueFailed = false;

      const completeSpeech = () => {
        if (!alive.current || queryEpoch.current !== epoch || !queueFinished) return;
        speechQueueRef.current = null;
        if (safety.current) clearTimeout(safety.current);
        stopFollow();
        setProgress(1);
        stopBarge();
        lastSpokenAt.current = Date.now();
        const pending = pendingQuery.current;
        pendingQuery.current = '';
        setTimeout(() => {
          if (!alive.current || phaseRef.current !== 'speaking' || queryEpoch.current !== epoch) return;
          if (pending) thinkRef.current(pending);
          else listenRef.current();
        }, 90);
      };

      const queue = createSpeechQueue(
        completeSpeech,
        msg => {
          if (!alive.current || queryEpoch.current !== epoch) return;
          stopFollow();
          stopBarge();
          queueFailed = true;
          setError(msg);
          setPhaseBoth('error');
          speechQueueRef.current = null;
        },
        (utterId, firstChunk) => {
          if (!alive.current || queryEpoch.current !== epoch || firstPlaybackStarted) return;
          firstPlaybackStarted = true;
          setPhaseBoth('speaking');
          followAlong(utterId, firstChunk);
          startBarge(streamedText || firstChunk);
          if (safety.current) clearTimeout(safety.current);
          safety.current = setTimeout(() => {
            if (alive.current && phaseRef.current === 'speaking' && queryEpoch.current === epoch) {
              speechQueueRef.current?.cancel();
              speechQueueRef.current = null;
              stopBarge();
              stopAllSpeech();
              listenRef.current();
            }
          }, 120000);
        },
      );
      speechQueueRef.current = queue;

      const acceptDelta = (delta: string) => {
        if (!alive.current || queryEpoch.current !== epoch || !delta) return;
        streamedText += delta;
        lastSpokenRef.current = streamedText;
        speechBuffer += delta;
        setReply(streamedText);
        const ready = takeSpeechChunks(speechBuffer, false, !firstChunkTaken);
        speechBuffer = ready.rest;
        if (ready.chunks.length) firstChunkTaken = true;
        ready.chunks.forEach(chunk => queue.enqueue(chunk));
      };

      try {
        const answer = await onAsk(text, acceptDelta, engineRef.current === 'jarvis' ? 'jarvis' : undefined);
        if (!alive.current || queryEpoch.current !== epoch) {
          queue.cancel();
          return;
        }

        if (queueFailed) return;
        const finalAnswer = answer || streamedText;
        setReply(finalAnswer);
        lastSpokenRef.current = finalAnswer;

        if (!finalAnswer.trim()) {
          speechQueueRef.current = null;
          setPhaseBoth('listening');
          listenRef.current();
          return;
        }
        if (!streamedText && finalAnswer) speechBuffer = finalAnswer;
        const remainder = takeSpeechChunks(speechBuffer, true, !firstChunkTaken);
        remainder.chunks.forEach(chunk => queue.enqueue(chunk));

        queueFinished = true;
        queue.finish();
      } catch (e: any) {
        queue.cancel();
        if (!alive.current || queryEpoch.current !== epoch) return;
        stopAllSpeech();
        speechQueueRef.current = null;
        setError(e?.message ?? 'Something went wrong');
        setPhaseBoth('error');
      }
    },
    [followAlong, onAsk, startBarge, stopFollow],
  );

  thinkRef.current = (text: string) => {
    think(text).catch(() => {});
  };

  useEffect(() => {
    let effectActive = true;
    alive.current = true;
    if (heldRef.current && holdModeRef.current !== 'none') void stopHoldListening();
    heldRef.current = false;
    holdModeRef.current = 'none';
    setHeld(false);
    if (engine !== 'gemini') {
      setGeminiStatus(engine === 'jarvis' ? 'Jarvis Live (GPT) सक्रिय' : 'Standard Voice सक्रिय');
      if (engine === 'jarvis') {
        // Tell the person right away if the Termux server is not running.
        void pingJarvis().then(up => { if (!up && effectActive && alive.current) setGeminiStatus(JARVIS_SERVER_DOWN); });
      }
      warmLocalVoices();
      // Grant microphone access before starting the microphone foreground service.
      void requestMicrophonePermission().then(async granted => {
        if (!effectActive || !alive.current) return;
        if (!granted) {
          setError('Microphone permission is required for Voice mode.');
          setPhaseBoth('error');
          return;
        }
        const serviceStarted = await startVoiceCall();
        if (!effectActive || !alive.current) return;
        if (!serviceStarted) setGeminiStatus('Voice चालू है; background service शुरू नहीं हुई।');
        listenRef.current();
      });
    } else {
      setPhaseBoth('thinking');
      setHeard('');
      setReply('');
      setError(null);
      geminiInputActiveRef.current = false;
      geminiOutputActiveRef.current = false;
      geminiInputTextRef.current = '';
      engineSwitchingRef.current = false;
      setGeminiStatus('Gemini Live से जुड़ रहे हैं…');
      // Spoken "switch to the other live mode": leave Gemini Live at once.
      const switchEngineByVoice = (target: 'standard' | 'jarvis' = 'standard') => {
        if (engineSwitchingRef.current || !alive.current) return;
        engineSwitchingRef.current = true;
        mutedRef.current = false;
        pausedRef.current = false;
        setError(null);
        setGeminiStatus(handOverStatus(target));
        setPhaseBoth('thinking');
        setEngine(target);
      };
      const controller = new GeminiLiveAudioController({
        onSwitchVoiceMode: switchEngineByVoice,
        onState: (state: GeminiLiveConnectionState, message?: string) => {
          if (!alive.current) return;
          setGeminiStatus(message || (state === 'connected' ? 'Gemini Live जुड़ा हुआ है' : state));
          if (state === 'connected') {
            setError(null);
            setPhaseBoth(mutedRef.current ? 'paused' : 'listening');
          }
          else if (state === 'connecting' || state === 'waiting') {
            setError(null);
            setPhaseBoth('thinking');
          }
          else if (state === 'error') setPhaseBoth('error');
        },
        onTranscript: (kind, text) => {
          if (!alive.current) return;
          const merge = (previous: string) => {
            const next = text.trim();
            if (!next) return previous;
            if (!previous) return next;
            if (next.startsWith(previous)) return next;
            if (previous.endsWith(next)) return previous;
            return `${previous}${/[\s.,!?।]$/.test(previous) ? '' : ' '}${next}`;
          };
          if (kind === 'input') {
            geminiInputTextRef.current = geminiInputActiveRef.current
              ? merge(geminiInputTextRef.current)
              : text.trim();
            if (!geminiInputActiveRef.current) {
              geminiInputActiveRef.current = true;
              setHeard(text.trim());
            } else {
              setHeard(merge);
            }
            recoverCount.current = 0;
            // Task controls belong to Talk AI. Do not let VoiceMode's generic
            // "pause/hold" or "stop" handlers hijack these short commands.
            if (parseTalkAiVoiceControl(geminiInputTextRef.current)) return;
            // "Stop" alone ends live mode and leaves the app. Wait a beat: more
            // words may still follow ("stop the video"), which cancels the exit.
            if (geminiExitTimer.current) clearTimeout(geminiExitTimer.current);
            geminiExitTimer.current = null;
            if (isExitCommand(geminiInputTextRef.current)) {
              geminiExitTimer.current = setTimeout(() => {
                geminiExitTimer.current = null;
                if (alive.current && isExitCommand(geminiInputTextRef.current)) exitRef.current();
              }, 700);
            }
            // "Ruko" / "bolo Jarvis" work in Gemini Live too: the session stays
            // open and hears you, but the model's voice is held back.
            const holdCmd = parseHoldCommand(geminiInputTextRef.current);
            if (heldRef.current) {
              if (holdCmd === 'resume' || holdCmd === 'resume_repeat') {
                setHold(false);
                geminiInputTextRef.current = '';
                if (holdCmd === 'resume_repeat') geminiControllerRef.current?.sendText(REPEAT_PROMPT);
              }
              return;
            }
            if (holdCmd === 'hold') {
              setHold(true);
              geminiInputTextRef.current = '';
              return;
            }
            const nextMode = parseVoiceEngineSwitch(geminiInputTextRef.current, 'gemini');
            if (nextMode === 'standard' || nextMode === 'jarvis') {
              switchEngineByVoice(nextMode);
              return;
            }
          } else {
            if (!geminiOutputActiveRef.current) {
              geminiOutputActiveRef.current = true;
              setReply(text.trim());
            } else {
              setReply(merge);
            }
            setPhaseBoth('speaking');
          }
        },
        onLiveExchange: (userText, assistantText) => {
          geminiExchangeRef.current?.(userText, assistantText);
        },
        onTurnComplete: () => {
          geminiInputActiveRef.current = false;
          geminiOutputActiveRef.current = false;
          if (alive.current) setPhaseBoth(mutedRef.current ? 'paused' : 'listening');
        },
        onInterrupted: () => {
          geminiInputActiveRef.current = false;
          geminiOutputActiveRef.current = false;
          if (alive.current) setPhaseBoth(mutedRef.current ? 'paused' : 'listening');
        },
        onError: message => {
          if (alive.current) setError(message);
        },
      });
      geminiControllerRef.current = controller;
      attachTalkAiGeminiController(controller);
      // Android requires the microphone foreground service to be active before
      // the app leaves the foreground. Start it before opening the Live mic.
      void requestMicrophonePermission()
        .then(granted => {
          if (!granted) throw new Error('Gemini Live के लिए माइक्रोफोन की अनुमति आवश्यक है।');
          return startVoiceCall();
        })
        .then(serviceStarted => {
          if (!serviceStarted) throw new Error('Android background voice service शुरू नहीं हुई। App background में जाने से पहले दोबारा प्रयास करें।');
          if (!effectActive || !alive.current) return;
          return controller.start();
        })
        .catch(error => {
          if (!effectActive || !alive.current) return;
          void stopVoiceCall();
          setError(error?.message || 'Gemini Live शुरू नहीं हो सका। Standard Voice चुनकर जारी रखें।');
          setGeminiStatus('Gemini Live शुरू नहीं हुआ');
          setPhaseBoth('error');
        });
    }
    return () => {
      effectActive = false;
      alive.current = false;
      queryEpoch.current++; // an answer still in flight from the engine being left must not be spoken
      if (safety.current) clearTimeout(safety.current);
      stopFollow();
      stopBarge();
      cancelListening();
      speechQueueRef.current?.cancel();
      speechQueueRef.current = null;
      stopAllSpeech();
      const controller = geminiControllerRef.current;
      geminiControllerRef.current = null;
      if (controller) {
        detachTalkAiGeminiController(controller);
        void controller.stop();
      }
    };
    // Engine changes intentionally restart only the selected voice transport.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engine, geminiRestart]);

  const exitRef = useRef<() => void>(() => {});
  const geminiExitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const end = () => {
    if (geminiExitTimer.current) clearTimeout(geminiExitTimer.current);
    geminiExitTimer.current = null;
    heldRef.current = false;
    holdModeRef.current = 'none';
    void stopHoldListening();
    stopVoiceCall();
    const liveController = geminiControllerRef.current;
    if (liveController) detachTalkAiGeminiController(liveController);
    void liveController?.stop();
    geminiControllerRef.current = null;
    alive.current = false;
    queryEpoch.current++;
    pendingQuery.current = '';
    stopListening();
    cancelListening();
    speechQueueRef.current?.cancel();
    speechQueueRef.current = null;
    stopAllSpeech();
    onClose();
  };

  // The call card: Voice mode keeps running when the app is left, like a phone
  // call, and its End / Mute buttons arrive here.
  const endRef = useRef(end);
  endRef.current = end;
  exitRef.current = () => {
    end();
    void leaveApp();
  };
  const retryRef = useRef<() => void>(() => {});
  // Vosk heard "Jarvis" during a hold: leave the hold and take the mic back.
  const releaseHoldRef = useRef<() => void>(() => {});
  releaseHoldRef.current = () => {
    if (alive.current && heldRef.current) setHold(false);
  };
  useEffect(() => {
    const offHold = onHoldResume(() => releaseHoldRef.current());
    return () => {
      offHold();
      void stopHoldListening();
    };
  }, []);
  useEffect(() => {
    const off = onVoiceCallAction(action => {
      if (!alive.current) return;
      if (action === 'end') {
        endRef.current();
      } else if (action === 'mute') {
        mutedRef.current = true;
        pausedRef.current = true;
        stopListening();
        cancelListening();
        void geminiControllerRef.current?.pauseCapture();
        setHeard('');
        if (phaseRef.current === 'listening' || geminiControllerRef.current) setPhaseBoth('paused');
      } else if (action === 'unmute') {
        mutedRef.current = false;
        if (geminiControllerRef.current) {
          void geminiControllerRef.current.resumeCapture().then(() => { if (geminiControllerRef.current?.isConnected()) setPhaseBoth('listening'); }).catch(e => setError(e?.message || 'माइक्रोफोन शुरू नहीं हुआ।'));
        } else if (phaseRef.current === 'paused') retryRef.current();
      }
    });
    return () => {
      off();
      stopVoiceCall();
    };
  }, []);

  const retry = () => {
    setError(null);
    listenAttempts.current = 0;
    pausedRef.current = false;
    if (engine === 'gemini') {
      setGeminiRestart(value => !value);
    } else {
      listenRef.current();
    }
  };

  retryRef.current = retry;

  // Self-healing: an error is retried on its own (a dead mic, a dropped network
  // or a Gemini disconnect often clears in seconds). After MAX_RECOVERIES tries
  // the call is ended cleanly, so the mic and the call card are released and
  // "Hey Jarvis" can start a fresh live mode instead of leaving a dead one.
  useEffect(() => {
    if (phase !== 'error') return;
    if (recoverCount.current >= MAX_RECOVERIES) {
      endRef.current();
      return;
    }
    const delay = Math.min(1500 + recoverCount.current * 500, 8000);
    const t = setTimeout(() => {
      if (!alive.current) return;
      recoverCount.current++;
      retryRef.current();
    }, delay);
    return () => clearTimeout(t);
  }, [phase]);

  // Standard voice: if the recogniser goes quiet without any callback (a silent
  // death), reopen it instead of showing "listening" forever.
  useEffect(() => {
    if (engine === 'gemini') return;
    const id = setInterval(() => {
      if (!alive.current) return;
      if (phaseRef.current !== 'listening' || pausedRef.current || mutedRef.current) return;
      if (heldRef.current && holdModeRef.current !== 'js') return;
      if (Date.now() - lastListenEventAt.current < LISTEN_WATCHDOG_MS) return;
      // The server is uploading / transcribing: the mic is closed on purpose. Restarting
      // now would throw the answer away and, with a dead server, never reach the fallback.
      if (isServerSttBusy()) return;
      lastListenEventAt.current = Date.now();
      cancelListening();
      listenRef.current();
    }, 5000);
    return () => clearInterval(id);
  }, [engine]);

  /** Tap central orb to manually interrupt AI at any time */
  const handleOrbPress = () => {
    if (heldRef.current) {
      // Tap = "bolo": leave hold without having to say the phrase.
      setHold(false);
      return;
    }
    if (engine === 'gemini') {
      if (phase !== 'paused' && !geminiControllerRef.current?.isConnected()) return;
      if (phase === 'speaking' || phase === 'thinking') {
        geminiControllerRef.current?.interruptOutput();
        setPhaseBoth('listening');
      } else if (phase === 'paused') {
        mutedRef.current = false;
        void geminiControllerRef.current?.resumeCapture().then(() => { if (geminiControllerRef.current?.isConnected()) setPhaseBoth('listening'); }).catch(e => setError(e?.message || 'माइक्रोफोन शुरू नहीं हुआ।'));
      } else {
        mutedRef.current = true;
        void geminiControllerRef.current?.pauseCapture();
        void stopAllSpeech();
        setPhaseBoth('paused');
      }
      return;
    }
    if (phase === 'speaking' || phase === 'thinking') {
      // Manual interruption!
      queryEpoch.current++;
      pendingQuery.current = '';
      stopFollow();
      setProgress(0);
      speechQueueRef.current?.cancel();
      speechQueueRef.current = null;
      stopAllSpeech();
      stopBarge();
      listenRef.current();
    } else if (phase === 'listening') {
      // Pause: the recogniser ends the session, and recovery must not reopen it.
      pausedRef.current = true;
      stopListening();
      setHeard('');
      setPhaseBoth('paused');
    } else if (phase === 'paused') {
      mutedRef.current = false;
      // Tapping again resumes — a single stray tap must not end the call.
      retry();
    }
  };

  const label =
    held
      ? 'hold · “बोलो Jarvis” कहें या tap करें'
      : phase === 'listening'
      ? heard
        ? 'hearing you…'
        : 'listening…'
      : phase === 'thinking'
        ? 'thinking…'
        : phase === 'speaking'
          ? 'speaking… (tap to interrupt)'
          : phase === 'paused'
            ? 'paused · tap to resume'
            : 'error';

  const showReply = !!reply && (engine === 'gemini' || phase !== 'listening');
  const styles = useMemo(() => createStyles(colors), [colors]);

  return (
    <View style={[styles.root, { paddingTop: insets.top + space(3), paddingBottom: insets.bottom + space(6) }]}>
      <View style={styles.head}>
        <TouchableOpacity onPress={end} hitSlop={10} style={styles.closeBtn}>
          <Ionicons name="chevron-down" size={22} color={colors.text} />
        </TouchableOpacity>
        <View style={{ flex: 1, alignItems: 'center' }}>
          <Text style={styles.title}>Voice mode</Text>
          <Text style={styles.sub}>{voiceLabel}</Text>
        </View>
        <TouchableOpacity onPress={onOpenTalkAiDashboard} hitSlop={10} style={styles.closeBtn} accessibilityLabel="Open Talk AI dashboard">
          <Ionicons name="git-network-outline" size={19} color={colors.accent} />
        </TouchableOpacity>
      </View>

      <View style={styles.engineSwitch}>
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityState={{ selected: engine === 'standard' }}
          onPress={() => { if (engine !== 'standard') { if (engine === 'jarvis') { cancelListening(); stopAllSpeech(); } setEngine('standard'); setError(null); } }}
          style={[styles.engineButton, engine === 'standard' && styles.engineButtonActive]}
        >
          <Text style={[styles.engineButtonText, engine === 'standard' && styles.engineButtonTextActive]}>Standard Voice</Text>
        </TouchableOpacity>
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityState={{ selected: engine === 'gemini', disabled: !hasGeminiLiveAudio }}
          disabled={!hasGeminiLiveAudio}
          onPress={() => { if (engine !== 'gemini') { cancelListening(); stopAllSpeech(); setEngine('gemini'); } }}
          style={[styles.engineButton, engine === 'gemini' && styles.engineButtonActive, !hasGeminiLiveAudio && { opacity: 0.4 }]}
        >
          <Text style={[styles.engineButtonText, engine === 'gemini' && styles.engineButtonTextActive]}>Gemini Live</Text>
        </TouchableOpacity>
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="Jarvis Live (GPT via ChatMock)"
          accessibilityState={{ selected: engine === 'jarvis' }}
          onPress={() => { if (engine !== 'jarvis') { cancelListening(); stopAllSpeech(); setError(null); setEngine('jarvis'); } }}
          style={[styles.engineButton, engine === 'jarvis' && styles.engineButtonActive]}
        >
          <Text style={[styles.engineButtonText, engine === 'jarvis' && styles.engineButtonTextActive]}>Jarvis</Text>
        </TouchableOpacity>
      </View>
      {!!geminiStatus && <Text style={styles.engineStatus}>{geminiStatus}</Text>}

      <View style={styles.center}>
        {/* The answer needs the room, so the orb recedes once there is one. */}
        <View style={showReply ? styles.hudBoxCompact : undefined}>
          <View style={showReply ? styles.hudScale : undefined}>
            <VoiceHud phase={phase} colors={colors} onPress={handleOrbPress} />
          </View>
        </View>

        <Text style={styles.phase}>{label}</Text>

        {!!heard && (
          <Text style={styles.heard} numberOfLines={showReply ? 2 : 3}>
            “{heard}”
          </Text>
        )}

        {showReply && <TranscriptCard text={reply} progress={progress} colors={colors} />}

        {!!error && <Text style={styles.error}>{error}</Text>}
      </View>

      <View style={styles.footer}>
        {phase === 'error' ? (
          <TouchableOpacity style={styles.retryBtn} onPress={retry}>
            <Ionicons name="refresh" size={18} color="#fff" />
            <Text style={styles.retryText}>{engine === 'gemini' ? 'Retry Gemini Live' : 'Try again'}</Text>
          </TouchableOpacity>
        ) : engine === 'gemini' ? (
          <Text style={styles.hint}>Gemini Live · बीच में बोलकर जवाब रोक सकते हैं</Text>
        ) : !hasSTT ? (
          <Text style={styles.hint}>Speech module missing</Text>
        ) : phase === 'listening' ? (
          // Only while waiting for a question. Once an answer is on screen the
          // card owns that space, and a permanent instruction line above the
          // reply is just noise.
          <Text style={styles.hint}>Say “stop” or tap to interrupt</Text>
        ) : null}

        <TouchableOpacity style={styles.endBtn} onPress={end}>
          <Ionicons name="call" size={26} color="#fff" style={{ transform: [{ rotate: '135deg' }] }} />
        </TouchableOpacity>
      </View>
    </View>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    root: { flex: 1, backgroundColor: colors.bg, paddingHorizontal: space(5) },
    head: { flexDirection: 'row', alignItems: 'center' },
    closeBtn: {
      width: 36,
      height: 36,
      borderRadius: radius.sm,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: colors.bgRaised,
    },
    title: { color: colors.text, fontSize: 16, fontWeight: '700' },
    sub: { color: colors.textFaint, fontSize: 11, marginTop: 2 },
    engineSwitch: { flexDirection: 'row', alignSelf: 'center', marginTop: space(3), padding: 3, borderRadius: radius.pill, backgroundColor: colors.bgRaised, gap: 3 },
    engineButton: { paddingHorizontal: space(3), paddingVertical: space(2), borderRadius: radius.pill },
    engineButtonActive: { backgroundColor: colors.accent },
    engineButtonText: { color: colors.textDim, fontSize: 12, fontWeight: '600' },
    engineButtonTextActive: { color: '#fff' },
    engineStatus: { color: colors.textFaint, fontSize: 11, textAlign: 'center', marginTop: space(1) },
    center: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      gap: space(4),
      minHeight: 0,
    },
    hudBoxCompact: { height: 168, width: 236, alignItems: 'center', justifyContent: 'center' },
    hudScale: { transform: [{ scale: 0.7 }] },
    orbWrap: { alignItems: 'center', justifyContent: 'center', marginBottom: space(4) },
    ring: {
      position: 'absolute',
      width: 130,
      height: 130,
      borderRadius: 65,
      borderWidth: 2,
    },
    orb: {
      width: 130,
      height: 130,
      borderRadius: 65,
      backgroundColor: colors.accent,
      alignItems: 'center',
      justifyContent: 'center',
      shadowColor: colors.accent,
      shadowOpacity: 0.55,
      shadowRadius: 26,
      shadowOffset: { width: 0, height: 0 },
      elevation: 14,
    },
    phase: { ...font.small, fontSize: 15, color: colors.textDim },
    heard: { color: colors.text, fontSize: 18, textAlign: 'center', lineHeight: 26 },
    reply: { color: colors.textDim, fontSize: 14, textAlign: 'center', lineHeight: 21 },
    error: { color: colors.danger, fontSize: 13, textAlign: 'center' },
    footer: { alignItems: 'center', gap: space(4) },
    hint: { color: colors.textFaint, fontSize: 12, textAlign: 'center' },
    endBtn: {
      width: 68,
      height: 68,
      borderRadius: 34,
      backgroundColor: colors.danger,
      alignItems: 'center',
      justifyContent: 'center',
      elevation: 8,
    },
    retryBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: space(2),
      backgroundColor: colors.accent,
      borderRadius: radius.pill,
      paddingHorizontal: space(4),
      paddingVertical: space(2.5),
    },
    retryText: { color: '#fff', fontWeight: '600' },
  });

