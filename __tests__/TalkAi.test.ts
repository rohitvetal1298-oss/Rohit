import {
  parseTalkAiCommand,
  createTalkAiTask,
  loadTalkAiState,
  setTalkAiEnabled,
  setTalkAiPaused,
  updateTalkAiTask,
  getTalkAiAlarmEntries,
  markTalkAiTaskDue,
} from '../src/lib/talkAi';

jest.mock('@react-native-async-storage/async-storage', () => {
  let store: Record<string, string> = {};
  return {
    __esModule: true,
    default: {
      getItem: jest.fn(async (key: string) => store[key] ?? null),
      setItem: jest.fn(async (key: string, value: string) => { store[key] = value; }),
      removeItem: jest.fn(async (key: string) => { delete store[key]; }),
      clear: jest.fn(async () => { store = {}; }),
    },
  };
});

describe('Talk AI command parser', () => {
  test.each([
    ['Talk AI mode on', 'enable'],
    ['Talk AI mode chalu kar', 'enable'],
    ['Talk AI mode chalu ker', 'enable'],
    ['टॉक एआई मोड चालू कर', 'enable'],
    ['Talk AI mode off', 'disable'],
    ['Talk AI pause kar', 'pause'],
    ['Talk AI resume', 'resume'],
    ['Talk AI dashboard kholo', 'open_dashboard'],
  ])('parses %s', (input, expected) => {
    expect(parseTalkAiCommand(input)).toBe(expected);
  });

  test('does not hijack unrelated sentences', () => {
    expect(parseTalkAiCommand('Please explain AI talk mode in general')).toBeNull();
    expect(parseTalkAiCommand('Talk AI project ka architecture samjhao')).toBeNull();
  });
});

describe('Talk AI persistent state', () => {
  beforeEach(async () => {
    const AsyncStorage = require('@react-native-async-storage/async-storage').default;
    await AsyncStorage.clear();
  });

  test('persists enable and pause state', async () => {
    await setTalkAiEnabled(true);
    await setTalkAiPaused(true);
    const state = await loadTalkAiState(true);
    expect(state.enabled).toBe(true);
    expect(state.paused).toBe(true);
  });

  test('saves project and scheduled tasks without claiming they ran', async () => {
    await setTalkAiEnabled(true);
    await createTalkAiTask({ title: 'Build phase 1', prompt: 'Create dashboard', kind: 'project' });
    await createTalkAiTask({ title: 'Nightly review', prompt: 'Review the project', kind: 'scheduled' });
    const state = await loadTalkAiState(true);
    expect(state.tasks).toHaveLength(2);
    expect(state.tasks[0].status).toBe('queued');
    expect(state.tasks[1].status).toBe('queued');
    expect(state.tasks.find((t: any) => t.kind === 'scheduled')?.lastMessage).toMatch(/Scheduled\./);
  });

  test('records task execution progress and final result without changing task identity', async () => {
    await setTalkAiEnabled(true);
    const created = await createTalkAiTask({ title: 'Inspect app', prompt: 'Inspect the app', kind: 'project' });
    const taskId = created.tasks[0].id;
    await updateTalkAiTask(taskId, { status: 'running', progress: 10, lastMessage: 'Sending to ChatGPT' });
    await updateTalkAiTask(taskId, { status: 'completed', progress: 100, lastMessage: 'Reply captured' });
    const state = await loadTalkAiState(true);
    expect(state.tasks[0].id).toBe(taskId);
    expect(state.tasks[0].status).toBe('completed');
    expect(state.tasks[0].progress).toBe(100);
    expect(state.tasks[0].lastMessage).toBe('Reply captured');
  });

});


describe('Talk AI scheduled work', () => {
  beforeEach(async () => {
    const AsyncStorage = require('@react-native-async-storage/async-storage').default;
    await AsyncStorage.clear();
  });

  test('projects only future scheduled tasks into one-shot native alarms', async () => {
    const now = Date.now();
    await setTalkAiEnabled(true);
    await createTalkAiTask({ title: 'Tomorrow report', prompt: 'Prepare report', kind: 'scheduled', scheduledAt: now + 60_000 });
    await createTalkAiTask({ title: 'Manual project', prompt: 'Do work', kind: 'project' });
    const state = await loadTalkAiState(true);
    const alarms = getTalkAiAlarmEntries(state, now);
    expect(alarms).toHaveLength(1);
    expect(alarms[0].id).toMatch(/^talkai_task_/);
    expect(alarms[0].at).toBe(now + 60_000);
    expect(alarms[0].repeatMs).toBe(0);
  });

  test('alarm marks scheduled task due and resumable, without falsely completing it', async () => {
    const now = Date.now();
    await setTalkAiEnabled(true);
    const created = await createTalkAiTask({ title: 'Morning task', prompt: 'Prepare briefing', kind: 'scheduled', scheduledAt: now + 1 });
    const id = created.tasks[0].id;
    const due = await markTalkAiTaskDue(`talkai_${id}`, now + 2);
    expect(due?.status).toBe('due');
    const state = await loadTalkAiState(true);
    expect(state.tasks[0].status).toBe('due');
    expect(state.tasks[0].progress).toBe(5);
    expect(state.tasks[0].lastMessage).toContain('Ready to resume');
  });

  test('missed alarms and interrupted runs recover to resumable states', async () => {
    const now = Date.now();
    await setTalkAiEnabled(true);
    const scheduled = await createTalkAiTask({ title: 'Missed job', prompt: 'Do the job', kind: 'scheduled', scheduledAt: now - 10 });
    const scheduledId = scheduled.tasks[0].id;
    const project = await createTalkAiTask({ title: 'Interrupted project', prompt: 'Continue work', kind: 'project' });
    await updateTalkAiTask(project.tasks[0].id, { status: 'running', progress: 40 });
    const { markOverdueTalkAiTasks } = require('../src/lib/talkAi');
    const recovered = await markOverdueTalkAiTasks(now);
    expect(recovered.some((task: any) => task.id === scheduledId && task.status === 'due')).toBe(true);
    const state = await loadTalkAiState(true);
    expect(state.tasks.find((task: any) => task.id === project.tasks[0].id)?.status).toBe('paused');
    expect(state.tasks.find((task: any) => task.id === project.tasks[0].id)?.lastMessage).toContain('interrupted');
  });

});
