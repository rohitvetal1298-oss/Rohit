import { loadSettings } from '../storage/store';
import { parseKeys, providerNameOf, warmKeyPool } from './keyPool';
import { buildGeminiLiveSetup, GEMINI_LIVE_DEFAULT_MODEL, GEMINI_LIVE_SKYDIVE_MODEL } from './geminiLiveSetup';
import { buildGeminiLiveMemoryContext } from './geminiLiveContext';
import {
  hasGeminiLiveAudio,
  onGeminiLivePcm,
  onGeminiLiveAudioError,
  onGeminiLiveCaptureEnded,
  onGeminiLiveHostResumed,
  startGeminiLiveCapture,
  stopGeminiLiveCapture,
  startGeminiLivePlayback,
  requestMicrophonePermission,
  playGeminiLivePcm,
  interruptGeminiLivePlayback,
  stopGeminiLiveAudio,
} from './native';
import { GeminiLiveSessionManager, type GeminiLiveConnectionState } from './GeminiLiveSessionManager';
import { buildGeminiLiveAudioInput, buildGeminiLiveVideoInput, readGeminiLiveServerMessage } from './geminiLiveProtocol';
import { withLanguageRule } from './languageRule';
import { makeExecutor, type Executor } from './agentTools';
import type { ExecuteResult } from '../api/openai';
import { AUTOMATION_SYSTEM_PROMPT, automationToolsEnabled } from './automationTools';
import { SHIZUKU_SYSTEM_PROMPT, shizukuToolsEnabled } from './shizukuTools';
import { TELEGRAM_FILES_PROMPT, telegramToolsEnabled } from './telegramTools';
import { beginSession, endSession, captureScreen, captureMarkedScreen } from './automation';
import {
  FRAME_JPEG_QUALITY,
  FRAME_MAX_EDGE,
  ScreenFrameStreamer,
  SKYDIVE_SYSTEM_PROMPT,
  SKYDIVE_TOOL_DEFS,
  SKYDIVE_TOOL_NAMES,
  executeSkydiveTool,
  schedulingForResult,
} from './screenVision';
import type { Settings } from '../types';
import { looksLikeOwnVoice } from './geminiLiveEcho';
import { parseGeminiFunctionArgs, toGeminiFunctionDeclarations, toGeminiFunctionResponse } from './geminiLiveTools';
import { RESEARCH_DOWNLOAD_TOOL_NAMES } from './researchDownloadTools';
import { WEB_AGENT_TOOL_NAMES } from './webAgentTools';

const LOCAL_STARTUP_TIMEOUT_MS = 10_000;

