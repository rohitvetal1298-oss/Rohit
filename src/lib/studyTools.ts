import { ExecuteResult, ToolDef } from '../api/openai';
import { toMinutes, shortTopic } from './studyCore';
import { logStudy, markTopicDone, studyStatusText, unmarkTopic } from './studyStore';
import { fmtDur } from './usageCore';

/**
 * Padhai tracker ke chat tools. Phone par ghante apne aap nahi pata chalte (TV par cast karke
 * padhne par screen time me nahi dikhta), isliye aap bolkar batate ho; yahin se report banti hai.
 */
export const STUDY_TOOL_DEFS: ToolDef[] = [
  {
    type: 'function',
    function: {
      name: 'log_study',
      description:
        'Record study time for the user ("aaj 3 ghante padha", "kal 90 minute GS2"). Adds to that day. Give hours and/or minutes. Use date only for a past day, as YYYY-MM-DD; default today.',
      parameters: {
        type: 'object',
        properties: {
          hours: { type: 'number', description: 'Hours studied, may be fractional.' },
          minutes: { type: 'number', description: 'Extra minutes.' },
          topic: { type: 'string', description: 'What was studied. Optional.' },
          date: { type: 'string', description: 'YYYY-MM-DD, default today.' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'mark_topic_done',
      description:
        'Mark a UPSC syllabus topic (GS1 to GS4) as finished, e.g. "संविधान वाला topic पूरा हुआ", "GS3 कृषि done". It matches the words against the real syllabus lines. If several lines match it changes nothing and lists them: ask the user which one. Set undo=true to unmark.',
      parameters: {
        type: 'object',
        properties: {
          topic: { type: 'string', description: 'Words naming the topic, optionally with the paper (GS2).' },
          undo: { type: 'boolean', description: 'Unmark instead.' },
        },
        required: ['topic'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'study_status',
      description: 'Show study hours (today, last 7 days), syllabus progress per GS paper and the next topics left.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
];

export const STUDY_TOOL_NAMES = new Set(STUDY_TOOL_DEFS.map(t => t.function.name));

export function studyLabel(name: string): string {
  if (name === 'log_study') return 'Saving study time';
  if (name === 'mark_topic_done') return 'Updating syllabus progress';
  return 'Reading study status';
}

export async function executeStudyTool(name: string, args: any): Promise<ExecuteResult> {
  if (name === 'log_study') {
    const mins = toMinutes(args?.hours, args?.minutes);
    if (mins <= 0) throw new Error('say how long (hours or minutes)');
    const total = await logStudy(mins, args?.topic ? String(args.topic) : undefined, args?.date ? String(args.date) : undefined);
    return { content: `Saved ${fmtDur(mins * 60_000)}. That day's total is now ${fmtDur(total * 60_000)}.` };
  }

  if (name === 'mark_topic_done') {
    const topic = String(args?.topic ?? '').trim();
    if (!topic) throw new Error('say which topic');
    if (args?.undo) {
      const ok = await unmarkTopic(topic);
      return { content: ok ? 'Unmarked.' : 'No single finished topic matched, so nothing was changed.' };
    }
    const r = await markTopicDone(topic);
    if (r.kind === 'none') return { content: 'No syllabus line matched those words. Ask the user to name the topic differently, or the paper (GS1 to GS4).' };
    if (r.kind === 'ambiguous') {
      return {
        content:
          'Several syllabus lines match, so nothing was changed. Ask the user which one:\n' +
          r.options.map((t, i) => `${i + 1}. ${shortTopic(t.text, 90)} (${t.paperShort})`).join('\n'),
      };
    }
    const t = r.topics[0];
    return { content: `Marked done: ${shortTopic(t.text, 90)} (${t.paperShort}).` };
  }

  if (name === 'study_status') return { content: await studyStatusText() };
  throw new Error(`unknown tool ${name}`);
}
