import { buildEventBody, summarizeEvent, toEventTime, CALENDAR_SCOPES, CAL_STATE_PREFIX } from '../src/lib/calendarCore';
import { buildAuthUrl, GMAIL_SCOPES } from '../src/lib/gmailCore';

describe('calendarCore', () => {
  test('all-day and timed events parse, junk throws', () => {
    expect(toEventTime('2026-12-25')).toEqual({ date: '2026-12-25' });
    expect(toEventTime('2026-12-25T10:00:00+05:30')).toEqual({ dateTime: '2026-12-25T10:00:00+05:30' });
    expect(toEventTime('2026-12-25T10:00:00', 'Asia/Kolkata')).toEqual({ dateTime: '2026-12-25T10:00:00', timeZone: 'Asia/Kolkata' });
    expect(() => toEventTime('kal subah')).toThrow();
  });
  test('end defaults: +1 hour, +1 day for all-day', () => {
    expect(buildEventBody({ title: 'x', start: '2026-12-25T10:00:00Z' }, true).end.dateTime).toBe('2026-12-25T11:00:00.000Z');
    expect(buildEventBody({ title: 'x', start: '2026-12-31' }, true).end).toEqual({ date: '2027-01-01' });
  });
  test('create needs title+start, patch does not; bad guest email throws', () => {
    expect(() => buildEventBody({ title: 'x' }, true)).toThrow();
    expect(buildEventBody({ location: 'Pune' }, false)).toEqual({ location: 'Pune' });
    expect(() => buildEventBody({ attendees: 'nope' }, false)).toThrow();
  });
  test('summary line', () => {
    expect(summarizeEvent({ id: 'a1', summary: 'Meet', start: { date: '2026-12-25' }, end: { date: '2026-12-26' } })).toContain('id:a1');
  });
  test('calendar auth url uses calendar scope only, no merged grants', () => {
    const u = buildAuthUrl('x.apps.googleusercontent.com', CAL_STATE_PREFIX + 'a', 'c', CALENDAR_SCOPES);
    expect(u).toContain(encodeURIComponent('https://www.googleapis.com/auth/calendar'));
    expect(u).not.toContain('gmail');
    expect(u).not.toContain('include_granted_scopes');
    expect(buildAuthUrl('x', 's', 'c')).toContain(encodeURIComponent(GMAIL_SCOPES[0]));
  });
});
