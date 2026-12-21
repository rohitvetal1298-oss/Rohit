import AsyncStorage from '@react-native-async-storage/async-storage';

export type TalkAiTaskKind = 'project' | 'scheduled';
export type TalkAiTaskStatus = 'queued' | 'due' | 'running' | 'paused' | 'completed' | 'failed' | 'cancelled';
export type TalkAiCommand = 'enable' | 'disable' | 'open_dashboard' | 'pause' | 'resume';

export interface TalkAiTask {
  id: string;
  title: string;
  prompt: string;
  kind: TalkAiTaskKind;
  status: TalkAiTaskStatus;
  progress: number;
  createdAt: number;
  updatedAt: number;
  scheduledAt?: number;
  lastMessage?: string;
}

export interface TalkAiEvent {
  id: string;
  at: number;
  level: 'info' | 'success' | 'warning' | 'error';
  message: string;
}

export interface TalkAiState {
  version: 1;
  enabled: boolean;
  paused: boolean;
  tasks: TalkAiTask[];
  events: TalkAiEvent[];
  updatedAt: number;
}

const STORAGE_KEY = 'amitai:talk-ai:v1';
const MAX_TASKS = 40;
const MAX_EVENTS = 60;

const emptyState = (): TalkAiState => ({
  version: 1,
  enabled: false,
  paused: false,
  tasks: [],
  events: [],
  updatedAt: Date.now(),
});

