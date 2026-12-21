import { GeminiLiveAudioController, type GeminiLiveConnectionState, type GeminiLiveControllerCallbacks } from './geminiLiveAudioController';
import { startVoiceCall, stopVoiceCall } from './assistant';
import {
  addTalkAiEvent,
  loadTalkAiState,
  updateTalkAiTask,
  type TalkAiTask,
} from './talkAi';

export type TalkAiLiveStatus = 'idle' | 'starting' | 'connecting' | 'connected' | 'waiting' | 'error' | 'stopped';
import { parseTalkAiVoiceControl, type TalkAiVoiceControl } from './talkAiVoiceCommands';

type Listener = (status: TalkAiLiveStatus, message?: string, taskId?: string | null) => void;
const listeners = new Set<Listener>();
let controller: GeminiLiveAudioController | null = null;
let startPromise: Promise<void> | null = null;
let voiceServiceStarted = false;
let ownsController = false;
let observerUnsubscribe: (() => void) | null = null;
let voiceModeEngine: 'standard' | 'gemini' | null = null;
let activeTaskId: string | null = null;
let pendingPrompt: string | null = null;
let liveStatus: TalkAiLiveStatus = 'idle';
let liveMessage = 'Gemini Live session is not started.';
let lastOutput = '';
let lastProgressAt = 0;
let progress = 10;
let handlingControl = false;
let awaitingReview = false;

function publish(status: TalkAiLiveStatus, message?: string) {
  liveStatus = status;
  if (message) liveMessage = message;
  listeners.forEach(listener => {
    try { listener(liveStatus, liveMessage, activeTaskId); } catch {}
  });
}

export function subscribeTalkAiLive(listener: Listener): () => void {
  listeners.add(listener);
  listener(liveStatus, liveMessage, activeTaskId);
  return () => listeners.delete(listener);
}

export function getTalkAiLiveStatus() {
  return { status: liveStatus, message: liveMessage, taskId: activeTaskId, awaitingReview };
}

async function updateProgress(text: string) {
  if (!activeTaskId || !text.trim()) return;
  const now = Date.now();
  if (now - lastProgressAt < 1800) return;
  lastProgressAt = now;
  lastOutput = text.trim();
  const state = await loadTalkAiState(true);
  const task = state.tasks.find(item => item.id === activeTaskId);
  if (!task || task.status !== 'running') return;
  progress = Math.min(94, Math.max(progress + 2, 12 + Math.floor(lastOutput.length / 90)));
  await updateTalkAiTask(activeTaskId, {
    status: 'running',
    progress,
    lastMessage: `Gemini Live is working…\n${lastOutput.slice(-900)}`,
  }).catch(() => {});
}

async function handleVoiceControl(command: TalkAiVoiceControl) {
  if (handlingControl || !activeTaskId) return;
  handlingControl = true;
  const id = activeTaskId;
  try {
    if (command === 'pause') {
      const current = await loadTalkAiState(true);
      const previous = current.tasks.find(item => item.id === id)?.lastMessage || '';
      await updateTalkAiTask(id, {
        status: 'paused',
        lastMessage: `Paused by voice command. Say “resume task” to continue.\nSaved progress:\n${previous.slice(-1000)}`,
      });
      awaitingReview = false;
      controller?.setHold(true);
      await addTalkAiEvent('Task paused by voice command.', 'warning');
      publish(liveStatus, 'Task paused. Gemini Live session remains connected.');
      return;
    }
    if (command === 'resume') {
      const before = await loadTalkAiState(true);
      const previousTask = before.tasks.find(item => item.id === id);
      const state = await updateTalkAiTask(id, {
        status: 'running',
        progress: Math.max(progress, previousTask?.progress ?? 10, 10),
        lastMessage: 'Resumed by voice command. Gemini Live is continuing the task.',
      });
      awaitingReview = false;
      controller?.setHold(false);
      const task = state.tasks.find(item => item.id === id);
      const continuation = `Resume the task "${task?.title ?? ''}" from its saved progress. Continue the original instructions and report progress.\n\nOriginal instructions:\n${previousTask?.prompt ?? ''}\n\nSaved progress:\n${previousTask?.lastMessage ?? ''}`;
      if (controller?.isConnected()) controller.sendText(continuation);
      else pendingPrompt = continuation;
      await addTalkAiEvent('Task resumed by voice command.', 'info');
      publish(liveStatus, 'Task resumed. Gemini Live is continuing.');
      return;
    }
    const current = await loadTalkAiState(true);
    const previous = current.tasks.find(item => item.id === id)?.lastMessage || '';
    await updateTalkAiTask(id, {
      status: 'cancelled',
      lastMessage: `Stopped by voice command. This task was cancelled and will not be marked complete.\nLast saved progress:\n${previous.slice(-1000)}`,
    });
    controller?.setHold(false);
    activeTaskId = null;
    pendingPrompt = null;
    await addTalkAiEvent('Task stopped by voice command.', 'warning');
    publish(liveStatus, 'Task stopped. Gemini Live session remains available.');
  } finally {
    handlingControl = false;
  }
}

