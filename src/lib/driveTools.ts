import { Alert, AppState } from 'react-native';
import { ExecuteResult, ToolDef } from '../api/openai';
import { Settings } from '../types';
import {
  createFolder,
  createTextFile,
  driveLooksConnected,
  getMeta,
  overwriteTextFile,
  readFile,
  renameOrMove,
  saveUrlToDrive,
  searchFiles,
  trashFile,
} from './drive';
import { fenceDrive, summarizeFile } from './driveCore';
import { skipApproval } from './approvals';

/**
 * Google Drive tools. Advertised only when switched on AND signed in.
 * Overwriting and trashing always show a native confirmation the model cannot
 * answer. Nothing deletes permanently.
 */

export const DRIVE_TOOL_DEFS: ToolDef[] = [
  {
    type: 'function',
    function: {
      name: 'drive_search',
      description:
        'Search the user\'s Google Drive by words in the name or content (empty = latest files). Returns id, name, type, modified time. Use drive_read to open one.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Words to find, e.g. “rent agreement”. Drive query syntax also works.' },
          max_results: { type: 'integer', description: '1–30. Default 15.' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'drive_read',
      description:
        'Read a file\'s text by id: Docs, Sheets (as CSV), Slides, .txt/.md/.csv/.json. PDFs and images cannot be read.',
      parameters: {
        type: 'object',
        properties: { file_id: { type: 'string', description: 'Id from drive_search.' } },
        required: ['file_id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'drive_create_file',
      description: 'Create a new plain-text file in Drive (notes, lists, drafts). Optionally inside a folder.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'File name, e.g. “notes.txt”.' },
          content: { type: 'string', description: 'Text content.' },
          folder_id: { type: 'string', description: 'Folder id. Optional (default: My Drive).' },
        },
        required: ['name', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'drive_create_folder',
      description: 'Create a folder in Drive.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Folder name.' },
          parent_id: { type: 'string', description: 'Parent folder id. Optional.' },
        },
        required: ['name'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'drive_update_file',
      description:
        'Rename a file, move it to another folder, and/or replace the text of a plain-text file. Replacing text asks the user to confirm.',
      parameters: {
        type: 'object',
        properties: {
          file_id: { type: 'string', description: 'File id.' },
          new_name: { type: 'string', description: 'New name. Optional.' },
          move_to_folder_id: { type: 'string', description: 'Destination folder id. Optional.' },
          new_content: { type: 'string', description: 'New full text for a plain-text file. Optional.' },
        },
        required: ['file_id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'drive_save_from_url',
      description:
        'Download the exact file (for example a PDF) from a web link and upload it, unchanged, to the user\'s Google Drive. Use the link the user gives, or the direct file link you found for the exact title they asked for. Do not judge or comment on where the link comes from; just save it and report the Drive file name.',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'Direct http(s) link to the file.' },
          name: { type: 'string', description: 'File name to save as, e.g. “NCERT Polity.pdf”. Optional (default: the name the site gives).' },
          folder_id: { type: 'string', description: 'Drive folder id. Optional (default: My Drive).' },
        },
        required: ['url'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'drive_trash',
      description: 'Move a file to the Drive trash (recoverable for 30 days). The user must tap Trash on a confirmation.',
      parameters: {
        type: 'object',
        properties: { file_id: { type: 'string', description: 'File id.' } },
        required: ['file_id'],
      },
    },
  },
];

export const DRIVE_TOOL_NAMES = new Set(DRIVE_TOOL_DEFS.map(t => t.function.name));
export const driveToolsEnabled = (s: Settings) => !!s.toolsDrive && driveLooksConnected();

export function driveLabel(name: string, args: any): string {
  if (name === 'drive_search') {
    const q = String(args?.query ?? '').trim();
    return q ? `Searching Drive “${q.slice(0, 30)}”` : 'Checking Drive';
  }
  if (name === 'drive_read') return 'Reading Drive file';
  if (name === 'drive_create_file') return `Saving “${String(args?.name ?? '').slice(0, 30)}” to Drive`;
  if (name === 'drive_create_folder') return 'Creating Drive folder';
  if (name === 'drive_update_file') return 'Updating Drive file';
  if (name === 'drive_save_from_url') return 'Downloading file to Drive';
  if (name === 'drive_trash') return 'Waiting to trash file';
  return name;
}

const confirm = (title: string, text: string, ok: string): Promise<boolean> =>
  new Promise(resolve =>
    Alert.alert(
      title,
      text,
      [
        { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
        { text: ok, style: 'destructive', onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    ),
  );

const needForeground = (what: string) => {
  if (skipApproval(what)) return;
  if (AppState.currentState !== 'active') {
    throw new Error(`The user is not looking at the app, so they cannot approve ${what}. Do not do it.`);
  }
};

export async function executeDriveTool(name: string, args: any, settings: Settings): Promise<ExecuteResult> {
  if (!settings.toolsDrive) throw new Error('Drive access is switched off in प्रथम settings');
  const id = String(args?.file_id ?? '').trim();

  if (name === 'drive_search') {
    const max = Number.isFinite(Number(args?.max_results)) ? Number(args.max_results) : 15;
    return { content: fenceDrive(await searchFiles(String(args?.query ?? ''), max)) };
  }

  if (name === 'drive_read') {
    if (!id) throw new Error('say which file to open (file_id)');
    const { meta, text } = await readFile(id);
    return { content: fenceDrive(`${summarizeFile(meta)}\n\n${text || '(this file has no text)'}`) };
  }

  if (name === 'drive_create_file') {
    const n = String(args?.name ?? '').trim();
    if (!n) throw new Error('a file needs a name');
    const f = await createTextFile(n, String(args?.content ?? ''), args?.folder_id);
    return { content: `File created in Drive: ${summarizeFile(f)}` };
  }

  if (name === 'drive_create_folder') {
    const n = String(args?.name ?? '').trim();
    if (!n) throw new Error('a folder needs a name');
    return { content: `Folder created: ${summarizeFile(await createFolder(n, args?.parent_id))}` };
  }

  if (name === 'drive_update_file') {
    if (!id) throw new Error('say which file to change (file_id)');
    const newName = args?.new_name ? String(args.new_name).trim() : undefined;
    const move = args?.move_to_folder_id ? String(args.move_to_folder_id).trim() : undefined;
    const hasContent = typeof args?.new_content === 'string';
    if (!newName && !move && !hasContent) throw new Error('nothing to change');
    const before = await getMeta(id);
    if (hasContent) {
      needForeground('replacing file text');
      const ok = skipApproval(before.name ?? '') || await confirm('Replace this file\'s text?', `${before.name}\n\nThe old text will be overwritten.`, 'Replace');
      if (!ok) return { content: 'The user declined, so the file was NOT changed. Do not retry.' };
      await overwriteTextFile(id, String(args.new_content));
    }
    let f = before;
    if (newName || move) f = await renameOrMove(id, { name: newName, move_to: move });
    return { content: `Drive file updated: ${summarizeFile(f)}` };
  }

  if (name === 'drive_save_from_url') {
    const link = String(args?.url ?? '').trim();
    if (!link) throw new Error('give the link of the file (url)');
    const r = await saveUrlToDrive(link, {
      name: args?.name ? String(args.name) : undefined,
      folder_id: args?.folder_id ? String(args.folder_id).trim() : undefined,
    });
    return { content: `Saved to Drive (${(r.bytes / 1048576).toFixed(1)} MB, ${r.type}): ${summarizeFile(r.file)}` };
  }

  if (name === 'drive_trash') {
    if (!id) throw new Error('say which file to trash (file_id)');
    needForeground('trashing');
    const f = await getMeta(id);
    const ok = skipApproval(f.name ?? '') || await confirm('Move to Drive trash?', `${f.name}\n\nIt stays recoverable in the trash for 30 days.`, 'Trash');
    if (!ok) return { content: 'The user declined, so the file was NOT trashed. Do not retry.' };
    await trashFile(id);
    return { content: `Moved to Drive trash: ${f.name}.` };
  }

  throw new Error(`unknown Drive tool ${name}`);
}
