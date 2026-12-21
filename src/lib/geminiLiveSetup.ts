import { buildGeminiLiveSystemInstruction } from './geminiLiveContext';

export const GEMINI_LIVE_DEFAULT_MODEL = 'gemini-3.1-flash-live-preview';

/**
 * Skydive mode's model. Compared with 3.1 Flash Live it answers while tools are
 * still running (asynchronous function calls, on by default), decides for itself
 * when it is being addressed (proactive audio, always on) and takes screen
 * frames as part of the turn. It rejects `thinkingConfig` and `proactivity`
 * flags, so the setup below never sends either.
 */
export const GEMINI_LIVE_SKYDIVE_MODEL = 'gemini-3.8-live';

/**
 * How long the user must be silent before Gemini treats the turn as finished.
 * This is the biggest fixed delay before every answer: 700 ms added almost a
 * second to each reply. 350 ms is still safe for normal pauses between words;
 * raise it (e.g. 500) only if sentences get cut off mid-way.
 */
export const GEMINI_LIVE_SILENCE_MS = 350;

export const GEMINI_LIVE_VOICES = [
  'Puck',
  'Charon',
  'Kore',
  'Fenrir',
  'Aoede',
] as const;

export type GeminiLiveVoice = (typeof GEMINI_LIVE_VOICES)[number];

export interface GeminiLiveSetupOptions {
  model?: string;
  systemInstruction: string;
  voice?: string;
  /** Optional declarations are added by the tool-bridge integration step. */
  tools?: Array<Record<string, unknown>>;
  /** Preloaded local memory snapshot; avoids storage reads after WebSocket opens. */
  memoryContext?: string;
  /**
   * The session carries live screen video. Audio + video sessions end after about
   * two minutes unless the context window is compressed, so this turns on a
   * sliding window.
   */
  video?: boolean;
}

/**
 * Builds the official BidiGenerateContent setup envelope.
 *
 * This is deliberately rebuilt for every WebSocket connection, including
 * after API-key rotation, so local notes and chat continuity are refreshed.
 */
export async function buildGeminiLiveSetup(
  options: GeminiLiveSetupOptions,
): Promise<Record<string, unknown>> {
  const model = (options.model || GEMINI_LIVE_DEFAULT_MODEL).trim();
  if (!model) throw new Error('Gemini Live model का नाम खाली है।');

  const voiceCandidate = (options.voice || 'Kore').trim();
  const voice = (GEMINI_LIVE_VOICES as readonly string[]).includes(voiceCandidate)
    ? voiceCandidate
    : 'Kore';

  const systemInstruction = await buildGeminiLiveSystemInstruction(
    options.systemInstruction,
    options.memoryContext,
  );

  const setup: Record<string, unknown> = {
    setup: {
      model: model.startsWith('models/') ? model : `models/${model}`,
      // Quick to notice the first word, and keep 240 ms of audio from before
      // speech was detected so the start of a sentence is never clipped. The
      // phone's own speaker is kept out by the on-device echo gate instead.
      realtimeInputConfig: {
        automaticActivityDetection: {
          startOfSpeechSensitivity: 'START_SENSITIVITY_HIGH',
          endOfSpeechSensitivity: 'END_SENSITIVITY_HIGH',
          prefixPaddingMs: 240,
          silenceDurationMs: GEMINI_LIVE_SILENCE_MS,
        },
      },
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: {
              voiceName: voice,
            },
          },
        },
      },
      systemInstruction: {
        parts: [{ text: systemInstruction }],
      },
    },
  };

  if (options.tools?.length) {
    (setup.setup as Record<string, unknown>).tools = options.tools;
  }
  if (options.video) {
    (setup.setup as Record<string, unknown>).contextWindowCompression = { slidingWindow: {} };
  }

  return setup;
}