function createTaskCallbacks(): GeminiLiveControllerCallbacks {
  return {
    onState: (state: GeminiLiveConnectionState, message?: string) => {
      if (state === 'connected') {
        publish('connected', message || 'Gemini Live connected.');
        if (pendingPrompt && activeTaskId) {
          const prompt = pendingPrompt;
          pendingPrompt = null;
          const sent = controller?.sendText(
            `You are executing an AmitAI task. Keep the voice session open and give concise live progress updates. Do not claim a step is complete until it actually is. Task instructions:\n${prompt}`,
          );
          if (!sent) {
            pendingPrompt = prompt;
            publish('waiting', 'Gemini Live connected; waiting to send task instructions.');
          } else {
            void addTalkAiEvent('Task sent to Gemini Live.', 'info');
          }
        }
      } else if (state === 'connecting') {
        publish('connecting', message || 'Connecting to Gemini Live…');
      } else if (state === 'waiting') {
        publish('waiting', message || 'Gemini Live is waiting to reconnect or for quota.');
      } else if (state === 'error') {
        publish('error', message || 'Gemini Live error. Task state is preserved.');
        void addTalkAiEvent(`Gemini Live connection issue: ${message || 'unknown error'}`, 'error');
      } else {
        publish('stopped', 'Gemini Live disconnected.');
      }
    },
    onTranscript: (kind, text) => {
      if (kind === 'output' && text.trim()) {
        const next = text.replace(/\s+/g, ' ').trim();
        if (!lastOutput) lastOutput = next;
        else if (next.startsWith(lastOutput)) lastOutput = next;
        else if (!lastOutput.endsWith(next)) lastOutput = `${lastOutput} ${next}`;
        void updateProgress(lastOutput);
      }
    },
    onLiveExchange: (userText, assistantText) => {
      const command = parseTalkAiVoiceControl(userText);
      if (command) {
        void handleVoiceControl(command);
        return;
      }
      if (userText.trim() && activeTaskId) {
        awaitingReview = false;
        progress = Math.min(progress, 88);
        publish(liveStatus, 'Task continued from your voice instruction.');
      }
      if (assistantText.trim()) lastOutput = assistantText.trim();
    },
    onTurnComplete: () => {
      if (!activeTaskId) return;
      const id = activeTaskId;
      void loadTalkAiState(true).then(async state => {
        const task = state.tasks.find(item => item.id === id);
        if (!task || task.status !== 'running') return;
        const result = lastOutput.trim();
        if (!result) return;
        awaitingReview = true;
        await updateTalkAiTask(id, {
          status: 'running',
          progress: 95,
          lastMessage: `Gemini Live response ready. Review it and tap “Mark complete” when the task is actually finished.\n${result.slice(-1200)}`,
        });
        await addTalkAiEvent(`Gemini Live progress update received: ${task.title}`, 'info');
        publish(liveStatus, `Gemini Live response ready for review: ${task.title}. Session remains connected.`);
      }).catch(() => {});
    },
    onError: message => {
      publish('error', message);
      void addTalkAiEvent(`Gemini Live task error: ${message}`, 'error');
    },
  }
}

function createController() {
  return new GeminiLiveAudioController(createTaskCallbacks());
}


/** Lets the dashboard avoid opening a second microphone while Standard Voice is active. */
export function setTalkAiVoiceModeEngine(engine: 'standard' | 'gemini' | null): void {
  voiceModeEngine = engine;
}

/** Reuse VoiceMode's already-running Gemini Live socket and microphone. */
export function attachTalkAiGeminiController(existing: GeminiLiveAudioController): void {
  if (controller === existing) return;
  if (controller && ownsController) return;
  observerUnsubscribe?.();
  controller = existing;
  ownsController = false;
  voiceServiceStarted = false;
  observerUnsubscribe = existing.addObserver(createTaskCallbacks());
  publish(existing.isConnected() ? 'connected' : 'connecting', 'Using the existing Gemini Live voice session.');
}

