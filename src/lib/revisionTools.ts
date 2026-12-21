import { ExecuteResult, ToolDef } from '../api/openai';
import { Settings } from '../types';
import { dueOn, filterMistakes, dueSummary, upcoming } from './revisionCore';
import { loadRevisions, saveMistake, saveTopic, updateNotebook, type PushResult } from './revisionStore';
import { localDate } from './usageCore';

/**
 * Spaced revision ke chat tools. Model padhaye hue vishay se sawal banata hai (ya galat MCQ
 * ko jyon ka tyon deta hai); ऐप 1, 7, 30 din baad ki entry Tasks/Calendar me banata hai.
 */
export const REVISION_TOOL_DEFS: ToolDef[] = [
  {
    type: 'function',
    function: {
      name: 'save_revision_topic',
      description:
        'Save a topic for spaced revision: after 1, 7 and 30 days a reminder with a flashcard question appears in Google Tasks (or Calendar). Write 1 to 3 flashcards from what was actually taught in this conversation: cards[0] is used on day 1 (plain recall), cards[1] on day 7 (a different angle, ideally an MCQ-style or why/how question), cards[2] on day 30 (a Mains-style question). Facts only from the conversation or its sources. Use when the user says to remember, revise or save a topic.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Short topic name.' },
          paper: { type: 'string', description: 'e.g. "सामान्य अध्ययन दो". Optional.' },
          cards: {
            type: 'array',
            minItems: 1,
            maxItems: 3,
            items: {
              type: 'object',
              properties: { q: { type: 'string' }, a: { type: 'string' } },
              required: ['q', 'a'],
            },
          },
          where: { type: 'string', enum: ['auto', 'tasks', 'calendar', 'both'], description: 'Default auto: Tasks if connected, else Calendar.' },
        },
        required: ['title', 'cards'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'save_mistake',
      description:
        'The user got an MCQ wrong (or says "save this mistake"). Adds it to the mistake notebook ("गलती की कॉपी", a Drive note) and schedules the same question again after 1, 7 and 30 days in Google Tasks (or Calendar). Pass the question and options exactly as asked, the correct answer and a one or two line reason. If the same question is saved again it counts as wrong again and the 1/7/30 cycle restarts.',
      parameters: {
        type: 'object',
        properties: {
          question: { type: 'string' },
          options: { type: 'array', items: { type: 'string' }, minItems: 2, maxItems: 6 },
          your_answer: { type: 'string', description: 'What the user chose.' },
          correct_answer: { type: 'string' },
          explanation: { type: 'string', description: 'Why it is correct, short.' },
          paper: { type: 'string', description: 'e.g. "सामान्य अध्ययन तीन".' },
          topic: { type: 'string', description: 'Short topic label.' },
          where: { type: 'string', enum: ['auto', 'tasks', 'calendar', 'both'] },
        },
        required: ['question', 'options', 'correct_answer'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_mistakes',
      description: 'Show saved wrong MCQs from the mistake notebook, newest first. Use to quiz the user again or to show the notebook.',
      parameters: {
        type: 'object',
        properties: {
          paper: { type: 'string' },
          query: { type: 'string' },
          max: { type: 'number', description: 'Default 10.' },
          update_drive: { type: 'boolean', description: 'Also rewrite the Drive notebook note now.' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'revision_due',
      description: 'What is due for revision today, and how many reminders fall in the next 7 days.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
];

export const REVISION_TOOL_NAMES = new Set(REVISION_TOOL_DEFS.map(t => t.function.name));

export function revisionLabel(name: string): string {
  if (name === 'save_revision_topic') return 'Scheduling revision';
  if (name === 'save_mistake') return 'Saving to the mistake notebook';
  if (name === 'list_mistakes') return 'Reading the mistake notebook';
  return 'Checking what is due';
}

const where = (r: PushResult) =>
  r.created
    ? `${r.created} reminders created in ${r.where}.`
    : r.where === 'कहीं नहीं'
      ? 'Tasks and Calendar are not connected, so no reminders were created; they are saved in the app and will be created once one is connected (the morning job retries).'
      : `No reminder could be created (${r.errors[0] ?? 'unknown'}); it will be retried each morning.`;

export async function executeRevisionTool(name: string, args: any, settings: Settings): Promise<ExecuteResult> {
  if (name === 'save_revision_topic') {
    const cards = Array.isArray(args?.cards) ? args.cards.map((c: any) => ({ q: c?.q, a: c?.a })) : [];
    const { item, result } = await saveTopic(settings, { title: args?.title, paper: args?.paper, cards, where: args?.where });
    return {
      content: `Saved “${item.title}” for revision on ${item.steps.map(s => s.due).join(', ')}. ${where(result)}`,
    };
  }

  if (name === 'save_mistake') {
    const r = await saveMistake(settings, {
      question: args?.question,
      options: Array.isArray(args?.options) ? args.options : [],
      yours: args?.your_answer,
      correct: args?.correct_answer,
      why: args?.explanation,
      paper: args?.paper,
      topic: args?.topic,
      where: args?.where,
    });
    const nb = r.notebook === 'updated' ? 'The Drive notebook is updated.' : `The Drive notebook was not updated (${r.notebook}).`;
    return {
      content:
        `${r.repeat ? `Wrong again (${r.item.mistake!.times} times); the cycle restarts.` : 'Added to the mistake notebook.'} ` +
        `Revision on ${r.item.steps.map(s => s.due).join(', ')}. ${where(r.result)} ${nb}`,
    };
  }

  if (name === 'list_mistakes') {
    const items = await loadRevisions();
    if (args?.update_drive) await updateNotebook(settings, items);
    const list = filterMistakes(items, { paper: args?.paper, query: args?.query, max: args?.max });
    if (!list.length) return { content: 'No saved wrong questions match.' };
    return {
      content: list
        .map((i, n) => {
          const m = i.mistake!;
          return `${n + 1}. ${m.question}\n   Options: ${m.options.join(' | ')}\n   Correct: ${m.correct}${m.why ? `. ${m.why}` : ''}${m.yours ? ` (user chose: ${m.yours})` : ''}\n   Wrong ${m.times}x, last ${m.last}${i.paper ? `, ${i.paper}` : ''}`;
        })
        .join('\n'),
    };
  }

  if (name === 'revision_due') {
    const items = await loadRevisions();
    const today = localDate(Date.now());
    const due = dueOn(items, today);
    return {
      content:
        `${dueSummary(due)}\nNext 7 days: ${upcoming(items, today, 7)} reminders.` +
        (due.length ? `\n${due.map(d => `- ${d.item.title}: ${d.card.q}\n  answer: ${d.card.a}`).join('\n')}` : ''),
    };
  }
  throw new Error(`unknown tool ${name}`);
}