async function withStartupTimeout<T>(promise: Promise<T>, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} में देरी हो रही है। कृपया दोबारा प्रयास करें।`)), LOCAL_STARTUP_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}


/** Immediate reply to a long-running tool call; the real result arrives later as a SYSTEM BACKGROUND TASK message. */
function backgroundAck(name: string): string {
  return WEB_AGENT_TOOL_NAMES.has(name)
    ? 'Web task accepted and running silently in the background (it can take a minute or two). Keep chatting normally. Do NOT say it is finished; I will send the verified result when it completes.'
    : 'Research task accepted and running in the background. Keep Gemini Live active. I will provide the verified download and Google Drive upload result when it finishes.';
}

/** Which mode did the model's switch_voice_mode call ask for? Anything but "jarvis" = Standard. */
function switchTargetOf(call: any): 'standard' | 'jarvis' {
  return String(parseGeminiFunctionArgs(call?.args)?.target ?? '').toLowerCase() === 'jarvis' ? 'jarvis' : 'standard';
}

const GEMINI_OPENAI_BASE = 'https://generativelanguage.googleapis.com/v1beta/openai';

/**
 * Standard Voice runs every tool with the chat provider's settings. Gemini Live
 * always talks to Google, so tools that need a Gemini endpoint + key (document
 * summary, Gemini-backed readers) would silently vanish whenever chat itself was
 * switched to OpenRouter/OpenAI. Hand the executor a Gemini view of the same
 * settings in that case; every toggle, token and permission stays identical.
 */
function liveToolSettings(settings: Settings, geminiKeys: string[]): Settings {
  if (/generativelanguage\.googleapis\.com/i.test(settings.baseUrl) || !geminiKeys.length) return settings;
  const [primary, ...rest] = geminiKeys;
  return {
    ...settings,
    baseUrl: GEMINI_OPENAI_BASE,
    apiKey: primary,
    model: /^gemini/i.test(settings.model) ? settings.model : 'gemini-3.5-flash',
    extraKeys: { ...(settings.extraKeys ?? {}), Gemini: rest.join('\n') },
  };
}

/**
 * Gemini cancels pending tool calls whenever its voice detector fires, and on a
 * phone that includes the speaker's own voice leaking into the mic or a cough.
 * Honouring every cancellation is what made \"opening YouTube\" end in silence and
 * a second request. A cancellation is only honoured when the user clearly asked
 * to stop.
 */
const STOP_RE = /(^|\s)(stop|cancel|wait|no|ruko|rukho|ruk|bas|band|रुको|रुक|बस|बंद|नहीं|मत)(\s|$)/i;

const ACTION_ASK_RE = /(open|khol|kholo|chalu|launch|start|play|chala|type|likh|tap|click|scroll|search|dhund|repo|ओपन|खोल|खुल|चालू|चला|लिख|क्लिक|स्क्रॉल|सर्च|ढूं|रेपो)/i;
const CLAIM_DONE_RE = /(ho gaya|ho gayi|khul gaya|khul gayi|khol diya|khol di|kar diya|kar di|open ho|opened|opening|done|हो गया|हो गई|खुल गया|खोल दिया|कर दिया|कर दी|खोल रहा|कर रहा|kar raha|khol raha)/i;

const LIVE_BEHAVIOUR_RULES = [
  'LIVE VOICE RULES:',
  '- You have the same tools and the same saved memory as the AmitAI text chat and Standard Voice. Never say you cannot use tools, cannot access memory, notes, schedules, mail, calendar, drive or the phone; call the matching tool instead.',
  '- For anything about the user\'s past, preferences, people or earlier chats, check the memory above first, then call recall or search_chats if they are available.',
  '- When the user asks you to remember something, call the remember tool, then confirm briefly.',
  '- ACT, DON\'T ANNOUNCE: when the user asks you to open, tap, type, scroll or do anything on the phone, call the tool IMMEDIATELY in that same turn. Say nothing, or at most 2 words ("ek second"), BEFORE the tool result. Say "ho gaya" or "khul gaya" ONLY after the tool result says ok:true or status success. If the result is failed, timeout, blocked or not ok, say plainly that it did not work and retry once another way. Never claim success without a tool result.',
  '- Opening a website, link, GitHub or a repo: call open_url (site="github", or url=...). It is the fast path (under 1 second). open_page and web_search only read text in the background and never show anything on the phone, so never use them to open something for the user.',
  '- Any request to find, collect, download, or save PDFs/documents from a website (including UPSC and third-party sites): call research_find_and_save_files. Do not answer with a generic inability message. The tool runs in the background; acknowledge that it started, keep Gemini Live active, and report only the final SAVED/FAILED result when the background completion arrives.',
  '- SPEED: answer in one or two short sentences (under about 25 words) unless the user asks for detail. No greeting, no repeating the question, no filler such as "sure" or "of course". Start with the answer or the tool call.',
  '- You hear only the user. Your own voice can leak from the speaker into the microphone: if the "user" text is just your own previous words, ignore it and stay silent. Never answer yourself.',
].join('\n');

export interface GeminiLiveControllerCallbacks {
  onState?: (state: GeminiLiveConnectionState, message?: string) => void;
  onTranscript?: (kind: 'input' | 'output', text: string) => void;
  onLiveExchange?: (userText: string, assistantText: string) => void;
  onTurnComplete?: () => void;
  onError?: (message: string) => void;
  onInterrupted?: () => void;
  /** The person asked (by voice) to leave Gemini Live for Standard Voice or Jarvis Live (GPT). */
  onSwitchVoiceMode?: (target: 'standard' | 'jarvis') => void;
}

/**
 * Bridges Android's raw PCM engine to Gemini Live. It deliberately does not
 * call the legacy recognizer or local TTS; those remain available to the
 * existing VoiceMode as a fallback until the UI explicitly selects this path.
 */
export class GeminiLiveAudioController {
  private manager: GeminiLiveSessionManager | null = null;
  private executor: Executor | null = null;
  private subscriptions: Array<{ remove: () => void }> = [];
  private running = false;
  private lifecycleGeneration = 0;
  private playbackReady = false;
  private captureStarting = false;
  private audioStartPromise: Promise<boolean> | null = null;
  private captureStarted = false;
  private paused = false;
  /**
   * "Ruko": the session stays open and keeps hearing the user (so it can hear
   * "bolo Jarvis"), but nothing the model says is played or shown.
   */
  private held = false;
  private pendingAudioWrites = 0;
  private turnCompletePending = false;
  private playbackCycle = 0;
  private ignoreAudioUntilInput = false;
  private currentInputText = '';
  private currentOutputText = '';
  private exchangeFlushTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly continuity: string[] = [];
  private actionSession = false;
  private lastOutputAt = 0;
  private lastOutputText = '';
  private echoTurn = false;
  private cancelledCalls = new Set<string>();
  /** A tool call arrived during the current model turn (used to catch "done" said with no tool). */
  private toolSeenThisTurn = false;
  private nudgedForInput = '';
  /** Skydive mode: newer model, async tools, live screen video. */
  private skydive = false;
  private vision = false;
  private liveModel = GEMINI_LIVE_DEFAULT_MODEL;
  private streamer: ScreenFrameStreamer | null = null;
  /** After a finished turn the next thing the user says starts a fresh Action Mode budget. */
  private freshActionBudget = false;
  private callbacks: GeminiLiveControllerCallbacks;
  private observers = new Set<GeminiLiveControllerCallbacks>();

  /** Attach another feature to this same live socket/microphone without opening a second audio session. */
  addObserver(callbacks: GeminiLiveControllerCallbacks): () => void {
    this.observers.add(callbacks);
    return () => this.observers.delete(callbacks);
  }

  private emitState(state: GeminiLiveConnectionState, message?: string) {
    this.callbacks.onState?.(state, message);
    this.observers.forEach(observer => observer.onState?.(state, message));
  }
  private emitTranscript(kind: 'input' | 'output', text: string) {
    this.callbacks.onTranscript?.(kind, text);
    this.observers.forEach(observer => observer.onTranscript?.(kind, text));
  }
  private emitLiveExchange(userText: string, assistantText: string) {
    this.callbacks.onLiveExchange?.(userText, assistantText);
    this.observers.forEach(observer => observer.onLiveExchange?.(userText, assistantText));
  }
  private emitTurnComplete() {
    this.callbacks.onTurnComplete?.();
    this.observers.forEach(observer => observer.onTurnComplete?.());
  }
  private emitError(message: string) {
    this.callbacks.onError?.(message);
    this.observers.forEach(observer => observer.onError?.(message));
  }
  private emitInterrupted() {
    this.callbacks.onInterrupted?.();
    this.observers.forEach(observer => observer.onInterrupted?.());
  }
  private emitSwitchVoiceMode(target: 'standard' | 'jarvis') {
    this.callbacks.onSwitchVoiceMode?.(target);
    this.observers.forEach(observer => observer.onSwitchVoiceMode?.(target));
  }

  constructor(callbacks: GeminiLiveControllerCallbacks = {}) {
    this.callbacks = callbacks;
  }

  async start(): Promise<void> {
    if (this.running) return;
    const generation = ++this.lifecycleGeneration;
    if (!hasGeminiLiveAudio) throw new Error('इस Android build में Gemini Live Audio Module उपलब्ध नहीं है।');

    // These local reads are independent. Start them together so storage latency
    // does not serialize settings, memory and key-pool preparation.
    const [settings] = await withStartupTimeout(
      Promise.all([loadSettings(), warmKeyPool()]),
      'Gemini Live की local settings/key तैयारी',
    );
    if (generation !== this.lifecycleGeneration) return;
    const micGranted = await requestMicrophonePermission();
    if (generation !== this.lifecycleGeneration) return;
    if (!micGranted) throw new Error('Gemini Live के लिए माइक्रोफोन की अनुमति आवश्यक है।');
    // Memory reads run in parallel with the WebSocket handshake and are awaited
    // only when the setup payload is ready to send.
    const initialMemoryContext = buildGeminiLiveMemoryContext().catch(() => '');
    // Live voice must use the saved Gemini provider keys even when normal chat
    // is currently switched to OpenRouter/OpenAI/another provider.
    const geminiPrimary = settings.providerKeys?.Gemini ||
      (providerNameOf(settings.baseUrl) === 'Gemini' ? settings.apiKey : '');
    const apiKeys = [...new Set([geminiPrimary, ...parseKeys(settings.extraKeys?.Gemini)].filter(Boolean))];
    if (!apiKeys.length) throw new Error('Gemini API Key नहीं मिली। Settings में Gemini key जोड़ें।');

    const toolSettings = liveToolSettings(settings, apiKeys);
    // Action Mode: advertise only the tools that matter for driving the phone. Every
    // declaration is re-read by the model on each turn and on each reconnect.
    this.executor = makeExecutor(toolSettings, { lean: automationToolsEnabled(toolSettings) });
    // Action Mode needs the same consent/"begin session" step as a typed or
    // Standard Voice request, otherwise phone-control tools stay locked.
    this.actionSession = automationToolsEnabled(toolSettings);
    if (this.actionSession) await beginSession().catch(() => {});
    this.skydive = !!settings.skydiveMode;
    this.liveModel = this.skydive ? GEMINI_LIVE_SKYDIVE_MODEL : GEMINI_LIVE_DEFAULT_MODEL;
    // Seeing the screen rides on Action Mode's accessibility service: without it
    // Skydive still gets the newer model, just no video and no pen.
    this.vision = this.skydive && this.actionSession;
    this.streamer = this.vision
      ? new ScreenFrameStreamer({
          capture: (lastHash, marked) =>
            marked
              ? captureMarkedScreen(FRAME_MAX_EDGE, FRAME_JPEG_QUALITY)
              : captureScreen(FRAME_MAX_EDGE, FRAME_JPEG_QUALITY, lastHash),
          send: base64 => !!this.manager?.send(buildGeminiLiveVideoInput(base64)),
          canStream: () => this.running && !this.paused && !!this.manager?.isConnected(),
        })
      : null;
    this.running = true;
    this.subscriptions = [
      onGeminiLivePcm(frame => {
        if (!this.running || !this.manager?.isConnected()) return;
        // 20 ms mono PCM frame. Keep each frame as its own audio message so
        // latency stays bounded and Android never buffers a whole utterance.
        this.manager.send(buildGeminiLiveAudioInput(frame.base64));
      }),
      onGeminiLiveAudioError(event => this.emitError(event.message || 'माइक्रोफोन ऑडियो में समस्या।')),
      onGeminiLiveCaptureEnded(() => {
        this.captureStarted = false;
        // Recover from an unexpected native AudioRecord exit. Intentional mute
        // and stop set paused/running first, so they will not reopen the mic.
        setTimeout(() => {
          if (this.running && !this.paused && this.manager?.isConnected()) {
            void this.ensureAudioStarted().then(ready => {
              if (ready && this.running && this.manager?.isConnected()) {
                this.emitState('connected');
              }
            });
          }
        }, 300);
      }),
      onGeminiLiveHostResumed(() => {
        if (this.running && !this.paused && this.manager?.isConnected()) {
          this.captureStarted = false;
          void this.ensureAudioStarted().then(ready => {
            if (ready && this.running && this.manager?.isConnected()) {
              this.emitState('connected');
            }
          });
        }
      }),
    ];

    if (generation !== this.lifecycleGeneration) {
      await this.stop();
      return;
    }
    this.manager = new GeminiLiveSessionManager({
      apiKeys,
      model: this.liveModel,
      buildSetup: async context => buildGeminiLiveSetup({
        model: this.liveModel,
        video: this.vision,
        systemInstruction: withLanguageRule(this.buildContinuityInstruction(
          [
            settings.systemPrompt,
            LIVE_BEHAVIOUR_RULES,
            this.actionSession ? AUTOMATION_SYSTEM_PROMPT : '',
            shizukuToolsEnabled() ? SHIZUKU_SYSTEM_PROMPT : '',
            telegramToolsEnabled(settings) ? TELEGRAM_FILES_PROMPT : '',
            this.vision ? SKYDIVE_SYSTEM_PROMPT : '',
          ].filter(Boolean).join('\n\n'),
        )),
        // Reuse the concurrently preloaded snapshot for the first connection;
        // refresh local memory on later reconnects so newly saved notes appear.
        memoryContext: context.reconnectCount === 0
          ? await initialMemoryContext
          : await buildGeminiLiveMemoryContext().catch(() => ''),
        tools: this.buildFunctionDeclarations(),
      }),
      onState: (state, message) => {
        // Do not report the session as ready until Android playback and the
        // microphone are both started. This prevents a false 'listening' UI.
        if (state === 'connected') {
          void this.ensureAudioStarted().then(ready => {
            if (ready && this.running && this.manager?.isConnected()) {
              // A new connection has seen no frames yet: send the current screen at once.
              this.streamer?.resync();
              this.streamer?.start();
              this.emitState('connected');
            }
          });
          return;
        }
        this.emitState(state, message);
      },
      onMessage: message => this.handleServerMessage(message),
      onError: message => this.emitError(message),
    });

    try {
      if (generation !== this.lifecycleGeneration || !this.running) return;
      await this.manager.connect();
    } catch (error: any) {
      await this.stop();
      throw error;
    }
  }

  private ensureAudioStarted(): Promise<boolean> {
    if (!this.running || this.paused) return Promise.resolve(false);
    if (this.captureStarted) return Promise.resolve(true);
    if (this.audioStartPromise) return this.audioStartPromise;

    this.captureStarting = true;
    const generation = this.lifecycleGeneration;
    this.audioStartPromise = (async () => {
      try {
        if (!this.playbackReady) {
          const playback = await startGeminiLivePlayback();
          if (!playback) throw new Error('Gemini Live audio output शुरू नहीं हुआ।');
          this.playbackReady = true;
        }
        if (!this.running || this.paused || generation !== this.lifecycleGeneration) {
          await stopGeminiLiveAudio();
          return false;
        }
        let capture = false;
        // Native capture may still be draining its previous blocking AudioRecord.read().
        // Retry only that explicit hand-off condition; do not mask real mic failures.
        for (let attempt = 0; attempt < 10; attempt++) {
          try {
            capture = await startGeminiLiveCapture();
            break;
          } catch (captureError: any) {
            if (captureError?.code !== 'MIC_RESTARTING' || attempt === 9) throw captureError;
            await new Promise(resolve => setTimeout(resolve, 100));
            if (!this.running || this.paused || generation !== this.lifecycleGeneration) return false;
          }
        }
        if (!capture) throw new Error('Gemini Live microphone capture शुरू नहीं हुआ।');
        if (!this.running || this.paused || generation !== this.lifecycleGeneration) {
          await stopGeminiLiveAudio();
          return false;
        }
        this.captureStarted = true;
        return true;
      } catch (error: any) {
        const message = error?.message ?? 'Gemini Live Audio शुरू नहीं हो सका।';
        this.emitError(message);
        await this.stop();
        this.emitState('error', message);
        return false;
      } finally {
        this.captureStarting = false;
        this.audioStartPromise = null;
      }
    })();
    return this.audioStartPromise;
  }

  private handleServerMessage(message: any): void {
    if (!this.running || !message) return;
    if (message?.toolCall?.functionCalls?.length) {
      this.toolSeenThisTurn = true;
      void (this.skydive
        ? this.handleFunctionCallsAsync(message.toolCall.functionCalls)
        : this.handleFunctionCalls(message.toolCall.functionCalls));
    }
    const cancelled = message?.toolCallCancellation?.ids;
    if (Array.isArray(cancelled)) cancelled.forEach((id: unknown) => this.cancelledCalls.add(String(id)));
    const events = readGeminiLiveServerMessage(message);
    // The model sometimes "hears" its own answer through the speaker. Detect that
    // by comparing the new input transcript with the tail of its last output.
    if (events.inputText && this.lastOutputText &&
        Date.now() - this.lastOutputAt < 4000 &&
        looksLikeOwnVoice(events.inputText, this.lastOutputText)) {
      this.echoTurn = true;
      events.inputText = undefined;
      this.ignoreAudioUntilInput = true;
      this.playbackCycle++;
      this.pendingAudioWrites = 0;
      this.turnCompletePending = false;
      void interruptGeminiLivePlayback();
    }
    if (events.interrupted) {
      this.flushLiveExchange();
      this.ignoreAudioUntilInput = false;
      this.playbackCycle++;
      this.pendingAudioWrites = 0;
      this.turnCompletePending = false;
      void interruptGeminiLivePlayback();
      this.emitInterrupted();
    }
    if (events.inputText) {
      if (this.actionSession && this.freshActionBudget) {
        // A new request: the 100-action budget (and any earlier "stop") is the user's call to renew.
        this.freshActionBudget = false;
        this.toolSeenThisTurn = false; // new request: no tool has run for it yet
        void beginSession().catch(() => {});
      }
      this.echoTurn = false;
      this.ignoreAudioUntilInput = false;
      this.currentInputText = this.mergeTranscript(this.currentInputText, events.inputText);
      if (this.exchangeFlushTimer) this.scheduleExchangeFlush();
      this.emitTranscript('input', events.inputText);
    }
    if (events.outputText && !this.ignoreAudioUntilInput && !this.echoTurn && !this.held) {
      this.lastOutputAt = Date.now();
      this.lastOutputText = this.mergeTranscript(this.lastOutputText.slice(-600), events.outputText);
      this.currentOutputText = this.mergeTranscript(this.currentOutputText, events.outputText);
      if (this.exchangeFlushTimer) this.scheduleExchangeFlush();
      this.emitTranscript('output', events.outputText);
    }
    const cycle = this.playbackCycle;
    for (const chunk of events.audioChunks) {
      if (this.ignoreAudioUntilInput || this.held) continue;
      this.pendingAudioWrites++;
      void playGeminiLivePcm(chunk).then(() => {
        if (cycle !== this.playbackCycle) return;
        this.pendingAudioWrites = Math.max(0, this.pendingAudioWrites - 1);
        this.finishTurnIfDrained();
      }).catch(error => {
        if (cycle !== this.playbackCycle) return;
        this.pendingAudioWrites = Math.max(0, this.pendingAudioWrites - 1);
        this.emitError(error?.message ?? 'Gemini Live आवाज़ चलाने में समस्या।');
        this.finishTurnIfDrained();
      });
    }
    if (events.turnComplete) {
      this.guardFalseDone();
      this.freshActionBudget = true;
      // Input transcription is documented as independent of model-turn ordering.
      // Give a late transcript a short window to arrive before persisting.
      this.scheduleExchangeFlush();
      this.turnCompletePending = true;
      this.finishTurnIfDrained();
    }
  }


  /** Convert the same permission-filtered executor tools used by Standard Voice
   * into Gemini Live's functionDeclarations envelope. Disabled/unconnected tools
   * are never advertised to the model. */
  private buildFunctionDeclarations(): Array<Record<string, unknown>> {
    const tools = [...(this.executor?.tools ?? []), ...(this.vision ? SKYDIVE_TOOL_DEFS : [])];
    const declarations = toGeminiFunctionDeclarations(tools);
    if (!this.callbacks.onSwitchVoiceMode) return declarations;
    const switchTool = {
      name: 'switch_voice_mode',
      description:
        'Call this immediately when the user asks to switch to the other live mode, ' +
        'to Standard Voice, or to the Android recognizer voice mode (target "standard"), ' +
        'or asks for Jarvis Live / GPT live (target "jarvis"). Do not answer in words first.',
      parameters: {
        type: 'object',
        properties: {
          target: { type: 'string', enum: ['standard', 'jarvis'], description: 'The mode to switch to.' },
        },
        required: ['target'],
      },
    };
    if (declarations.length) {
      (declarations[0].functionDeclarations as Array<Record<string, unknown>>).push(switchTool);
    } else {
      declarations.push({ functionDeclarations: [switchTool] });
    }
    return declarations;
  }

  /**
   * Run a tool; if the phone session was stopped, paused after repeated misses or out
   * of steps, a new spoken request is the owner's fresh consent: restart the
   * session and run the tool once more. Without this every later request in the
   * same live call came back \"paused\" while the model still said \"done\".
   */
  private async executeWithRevive(name: string, args: Record<string, unknown>): Promise<ExecuteResult> {
    const exec = this.executor;
    if (!exec) throw new Error('Tools are not ready');
    const first = await exec.execute(name, args);
    if (this.actionSession && /session was stopped|Automation paused|Step budget/i.test(first.content)) {
      await beginSession().catch(() => {});
      return exec.execute(name, args);
    }
    return first;
  }

  /**
   * The model sometimes says "open ho gaya" without calling any tool, so nothing
   * happens on the phone. If the user asked for a phone action, the model claimed
   * success and no tool ran this turn, tell the model so it runs the tool now.
   * Once per user request, so it can never loop.
   */
  private guardFalseDone(): void {
    if (!this.actionSession || this.toolSeenThisTurn || !this.executor) return;
    const asked = this.currentInputText.trim();
    const said = this.currentOutputText.trim();
    if (!asked || !said || this.nudgedForInput === asked) return;
    if (!ACTION_ASK_RE.test(asked) || !CLAIM_DONE_RE.test(said)) return;
    this.nudgedForInput = asked;
    this.sendText(
      'SYSTEM CHECK: you told the user it was done, but you called NO tool, so nothing happened on the phone. ' +
      'Call the correct tool now (open_url for websites and links, open_app for apps), and confirm only after its result says ok.',
    );
  }

  /**
   * Research/download tasks can take minutes. Acknowledge the Gemini tool call
   * immediately, keep the Live socket and microphone running, and feed the real
   * completion back as a follow-up message instead of holding the tool call open.
   */
  private startLiveResearchInBackground(name: string, args: Record<string, unknown>): void {
    void (async () => {
      try {
        const result = await this.executeWithRevive(name, args);
        if (!this.running || !this.manager?.isConnected()) return;
        const details = String(result?.content ?? 'Research task finished without a result.');
        this.sendText(WEB_AGENT_TOOL_NAMES.has(name)
          ? `SYSTEM BACKGROUND TASK COMPLETED. The user asked you to fetch something from a website in the background. ` +
            `Here is the verified result. Tell the user in one or two short spoken sentences. If it says NEEDS USER or FAILED, say that plainly; if it says NEEDS CONFIRMATION, read out the file name, exact size and source URL and ask the user yes or no before anything is downloaded; never claim success unless it says SUCCESS:\n${details}`
          : `SYSTEM BACKGROUND TASK COMPLETED. The user requested website research and Google Drive uploads. ` +
            `Here is the verified tool result; report it honestly and do not claim any unsaved file was saved:\n${details}`);
      } catch (error: any) {
        if (!this.running || !this.manager?.isConnected()) return;
        this.sendText(
          `SYSTEM BACKGROUND TASK FAILED. Report this exact failure honestly and keep the Live conversation active: ${error?.message ?? String(error)}`,
        );
      }
    })();
  }

  /** Execute Live function calls through the existing on-device tool registry. */
  private async handleFunctionCalls(calls: any[]): Promise<void> {
    if (!this.running || !this.manager?.isConnected() || !this.executor) return;
    // Run the calls side by side (the native phone engine still performs phone
    // actions one at a time), so a slow search never delays "open GitHub".
    const settled = await Promise.all(calls.map(async (call): Promise<Record<string, unknown> | null> => {
      const name = String(call?.name ?? '').trim();
      const id = String(call?.id ?? '').trim();
      if (!name || !id) return null;
      if (name === 'switch_voice_mode') {
        const target = switchTargetOf(call);
        this.emitSwitchVoiceMode(target);
        return { id, name, response: { result: target === 'jarvis' ? 'Switching to Jarvis Live now.' : 'Switching to Standard Voice now.' } };
      }
      const args = parseGeminiFunctionArgs(call?.args);
      if (this.cancelledCalls.has(id) && STOP_RE.test(this.currentInputText)) {
        this.cancelledCalls.delete(id);
        return null;
      }
      if (RESEARCH_DOWNLOAD_TOOL_NAMES.has(name) || WEB_AGENT_TOOL_NAMES.has(name)) {
        this.startLiveResearchInBackground(name, args);
        return toGeminiFunctionResponse({ id, name }, { content: backgroundAck(name) });
      }
      let response: Record<string, unknown>;
      try {
        const result = await this.executeWithRevive(name, args);
        response = toGeminiFunctionResponse({ id, name }, result);
      } catch (error: any) {
        response = toGeminiFunctionResponse({ id, name }, { error: error?.message ?? 'अज्ञात त्रुटि' });
      }
      if (this.cancelledCalls.has(id)) {
        // The action has already happened; Gemini just no longer wants the answer.
        this.cancelledCalls.delete(id);
        return null;
      }
      return response;
    }));
    if (!this.running || !this.manager?.isConnected()) return;
    const functionResponses = settled.filter((r): r is Record<string, unknown> => !!r);
    if (functionResponses.length) {
      this.manager.send({ toolResponse: { functionResponses } });
    }
  }

  /**
   * Skydive mode (Gemini 3.8 Live): tool calls are asynchronous. Every call runs
   * on its own and its answer goes back the moment it is ready, so the model
   * keeps listening and talking while the phone works. Phone actions are still
   * executed one after another by the native engine's single worker, so two
   * taps can never race; the others (search, mail, memory) really run in parallel.
   */
  private async handleFunctionCallsAsync(calls: any[]): Promise<void> {
    await Promise.all(calls.map(call => this.runOneCallAsync(call)));
  }

  private async runOneCallAsync(call: any): Promise<void> {
    if (!this.running || !this.manager?.isConnected() || !this.executor) return;
    const name = String(call?.name ?? '').trim();
    const id = String(call?.id ?? '').trim();
    if (!name || !id) return;
    let response: Record<string, unknown>;
    if (name === 'switch_voice_mode') {
      const target = switchTargetOf(call);
      this.emitSwitchVoiceMode(target);
      response = { id, name, response: { result: target === 'jarvis' ? 'Switching to Jarvis Live now.' : 'Switching to Standard Voice now.' } };
    } else {
      const args = parseGeminiFunctionArgs(call?.args);
      if (this.cancelledCalls.has(id) && STOP_RE.test(this.currentInputText)) {
        this.cancelledCalls.delete(id);
        return;
      }
      if (RESEARCH_DOWNLOAD_TOOL_NAMES.has(name) || WEB_AGENT_TOOL_NAMES.has(name)) {
        this.startLiveResearchInBackground(name, args);
        response = toGeminiFunctionResponse({ id, name }, { content: backgroundAck(name) }, 'SILENT');
        if (this.running && this.manager?.isConnected()) {
          this.manager.send({ toolResponse: { functionResponses: [response] } });
        }
        return;
      }
      try {
        let result;
        if (SKYDIVE_TOOL_NAMES.has(name)) {
          if (!this.streamer) throw new Error('Screen vision needs Action Mode and Android accessibility to be on');
          const streamer = this.streamer;
          result = await executeSkydiveTool(name, args, { captureNow: marked => streamer.captureNow(marked) });
        } else {
          result = await this.executeWithRevive(name, args);
        }
        response = toGeminiFunctionResponse({ id, name }, result, schedulingForResult(name, result.content));
      } catch (error: any) {
        response = toGeminiFunctionResponse(
          { id, name },
          { error: error?.message ?? 'अज्ञात त्रुटि' },
          'WHEN_IDLE',
        );
      }
    }
    if (!this.running || !this.manager?.isConnected()) return;
    if (this.cancelledCalls.has(id)) { this.cancelledCalls.delete(id); return; }
    this.manager.send({ toolResponse: { functionResponses: [response] } });
  }

  private scheduleExchangeFlush(): void {
    if (this.exchangeFlushTimer) clearTimeout(this.exchangeFlushTimer);
    this.exchangeFlushTimer = setTimeout(() => {
      this.exchangeFlushTimer = null;
      this.flushLiveExchange();
    }, 1200);
  }

  private flushLiveExchange(): void {
    if (this.exchangeFlushTimer) {
      clearTimeout(this.exchangeFlushTimer);
      this.exchangeFlushTimer = null;
    }
    const userText = this.currentInputText.trim();
    const assistantText = this.currentOutputText.trim();
    if (userText) this.continuity.push(`USER: ${userText}`);
    if (assistantText) this.continuity.push(`ASSISTANT: ${assistantText}`);
    if (this.continuity.length > 24) this.continuity.splice(0, this.continuity.length - 24);
    if (userText || assistantText) this.emitLiveExchange(userText, assistantText);
    this.currentInputText = '';
    this.currentOutputText = '';
  }

  private mergeTranscript(previous: string, nextText: string): string {
    const next = nextText.replace(/\s+/g, ' ').trim();
    if (!next) return previous;
    if (!previous) return next;
    if (next.startsWith(previous)) return next;
    if (previous.endsWith(next)) return previous;
    return `${previous}${/[\s.,!?।]$/.test(previous) ? '' : ' '}${next}`;
  }

  private buildContinuityInstruction(base: string): string {
    const inProgress = [
      this.currentInputText.trim() ? `USER: ${this.currentInputText.trim()}` : '',
      this.currentOutputText.trim() ? `ASSISTANT: ${this.currentOutputText.trim()}` : '',
    ].filter(Boolean);
    const recent = [...this.continuity, ...inProgress].join('\n').slice(-9000);
    return recent
      ? `${base.trim()}\n\nCURRENT LIVE SESSION CONTINUITY (continue this conversation after reconnect):\n${recent}`
      : base;
  }

  private finishTurnIfDrained(): void {
    if (!this.turnCompletePending || this.pendingAudioWrites > 0) return;
    this.turnCompletePending = false;
    this.emitTurnComplete();
  }

  /** Flush/suppress the current model output until a new user utterance arrives. */
  interruptOutput(): void {
    this.ignoreAudioUntilInput = true;
    this.playbackCycle++;
    this.pendingAudioWrites = 0;
    this.turnCompletePending = false;
    void interruptGeminiLivePlayback();
    this.emitInterrupted();
  }

  /** Hold (true) or release (false) the model's voice. The microphone stays open. */
  setHold(on: boolean): void {
    this.held = on;
    if (on) this.interruptOutput();
  }

  isHeld(): boolean {
    return this.held;
  }

  /** Pause only microphone capture; keep the WebSocket session and context alive. */
  async pauseCapture(): Promise<void> {
    this.paused = true;
    this.interruptOutput();
    if (!this.running || !this.captureStarted) return;
    this.captureStarted = false;
    await stopGeminiLiveCapture();
    this.manager?.send({ realtimeInput: { audioStreamEnd: true } });
  }

  async resumeCapture(): Promise<void> {
    this.paused = false;
    if (!this.running || !this.manager?.isConnected()) return;
    const ready = await this.ensureAudioStarted();
    if (!ready) throw new Error('Gemini Live माइक्रोफोन दोबारा शुरू नहीं हुआ।');
  }

  /** Send text into the same live conversation (useful for UI typed input). */
  isConnected(): boolean {
    return !!this.manager?.isConnected();
  }

  sendText(text: string): boolean {
    const clean = text.trim();
    if (!clean || !this.manager?.isConnected()) return false;
    return this.manager.send({ realtimeInput: { text: clean } });
  }

  async stop(): Promise<void> {
    this.lifecycleGeneration++;
    this.flushLiveExchange();
    this.running = false;
    this.paused = false;
    this.held = false;
    this.playbackCycle++;
    this.ignoreAudioUntilInput = false;
    this.currentInputText = '';
    this.currentOutputText = '';
    this.pendingAudioWrites = 0;
    this.turnCompletePending = false;
    this.captureStarting = false;
    this.captureStarted = false;
    this.streamer?.stop();
    this.streamer = null;
    this.skydive = false;
    this.vision = false;
    this.freshActionBudget = false;
    this.manager?.disconnect();
    this.manager = null;
    this.executor = null;
    this.cancelledCalls.clear();
    this.lastOutputText = '';
    this.echoTurn = false;
    if (this.actionSession) {
      this.actionSession = false;
      void endSession().catch(() => {});
    }
    this.subscriptions.forEach(subscription => subscription.remove());
    this.subscriptions = [];
    this.playbackReady = false;
    await stopGeminiLiveAudio();
  }
}