/** VoiceMode calls this before stopping/replacing its controller. */
export function detachTalkAiGeminiController(existing: GeminiLiveAudioController): void {
  if (controller !== existing || ownsController) return;
  observerUnsubscribe?.();
  observerUnsubscribe = null;
  controller = null;
  if (activeTaskId) {
    const id = activeTaskId;
    void loadTalkAiState(true).then(state => {
      const previous = state.tasks.find(task => task.id === id)?.lastMessage || '';
      return updateTalkAiTask(id, {
        status: 'paused',
        lastMessage: `Voice session changed. Saved progress is ready to resume.\nPrevious progress:\n${previous.slice(-1000)}`,
      });
    });
    activeTaskId = null;
  }
  awaitingReview = false;
  publish('stopped', 'VoiceMode session ended; Talk AI task progress was saved for resume.');
}

export async function startTalkAiGeminiTask(task: TalkAiTask): Promise<void> {
  if (voiceModeEngine === 'standard') {
    throw new Error('अभी Standard Voice चालू है। पहले Voice Mode में Gemini Live चुनें या Voice Mode बंद करके Talk AI से शुरू करें।');
  }
  if (activeTaskId && activeTaskId !== task.id) {
    throw new Error('पहले चल रहे Gemini Live Task को Pause, Stop या Complete करें। एक समय में एक ही Task चलेगा।');
  }
  if (activeTaskId === task.id && task.status === 'running' && controller) {
    throw new Error('यह Task पहले से Gemini Live में चल रहा है।');
  }
  if (task.status === 'completed' || task.status === 'cancelled') {
    throw new Error('यह Task पहले ही पूरा या Stop हो चुका है।');
  }
  if (task.scheduledAt && task.scheduledAt > Date.now()) {
    throw new Error('यह Scheduled Task अभी due नहीं हुआ है।');
  }
  if (startPromise) await startPromise;
  activeTaskId = task.id;
  awaitingReview = false;
  const resumeContext = task.status === 'paused' || task.status === 'failed'
    ? `\n\nPREVIOUS SAVED PROGRESS (resume from here; do not repeat completed steps unless verification is needed):\n${task.lastMessage || 'No previous progress was saved.'}`
    : '';
  pendingPrompt = `${task.prompt}${resumeContext}`;
  progress = Math.max(10, task.progress);
  lastProgressAt = 0;
  lastOutput = '';
  await updateTalkAiTask(task.id, {
    status: 'running',
    progress,
    lastMessage: 'Starting persistent Gemini Live voice session…',
  });
  if (controller?.isConnected()) {
    controller.setHold(false);
    const prompt = pendingPrompt;
    pendingPrompt = null;
    const sent = controller.sendText(
      `You are executing an AmitAI task. Keep the voice session open and give concise live progress updates. Do not claim a step is complete until it actually is. Task instructions:\n${prompt}`,
    );
    if (!sent) pendingPrompt = prompt;
    else publish('connected', `Task started: ${task.title}`);
    return;
  }
  if (!controller) {
    controller = createController();
    ownsController = true;
  }
  if (!ownsController) {
    // VoiceMode owns the existing mic/socket and will call onState when ready.
    publish(controller.isConnected() ? 'connected' : 'connecting', 'Task queued on the existing Gemini Live voice session.');
    return;
  }
  publish('starting', 'Starting Android voice service and Gemini Live…');
  startPromise = (async () => {
    const serviceOk = await startVoiceCall();
    if (!serviceOk) throw new Error('Android voice foreground service could not start.');
    voiceServiceStarted = true;
    await controller!.start();
  })();
  try {
    await startPromise;
  } catch (error: any) {
    if (controller && ownsController && !controller.isConnected()) {
      // Preserve task state; a later explicit resume creates a fresh session.
      await controller.stop().catch(() => {});
      controller = null;
    }
    await updateTalkAiTask(task.id, {
      status: 'paused',
      lastMessage: `Gemini Live did not start. Task is saved and can be resumed. ${error?.message || ''}`.trim(),
    });
    publish('error', error?.message || 'Gemini Live could not start.');
    throw error;
  } finally {
    startPromise = null;
  }
}

export async function pauseTalkAiGeminiTask(): Promise<void> {
  if (!activeTaskId) throw new Error('अभी कोई Gemini Live Task चल नहीं रहा।');
  const id = activeTaskId;
  const current = await loadTalkAiState(true);
  const previous = current.tasks.find(item => item.id === id)?.lastMessage || '';
  await updateTalkAiTask(id, {
    status: 'paused',
    lastMessage: `Paused. Gemini Live voice session remains connected.\nSaved progress:\n${previous.slice(-1000)}`,
  });
  controller?.setHold(true);
  await addTalkAiEvent('Task paused from dashboard.', 'warning');
  publish(liveStatus, 'Task paused. Say “resume task” or tap Resume.');
}

