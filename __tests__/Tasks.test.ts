import { TASKS_SCOPES, TASKS_STATE_PREFIX, buildTaskBody, summarizeTask, toDue } from '../src/lib/tasksCore';
import { DRIVE_STATE_PREFIX } from '../src/lib/driveCore';
import { CAL_STATE_PREFIX } from '../src/lib/calendarCore';
import { buildAuthUrl } from '../src/lib/gmailCore';

describe('tasksCore', () => {
  test('due date becomes RFC 3339, junk throws', () => {
    expect(toDue('2026-12-25')).toBe('2026-12-25T00:00:00.000Z');
    expect(() => toDue('kal')).toThrow();
  });
  test('create needs a title; patch can clear due and reopen', () => {
    expect(() => buildTaskBody({}, true)).toThrow();
    expect(buildTaskBody({ due: '' }, false)).toEqual({ due: null });
    expect(buildTaskBody({ done: true }, false)).toEqual({ status: 'completed' });
    expect(buildTaskBody({ done: false }, false)).toEqual({ status: 'needsAction', completed: null });
  });
  test('summary line', () => {
    expect(summarizeTask({ id: 't1', title: 'Milk', status: 'completed', due: '2026-12-25T00:00:00.000Z' })).toBe(
      'id:t1 · [done] Milk · due 2026-12-25',
    );
  });
  test('own scope and a state marker different from the other services', () => {
    const u = buildAuthUrl('x.apps.googleusercontent.com', TASKS_STATE_PREFIX + 'a', 'c', TASKS_SCOPES);
    expect(u).toContain(encodeURIComponent('https://www.googleapis.com/auth/tasks'));
    expect(u).not.toContain('gmail');
    expect(u).not.toContain('include_granted_scopes');
    const all = [TASKS_STATE_PREFIX, DRIVE_STATE_PREFIX, CAL_STATE_PREFIX];
    expect(new Set(all).size).toBe(3);
    all.forEach(p => expect(p).toContain('~svc~'));
  });
});