const makeId = (prefix: string) => `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

function normalizeState(value: unknown): TalkAiState {
  if (!value || typeof value !== 'object') return emptyState();
  const raw = value as Partial<TalkAiState>;
  const tasks = Array.isArray(raw.tasks) ? raw.tasks.filter(task => task && typeof task.id === 'string') : [];
  const events = Array.isArray(raw.events) ? raw.events.filter(event => event && typeof event.id === 'string') : [];
  return {
    version: 1,
    enabled: raw.enabled === true,
    paused: raw.paused === true,
    tasks: tasks.slice(0, MAX_TASKS),
    events: events.slice(0, MAX_EVENTS),
    updatedAt: Number.isFinite(raw.updatedAt) ? Number(raw.updatedAt) : Date.now(),
  };
}

let cachedState: TalkAiState | null = null;
let mutationQueue: Promise<unknown> = Promise.resolve();
const listeners = new Set<(state: TalkAiState) => void>();

function publish(state: TalkAiState) {
  cachedState = state;
  listeners.forEach(listener => {
    try { listener(state); } catch { /* one UI subscriber must not block others */ }
  });
}

export async function loadTalkAiState(force = false): Promise<TalkAiState> {
  if (cachedState && !force) return cachedState;
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    const state = raw ? normalizeState(JSON.parse(raw)) : emptyState();
    publish(state);
    return state;
  } catch {
    const state = cachedState ?? emptyState();
    publish(state);
    return state;
  }
}

export function subscribeTalkAi(listener: (state: TalkAiState) => void): () => void {
  listeners.add(listener);
  if (cachedState) listener(cachedState);
  return () => listeners.delete(listener);
}

async function mutateState(mutator: (current: TalkAiState) => TalkAiState): Promise<TalkAiState> {
  const operation = mutationQueue.then(async () => {
    const current = await loadTalkAiState(true);
    const next = normalizeState({ ...mutator(current), updatedAt: Date.now() });
    await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    publish(next);
    return next;
  });
  mutationQueue = operation.catch(() => undefined);
  return operation;
}

export async function setTalkAiEnabled(enabled: boolean): Promise<TalkAiState> {
  return mutateState(current => {
    const next = { ...current, enabled, paused: enabled ? false : current.paused };
    next.events = [
      { id: makeId('evt'), at: Date.now(), level: (enabled ? 'success' : 'info') as TalkAiEvent['level'], message: enabled ? 'Talk AI Mode enabled' : 'Talk AI Mode disabled' },
      ...current.events,
    ].slice(0, MAX_EVENTS);
    return next;
  });
}

export async function setTalkAiPaused(paused: boolean): Promise<TalkAiState> {
  return mutateState(current => ({
    ...current,
    paused,
    events: [
      { id: makeId('evt'), at: Date.now(), level: 'info' as const, message: paused ? 'Talk AI paused' : 'Talk AI resumed' },
      ...current.events,
    ].slice(0, MAX_EVENTS),
  }));
}

export async function createTalkAiTask(input: {
  title: string;
  prompt: string;
  kind: TalkAiTaskKind;
  scheduledAt?: number;
}): Promise<TalkAiState> {
  const title = input.title.trim();
  const prompt = input.prompt.trim();
  if (!title || !prompt) throw new Error('Task title and instructions are required.');
  return mutateState(current => {
    const now = Date.now();
    const task: TalkAiTask = {
      id: makeId('task'),
      title,
      prompt,
      kind: input.kind,
      status: current.enabled && !current.paused ? 'queued' : 'paused',
      progress: 0,
      createdAt: now,
      updatedAt: now,
      scheduledAt: input.scheduledAt,
      lastMessage: input.kind === 'scheduled'
        ? 'Scheduled. AmitAI will notify you when it is due; resume it from Talk AI to run ChatGPT in the foreground.'
        : 'Task saved. Review it in the queue and explicitly start it when ready.',
    };
    return {
      ...current,
      tasks: [task, ...current.tasks].slice(0, MAX_TASKS),
      events: [
        { id: makeId('evt'), at: now, level: 'success' as const, message: `${input.kind === 'project' ? 'Project' : 'Scheduled'} task saved: ${title}` },
        ...current.events,
      ].slice(0, MAX_EVENTS),
    };
  });
}

export async function updateTalkAiTask(
  id: string,
  patch: Partial<Pick<TalkAiTask, 'status' | 'progress' | 'lastMessage'>>,
): Promise<TalkAiState> {
  return mutateState(current => ({
    ...current,
    tasks: current.tasks.map(task => task.id === id
      ? { ...task, ...patch, progress: Math.max(0, Math.min(100, patch.progress ?? task.progress)), updatedAt: Date.now() }
      : task),
  }));
}

export async function addTalkAiEvent(message: string, level: TalkAiEvent['level'] = 'info'): Promise<TalkAiState> {
  return mutateState(current => ({
    ...current,
    events: [{ id: makeId('evt'), at: Date.now(), level, message: message.trim().slice(0, 240) }, ...current.events].slice(0, MAX_EVENTS),
  }));
}

/** Short, explicit commands only; ordinary sentences mentioning Talk AI are not hijacked. */
export function parseTalkAiCommand(value: string): TalkAiCommand | null {
  const text = value.toLowerCase()
    .replace(/\u093c/g, '')
    .replace(/[.,!?।;:'"“”]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text || text.split(' ').length > 12) return null;
  const mentionsTalkAi = /\btalk\s*ai\b|\btalkai\b|टॉक\s*एआई|टॉक\s*आय/.test(text);
  if (!mentionsTalkAi) return null;
  const off = /\b(off|disable|deactivate|band|band\s*karo|stop)\b|बंद|बन्द|ऑफ/.test(text);
  const on = /\b(on|enable|activate|start|chalu|shuru|suru|karo|kar|ker|kar\s*do)\b|चालू|शुरू|सुरू|करो|कर|कर\s*दो/.test(text);
  if (off) return 'disable';
  if (/\b(pause|hold)\b|पॉज|रोक|थांब/.test(text)) return 'pause';
  if (/\b(resume|continue)\b|रिज्यूम|फिर\s*से|पुन्हा/.test(text)) return 'resume';
  if (/\b(dashboard|progress|screen|show)\b|डॅशबोर्ड|डैशबोर्ड|प्रगति|दाखव|दिखाओ/.test(text)) return 'open_dashboard';
  if (on) return 'enable';
  return null;
}


/**
 * AlarmManager mirror entries for Talk AI scheduled tasks.
 * These are merged by schedules.ts with the app's existing scheduled jobs.
 */
export function getTalkAiAlarmEntries(state: TalkAiState, now: number = Date.now()): Array<{
  id: string; title: string; prompt: string; at: number; repeatMs: number;
}> {
  return state.tasks
    .filter(task =>
      state.enabled && !state.paused &&
      task.kind === 'scheduled' &&
      (task.status === 'queued' || task.status === 'paused') &&
      typeof task.scheduledAt === 'number' &&
      task.scheduledAt > now,
    )
    .map(task => ({
      id: `talkai_${task.id}`,
      title: task.title,
      prompt: task.prompt,
      at: task.scheduledAt!,
      repeatMs: 0,
    }));
}

/** Called by the headless alarm task when a Talk AI scheduled task becomes due. */
export async function markTalkAiTaskDue(id: string, now: number = Date.now()): Promise<TalkAiTask | null> {
  const taskId = id.startsWith('talkai_') ? id.slice('talkai_'.length) : id;
  let dueTask: TalkAiTask | null = null;
  await mutateState(current => {
    if (!current.enabled || current.paused) return current;
    const tasks = current.tasks.map(task => {
      if (task.id !== taskId || task.kind !== 'scheduled' ||
          !['queued', 'paused'].includes(task.status)) return task;
      dueTask = {
        ...task,
        status: 'due',
        progress: Math.max(task.progress, 5),
        updatedAt: now,
        lastMessage: 'Scheduled time reached. Ready to resume. Open Talk AI and tap “Resume task with ChatGPT”.',
      };
      return dueTask;
    });
    if (!dueTask) return current;
    return {
      ...current,
      tasks,
      events: [
        { id: makeId('evt'), at: now, level: 'info' as const, message: `Scheduled task is due: ${dueTask.title}` },
        ...current.events,
      ].slice(0, MAX_EVENTS),
    };
  });
  return dueTask;
}

/** Recover one-shot alarms missed while the phone was powered off. */
export async function markOverdueTalkAiTasks(now: number = Date.now()): Promise<TalkAiTask[]> {
  const due: TalkAiTask[] = [];
  await mutateState(current => {
    let recovered = false;
    const tasks = current.tasks.map(task => {
      // A process death during Phase 3 must not leave a task stuck as Running forever.
      if (task.status === 'running') {
        recovered = true;
        const scheduled = task.kind === 'scheduled';
        const updated: TalkAiTask = {
          ...task,
          status: scheduled ? 'due' : 'paused',
          progress: scheduled ? Math.max(task.progress, 5) : task.progress,
          updatedAt: now,
          lastMessage: 'Previous run was interrupted. Review the task before retrying; it was not marked complete.',
        };
        if (scheduled) due.push(updated);
        return updated;
      }
      if (!current.enabled || current.paused ||
          task.kind !== 'scheduled' ||
          !['queued', 'paused'].includes(task.status) ||
          typeof task.scheduledAt !== 'number' || task.scheduledAt > now) return task;
      const updated: TalkAiTask = {
        ...task,
        status: 'due',
        progress: Math.max(task.progress, 5),
        updatedAt: now,
        lastMessage: 'Scheduled time passed while AmitAI was unavailable. Ready to resume from Talk AI.',
      };
      due.push(updated);
      return updated;
    });
    if (!due.length && !recovered) return current;
    return {
      ...current,
      tasks,
      events: [
        ...due.map(task => ({ id: makeId('evt'), at: now, level: 'warning' as const, message: `Scheduled task needs attention: ${task.title}` })),
        ...(recovered ? [{ id: makeId('evt'), at: now, level: 'warning' as const, message: 'An interrupted Talk AI task was recovered for review.' }] : []),
        ...current.events,
      ].slice(0, MAX_EVENTS),
    };
  });
  return due;
}