export async function resumeTalkAiGeminiTask(): Promise<void> {
  if (!activeTaskId) throw new Error('Resume करने के लिए paused task चुनें।');
  const id = activeTaskId;
  const before = await loadTalkAiState(true);
  const previousTask = before.tasks.find(item => item.id === id);
  if (!previousTask) throw new Error('Task नहीं मिला।');
  const savedProgress = previousTask.lastMessage || 'No previous progress was saved.';
  const state = await updateTalkAiTask(id, {
    status: 'running',
    progress: Math.max(progress, previousTask.progress, 10),
    lastMessage: 'Resuming Gemini Live task…',
  });
  awaitingReview = false;
  controller?.setHold(false);
  const task = state.tasks.find(item => item.id === id);
  const continuation = `Continue the task "${task?.title ?? ''}" from this saved progress. Do not repeat completed steps unless verification is needed.\n\nOriginal instructions:\n${previousTask.prompt}\n\nSaved progress:\n${savedProgress}`;
  if (!controller) {
    activeTaskId = null;
    await startTalkAiGeminiTask({ ...previousTask, status: 'paused' });
    return;
  }
  if (!controller.isConnected()) {
    pendingPrompt = continuation;
    publish('waiting', 'Task is saved. Gemini Live will continue after reconnection.');
    return;
  }
  controller.sendText(continuation);
  await addTalkAiEvent('Task resumed from dashboard.', 'info');
  publish('connected', 'Task resumed.');
}

export async function stopTalkAiGeminiTask(): Promise<void> {
  if (!activeTaskId) throw new Error('अभी कोई active Gemini Live Task नहीं है।');
  const id = activeTaskId;
  const currentState = await loadTalkAiState(true);
  const previous = currentState.tasks.find(item => item.id === id)?.lastMessage || '';
  await updateTalkAiTask(id, {
    status: 'cancelled',
    lastMessage: `Stopped by user. Task will not be marked complete.\nLast saved progress:\n${previous.slice(-1000)}`,
  });
  controller?.setHold(false);
  controller?.sendText('The user has stopped and cancelled the current AmitAI task. Do not continue its steps or trigger any further tools for that task. Keep the voice session available for a new request.');
  activeTaskId = null;
  awaitingReview = false;
  pendingPrompt = null;
  await addTalkAiEvent('Task stopped from dashboard.', 'warning');
  publish(liveStatus, 'Task stopped. Gemini Live session remains connected.');
}


export async function completeTalkAiGeminiTask(): Promise<void> {
  if (!activeTaskId) throw new Error('अभी कोई Gemini Live Task review के लिए उपलब्ध नहीं है।');
  const id = activeTaskId;
  const state = await loadTalkAiState(true);
  const task = state.tasks.find(item => item.id === id);
  if (!task) throw new Error('Task नहीं मिला।');
  await updateTalkAiTask(id, {
    status: 'completed',
    progress: 100,
    lastMessage: task.lastMessage?.slice(0, 1500) || 'Marked complete by user after reviewing Gemini Live progress.',
  });
  await addTalkAiEvent(`Task marked complete after review: ${task.title}`, 'success');
  activeTaskId = null;
  awaitingReview = false;
  progress = 10;
  lastOutput = '';
  controller?.setHold(false);
  publish(liveStatus, `Task marked complete: ${task.title}. Gemini Live session remains connected.`);
}

/** Explicitly end the persistent voice session; stopping a task does not end it. */
export async function stopTalkAiGeminiSession(): Promise<void> {
  const current = controller;
  const taskId = activeTaskId;
  if (taskId) {
    const state = await loadTalkAiState(true);
    const task = state.tasks.find(item => item.id === taskId);
    if (task && task.status === 'running') {
      await updateTalkAiTask(taskId, {
        status: 'paused',
        lastMessage: `Gemini Live session ended by user. Saved progress is available to resume.\nPrevious progress:\n${(task.lastMessage || '').slice(-1000)}`,
      });
      await addTalkAiEvent(`Task paused because Gemini Live session ended: ${task.title}`, 'warning');
    }
  }
  controller = null;
  pendingPrompt = null;
  activeTaskId = null;
  awaitingReview = false;
  startPromise = null;
  if (ownsController) {
    if (current) await current.stop().catch(() => {});
    if (voiceServiceStarted) {
      voiceServiceStarted = false;
      await stopVoiceCall();
    }
  } else {
    // This is VoiceMode's session; detach Talk AI without ending the user's call.
    current?.setHold(false);
    observerUnsubscribe?.();
    observerUnsubscribe = null;
  }
  ownsController = false;
  publish('stopped', 'Talk AI Gemini Live integration ended. Any active task was saved for resume.');
}
