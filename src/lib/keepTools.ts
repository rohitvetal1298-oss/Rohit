import { skipApproval } from './approvals';
import { Alert, AppState } from 'react-native';
import { ExecuteResult, ToolDef } from '../api/openai';
import { Settings } from '../types';
import { createNote, deleteNote, getNote, keepLooksConnected, listNotes } from './keep';
import { driveLooksConnected } from './drive';
import { createDriveNote, getDriveNote, listDriveNotes, trashDriveNote, updateDriveNote } from './driveNotes';
import { fenceKeep, stripTxt, summarizeNote } from './keepCore';

/**
 * Google Keep tools. Advertised only when switched on AND signed in.
 * The Keep API cannot edit a note, so there is no update tool: to change a
 * note the assistant creates a new one (and may offer to delete the old one).
 * Deleting always shows a native confirmation the model cannot answer.
 */

export const KEEP_TOOL_DEFS: ToolDef[] = [
  {
    type: 'function',
    function: {
      name: 'keep_list',
      description:
        'List the user\'s Google Keep notes (newest first), optionally only those containing some text. Returns id, title, a preview and date. Use before reading or deleting a note.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Only notes whose title or text contains this. Optional.' },
          max_results: { type: 'integer', description: '1–50. Default 20.' },
          include_trashed: { type: 'boolean', description: 'Also show notes in the trash. Default false.' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'keep_get',
      description: 'Read one Keep note in full (title and complete text or checklist).',
      parameters: {
        type: 'object',
        properties: { note_id: { type: 'string', description: 'Note id from keep_list.' } },
        required: ['note_id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'keep_create',
      description:
        'Create a new Google Keep note. Use text for a plain note, or items for a checklist (not both). Use when the user says save a note / add to Keep / make a list.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Note title. Optional.' },
          text: { type: 'string', description: 'The note text. Optional if items is given.' },
          items: {
            type: 'array',
            items: { type: 'string' },
            description: 'Checklist items, one per entry. Start an entry with "[x]" to create it already checked.',
          },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'keep_delete',
      description:
        'Delete a Keep note for good (the Keep API cannot undo this). The user must tap Delete on a confirmation; if they decline nothing is deleted.',
      parameters: {
        type: 'object',
        properties: { note_id: { type: 'string', description: 'Note id from keep_list.' } },
        required: ['note_id'],
      },
    },
  },
];

KEEP_TOOL_DEFS.push({
  type: 'function',
  function: {
    name: 'keep_update',
    description:
      'Edit an existing note (only when notes are kept in Drive, i.e. a personal Gmail account). Give new text or items, optionally append=true to add to the end, and/or a new title.',
    parameters: {
      type: 'object',
      properties: {
        note_id: { type: 'string', description: 'Note id from keep_list.' },
        title: { type: 'string', description: 'New title. Optional.' },
        text: { type: 'string', description: 'New text. Optional.' },
        items: { type: 'array', items: { type: 'string' }, description: 'New checklist items. Optional.' },
        append: { type: 'boolean', description: 'Add to the end instead of replacing. Default false.' },
      },
      required: ['note_id'],
    },
  },
});

export const KEEP_TOOL_NAMES = new Set(KEEP_TOOL_DEFS.map(t => t.function.name));
/**
 * Real Keep (Workspace accounts) when signed in, otherwise notes in Drive
 * ("Prathama Notes" folder) for personal Gmail, which the Keep API refuses.
 */
const useKeepApi = () => keepLooksConnected();
export const keepToolsEnabled = (s: Settings) => !!s.toolsKeep && (keepLooksConnected() || driveLooksConnected());

export function keepLabel(name: string, args: any): string {
  if (name === 'keep_list') return args?.query ? `Searching Keep for “${String(args.query).slice(0, 30)}”` : 'Checking Keep notes';
  if (name === 'keep_get') return 'Reading Keep note';
  if (name === 'keep_create') return `Saving note “${String(args?.title ?? args?.text ?? '').slice(0, 30)}”`;
  if (name === 'keep_update') return 'Updating note';
  if (name === 'keep_delete') return 'Waiting to delete note';
  return name;
}

const askToDelete = (text: string): Promise<boolean> =>
  new Promise(resolve =>
    Alert.alert(
      'Delete this Keep note?',
      `${text}\n\nThis cannot be undone.`,
      [
        { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
        { text: 'Delete', style: 'destructive', onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    ),
  );

export async function executeKeepTool(name: string, args: any, settings: Settings): Promise<ExecuteResult> {
  if (!settings.toolsKeep) throw new Error('Keep access is switched off in प्रथम settings');

  if (!useKeepApi()) return executeDriveNote(name, args);

  if (name === 'keep_update') {
    throw new Error('The Keep API cannot edit a note. Create a new note instead.');
  }

  if (name === 'keep_list') {
    const text = await listNotes({
      query: args?.query,
      include_trashed: !!args?.include_trashed,
      max: Number.isFinite(Number(args?.max_results)) ? Number(args.max_results) : undefined,
    });
    return { content: fenceKeep(text) };
  }

  if (name === 'keep_get') {
    const id = String(args?.note_id ?? '').trim();
    if (!id) throw new Error('say which note to read (note_id)');
    return { content: fenceKeep(summarizeNote(await getNote(id), true)) };
  }

  if (name === 'keep_create') {
    const n = await createNote({
      title: args?.title,
      text: args?.text,
      items: Array.isArray(args?.items) ? args.items : undefined,
    });
    return { content: `Note saved to Keep: ${summarizeNote(n)}` };
  }

  if (name === 'keep_delete') {
    const id = String(args?.note_id ?? '').trim();
    if (!id) throw new Error('say which note to delete (note_id)');
    const n = await getNote(id);
    const skip = skipApproval(summarizeNote(n));
    if (!skip && AppState.currentState !== 'active') {
      throw new Error('The user is not looking at the app, so they cannot approve deleting. Do not delete.');
    }
    if (!skip && !(await askToDelete(summarizeNote(n)))) {
      return { content: 'The user declined, so the note was NOT deleted. Do not retry.' };
    }
    await deleteNote(id);
    return { content: `Note deleted: ${n.title ?? id}.` };
  }

  throw new Error(`unknown Keep tool ${name}`);
}

/** Same tools, backed by text files in Drive (works with a personal @gmail.com account). */
async function executeDriveNote(name: string, args: any): Promise<ExecuteResult> {
  const id = String(args?.note_id ?? '').trim();
  if (name === 'keep_list') {
    const text = await listDriveNotes({
      query: args?.query,
      max: Number.isFinite(Number(args?.max_results)) ? Number(args.max_results) : undefined,
    });
    return { content: fenceKeep(text) };
  }
  if (name === 'keep_get') {
    if (!id) throw new Error('say which note to read (note_id)');
    const n = await getDriveNote(id);
    return { content: fenceKeep(`${stripTxt(n.meta.name)}\n${n.text}`) };
  }
  if (name === 'keep_create') {
    const r = await createDriveNote({
      title: args?.title,
      text: args?.text,
      items: Array.isArray(args?.items) ? args.items : undefined,
    });
    return { content: `Note saved in Drive › Prathama Notes: ${r}` };
  }
  if (name === 'keep_update') {
    if (!id) throw new Error('say which note to update (note_id)');
    const r = await updateDriveNote(id, {
      title: args?.title,
      text: args?.text,
      items: Array.isArray(args?.items) ? args.items : undefined,
      append: !!args?.append,
    });
    return { content: `Note updated: ${r}` };
  }
  if (name === 'keep_delete') {
    if (!id) throw new Error('say which note to delete (note_id)');
    const n = await getDriveNote(id);
    const skip = skipApproval(`${n.meta.name}\n${n.text.slice(0, 200)}`);
    if (!skip && AppState.currentState !== 'active') {
      throw new Error('The user is not looking at the app, so they cannot approve deleting. Do not delete.');
    }
    if (!skip && !(await askToDelete(`${stripTxt(n.meta.name)}\n${n.text.slice(0, 200)}`))) {
      return { content: 'The user declined, so the note was NOT deleted. Do not retry.' };
    }
    await trashDriveNote(id);
    return { content: `Note moved to Drive trash: ${stripTxt(n.meta.name)}.` };
  }
  throw new Error(`unknown Keep tool ${name}`);
}
