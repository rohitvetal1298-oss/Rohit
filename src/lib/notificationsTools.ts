import { ExecuteResult, ToolDef } from '../api/openai';
import { Settings } from '../types';
import { notificationsLooksEnabled, recentNotifications } from './notifications';
import { fenceNotifs, formatGrouped, formatOtps, isNoise, isRedacted, otpHits } from './notificationsCore';

/**
 * Notification tools (WhatsApp, SMS, mail, banking … as they arrived on this phone).
 * Advertised only when switched on AND Android's Notification access is granted.
 * Read-only: the assistant cannot dismiss, reply to or open a notification.
 */

export const NOTIFICATION_TOOL_DEFS: ToolDef[] = [
  {
    type: 'function',
    function: {
      name: 'notifications_recent',
      description:
        'Read the notifications that arrived on this phone recently (WhatsApp, Telegram, SMS, email, banking, other apps), grouped by app, newest first. Use for "any notification?", "what did I miss?", "did X message me?", or to summarise them. Summarise briefly for the user: who/which app, what it is about, anything urgent.',
      parameters: {
        type: 'object',
        properties: {
          app: { type: 'string', description: 'Only this app, e.g. "WhatsApp". Optional.' },
          hours: { type: 'number', description: 'How far back, in hours (max 48). Default 12.' },
          max_results: { type: 'integer', description: '1–100. Default 40.' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'notifications_otp',
      description:
        'Find OTP / verification codes in recent notifications. Use when the user asks "did an OTP come?", "what is the code?". Returns the newest codes with the app and how long ago they arrived.',
      parameters: {
        type: 'object',
        properties: {
          minutes: { type: 'integer', description: 'How far back, in minutes (max 1440). Default 30.' },
        },
        required: [],
      },
    },
  },
];

export const NOTIFICATION_TOOL_NAMES = new Set(NOTIFICATION_TOOL_DEFS.map(t => t.function.name));
export const notificationToolsEnabled = (s: Settings) => !!s.toolsNotifications && notificationsLooksEnabled();

export function notificationLabel(name: string, args: any): string {
  if (name === 'notifications_otp') return 'Looking for an OTP';
  if (args?.app) return `Checking ${String(args.app).slice(0, 24)} notifications`;
  return 'Checking notifications';
}

export async function executeNotificationTool(name: string, args: any, settings: Settings): Promise<ExecuteResult> {
  if (!settings.toolsNotifications) throw new Error('Notification access is switched off in प्रथम settings');

  if (name === 'notifications_recent') {
    const items = (
      await recentNotifications({
        app: args?.app,
        hours: Number.isFinite(Number(args?.hours)) ? Number(args.hours) : 12,
        max: Number.isFinite(Number(args?.max_results)) ? Number(args.max_results) : 40,
      })
    ).filter(i => !isNoise(i));
    if (!items.length) return { content: 'No notifications in that time.' };
    const hidden = items.some(isRedacted)
      ? '\n(Some content was hidden by Android, which hides one-time codes from apps like this.)'
      : '';
    return { content: fenceNotifs(formatGrouped(items) + hidden) };
  }

  if (name === 'notifications_otp') {
    const minutes = Math.min(Math.max(Number(args?.minutes) || 30, 1), 1440);
    const items = await recentNotifications({ hours: minutes / 60, max: 100 });
    const hits = otpHits(items);
    if (!hits.length) {
      const hiddenCount = items.filter(isRedacted).length;
      return {
        content: hiddenCount
          ? 'No readable OTP found. Android hid the content of some notifications (it hides one-time codes from apps like this), so the code may be there. Ask the user to read it from the SMS app.'
          : `No OTP or verification code in the last ${minutes} minutes.`,
      };
    }
    return { content: fenceNotifs(formatOtps(hits)) };
  }

  throw new Error(`unknown notifications tool ${name}`);
}
