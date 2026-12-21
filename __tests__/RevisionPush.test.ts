import AsyncStorage from '@react-native-async-storage/async-storage';

const mockTask = jest.fn();
const mockEvent = jest.fn();
let mockTasksOn = true;
let mockCalOn = true;
const mockUpsert = jest.fn();

jest.mock('../src/lib/tasks', () => ({
  createTask: (...a: any[]) => mockTask(...a),
  tasksLooksConnected: () => mockTasksOn,
  warmTasks: async () => {},
}));
jest.mock('../src/lib/calendar', () => ({
  createEvent: (...a: any[]) => mockEvent(...a),
  calendarLooksConnected: () => mockCalOn,
  warmCalendar: async () => {},
}));
jest.mock('../src/lib/drive', () => ({ driveLooksConnected: () => true, warmDrive: async () => {} }));
jest.mock('../src/lib/driveNotes', () => ({ upsertDriveNote: (...a: any[]) => mockUpsert(...a) }));

import { loadRevisions, runRevisionDaily, saveMistake, saveTopic } from '../src/lib/revisionStore';
import { DEFAULT_SETTINGS } from '../src/types';

const settings: any = { ...DEFAULT_SETTINGS, toolsTasks: true, toolsCalendar: true, toolsDrive: true };
const NOW = new Date(2026, 11, 14, 9, 0).getTime();

beforeEach(async () => {
  await AsyncStorage.clear();
  mockTasksOn = true;
  mockCalOn = true;
  let n = 0;
  mockTask.mockReset().mockImplementation(async () => ({ id: `t${++n}` }));
  mockEvent.mockReset().mockImplementation(async () => ({ id: `e${++n}` }));
  mockUpsert.mockReset().mockResolvedValue('id:x');
});

describe('Tasks / Calendar entries', () => {
  it('auto: three Tasks entries due on day 1, 7 and 30, none in Calendar', async () => {
    const { result, item } = await saveTopic(settings, { title: 'संघवाद', cards: [{ q: 'q1', a: 'a1' }, { q: 'q2', a: 'a2' }] }, NOW);
    expect(result).toMatchObject({ created: 3, pending: 0, where: 'Tasks' });
    expect(mockTask).toHaveBeenCalledTimes(3);
    expect(mockEvent).not.toHaveBeenCalled();
    const calls = mockTask.mock.calls.map(c => c[0]);
    expect(calls.map(c => c.due)).toEqual(['2026-12-15', '2026-12-21', '2027-01-13']);
    expect(calls[0].title).toContain('1 दिन बाद दोहराओ');
    expect(calls[0].notes).toContain('q1');
    expect(calls[1].notes).toContain('q2'); // second card on day 7
    expect(item.steps.every(s => !!s.task)).toBe(true);
  });

  it('falls back to Calendar when Tasks is off, at 07:30', async () => {
    mockTasksOn = false;
    const { result } = await saveTopic(settings, { title: 't', cards: [{ q: 'q', a: 'a' }] }, NOW);
    expect(result).toMatchObject({ created: 3, where: 'Calendar' });
    expect(mockTask).not.toHaveBeenCalled();
    expect(mockEvent.mock.calls[0][0].start).toMatch(/^2026-12-15T07:30:00[+-]\d{2}:\d{2}$/);
  });

  it('both: Tasks and Calendar get every step', async () => {
    const { result } = await saveTopic(settings, { title: 't', cards: [{ q: 'q', a: 'a' }], where: 'both' }, NOW);
    expect(result.created).toBe(6);
  });

  it('a failing Tasks call keeps that step pending, and the morning job creates it later', async () => {
    mockTask.mockReset().mockRejectedValueOnce(new Error('Tasks rate limit')).mockImplementation(async () => ({ id: 'ok' }));
    const { result, item } = await saveTopic(settings, { title: 't', cards: [{ q: 'q', a: 'a' }] }, NOW);
    expect(result.pending).toBe(1);
    expect(result.errors[0]).toContain('Tasks rate limit');
    expect(item.steps.filter(s => !s.task)).toHaveLength(1);

    const r = await runRevisionDaily(settings, NOW);
    expect(r.synced).toBe(1);
    expect((await loadRevisions())[0].steps.every(s => !!s.task)).toBe(true);
    const again = await runRevisionDaily(settings, NOW);
    expect(again.synced).toBe(0); // nothing is created twice
  });

  it('does not create entries for days that are already past', async () => {
    mockTask.mockClear();
    const past = new Date(2026, 11, 14, 9).getTime();
    await saveTopic(settings, { title: 't', cards: [{ q: 'q', a: 'a' }] }, past);
    const items = await loadRevisions();
    mockTask.mockClear();
    // 10 days later: day 1 is past, day 7 and 30 are not, and day 1 was already made anyway
    await runRevisionDaily(settings, new Date(2026, 11, 24, 9).getTime());
    expect(mockTask).not.toHaveBeenCalled();
    expect(items[0].steps.every(s => !!s.task)).toBe(true);
  });

  it('a wrong MCQ makes three entries with the question and writes the Drive notebook', async () => {
    const r = await saveMistake(settings, { question: 'अनुच्छेद 21?', options: ['जीवन', 'समानता'], correct: 'जीवन', why: 'कारण', paper: 'सामान्य अध्ययन दो' }, NOW);
    expect(r.result.created).toBe(3);
    expect(r.notebook).toBe('updated');
    expect(mockUpsert).toHaveBeenCalledTimes(1);
    expect(mockUpsert.mock.calls[0][0]).toBe('गलती की कॉपी');
    expect(mockUpsert.mock.calls[0][1]).toContain('अनुच्छेद 21?');
    expect(mockTask.mock.calls[0][0].notes).toContain('(a) जीवन');
    expect(mockTask.mock.calls[0][0].notes).toContain('उत्तर: जीवन');
  });

  it('a Drive failure does not lose the mistake or its reminders', async () => {
    mockUpsert.mockRejectedValue(new Error('Drive quota'));
    const r = await saveMistake(settings, { question: 'Q?', options: ['a', 'b'], correct: 'a' }, NOW);
    expect(r.notebook).toBe('Drive quota');
    expect(r.result.created).toBe(3);
    expect(await loadRevisions()).toHaveLength(1);
  });
});
