import { skipApproval } from './approvals';
import { Alert, AppState } from 'react-native';
import { ExecuteResult, ToolDef } from '../api/openai';
import { Settings } from '../types';
import {
  calendarLooksConnected,
  createEvent,
  deleteEvent,
  getEvent,
  listCalendars,
  listEvents,
  updateEvent,
} from './calendar';
import { fenceCalendar, summarizeEvent } from './calendarCore';

/**
 * Google Calendar tools. Advertised only when switched on AND signed in.
 * Deleting always shows a native confirmation the model cannot answer.
 */

const EVENT_PROPS = {
  title: { type: 'string', description: 'Event title.' },
  start: { type: 'string', description: 'Start: YYYY-MM-DD (all day) or YYYY-MM-DDTHH:MM:SS (with +05:30 or Z, or give time_zone).' },
  end: { type: 'string', description: 'End, same format. Optional: defaults to +1 hour (or +1 day for all-day).' },
  description: { type: 'string', description: 'Notes. Optional.' },
  location: { type: 'string', description: 'Place. Optional.' },
  attendees: { type: 'string', description: 'Guest emails, comma separated. Optional.' },
  time_zone: { type: 'string', description: 'IANA zone like Asia/Kolkata when start has no offset. Optional.' },
  calendar_id: { type: 'string', description: 'Calendar id from calendar_list. Default: primary.' },
};

export const CALENDAR_TOOL_DEFS: ToolDef[] = [
  {
    type: 'function',
    function: {
      name: 'calendar_list_events',
      description:
        'List the user\'s Google Calendar events between two times (default: now → 7 days). Returns id, time, title, place. Use before changing or deleting an event.',
      parameters: {
        type: 'object',
        properties: {
          time_min: { type: 'string', description: 'ISO start, e.g. 2026-12-12T00:00:00+05:30. Default now.' },
          time_max: { type: 'string', description: 'ISO end. Default 7 days after time_min.' },
          query: { type: 'string', description: 'Free-text filter. Optional.' },
          max_results: { type: 'integer', description: '1–50. Default 20.' },
          calendar_id: EVENT_PROPS.calendar_id,
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'calendar_list_calendars',
      description: 'List the user\'s calendars (ids and names).',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'calendar_create_event',
      description: 'Add an event to the user\'s Google Calendar. Use when the user asks to schedule / add / book something.',
      parameters: { type: 'object', properties: EVENT_PROPS, required: ['title', 'start'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'calendar_update_event',
      description: 'Change an existing event (only the fields you pass). Get event_id from calendar_list_events.',
      parameters: {
        type: 'object',
        properties: { event_id: { type: 'string', description: 'Event id.' }, ...EVENT_PROPS },
        required: ['event_id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'calendar_delete_event',
      description: 'Delete an event. The user must tap Delete on a confirmation; if they decline nothing is deleted.',
      parameters: {
        type: 'object',
        properties: {
          event_id: { type: 'string', description: 'Event id.' },
          calendar_id: EVENT_PROPS.calendar_id,
        },
        required: ['event_id'],
      },
    },
  },
];

export const CALENDAR_TOOL_NAMES = new Set(CALENDAR_TOOL_DEFS.map(t => t.function.name));
export const calendarToolsEnabled = (s: Settings) => !!s.toolsCalendar && calendarLooksConnected();

export function calendarLabel(name: string, args: any): string {
  if (name === 'calendar_list_events') return 'Checking calendar';
  if (name === 'calendar_list_calendars') return 'Listing calendars';
  if (name === 'calendar_create_event') return `Adding “${String(args?.title ?? '').slice(0, 30)}” to calendar`;
  if (name === 'calendar_update_event') return 'Updating calendar event';
  if (name === 'calendar_delete_event') return 'Waiting to delete event';
  return name;
}

const askToDelete = (text: string): Promise<boolean> =>
  new Promise(resolve =>
    Alert.alert('Delete this event?', text, [
      { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
      { text: 'Delete', style: 'destructive', onPress: () => resolve(true) },
    ], { cancelable: true, onDismiss: () => resolve(false) }),
  );

export async function executeCalendarTool(name: string, args: any, settings: Settings): Promise<ExecuteResult> {
  if (!settings.toolsCalendar) throw new Error('Calendar access is switched off in प्रथम settings');

  if (name === 'calendar_list_calendars') return { content: await listCalendars() };

  if (name === 'calendar_list_events') {
    const text = await listEvents({
      time_min: args?.time_min,
      time_max: args?.time_max,
      query: args?.query,
      max: Number.isFinite(Number(args?.max_results)) ? Number(args.max_results) : undefined,
      calendar_id: args?.calendar_id,
    });
    return { content: fenceCalendar(text) };
  }

  if (name === 'calendar_create_event') {
    const e = await createEvent(args ?? {});
    return { content: `Event created: ${summarizeEvent(e)}` };
  }

  if (name === 'calendar_update_event') {
    const id = String(args?.event_id ?? '').trim();
    if (!id) throw new Error('say which event to change (event_id)');
    const e = await updateEvent(id, args ?? {});
    return { content: `Event updated: ${summarizeEvent(e)}` };
  }

  if (name === 'calendar_delete_event') {
    const id = String(args?.event_id ?? '').trim();
    if (!id) throw new Error('say which event to delete (event_id)');
    const ev = await getEvent(id, args?.calendar_id);
    const skip = skipApproval(summarizeEvent(ev));
    if (!skip && AppState.currentState !== 'active') {
      throw new Error('The user is not looking at the app, so they cannot approve deleting. Do not delete.');
    }
    const ok = skip || await askToDelete(summarizeEvent(ev));
    if (!ok) return { content: 'The user declined, so the event was NOT deleted. Do not retry.' };
    await deleteEvent(id, args?.calendar_id);
    return { content: `Event deleted: ${ev.summary ?? id}.` };
  }

  throw new Error(`unknown Calendar tool ${name}`);
}
