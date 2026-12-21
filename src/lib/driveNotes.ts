import { createFolder, createTextFile, getMeta, listFilesRaw, overwriteTextFile, readFile, renameOrMove, trashFile } from './drive';
import { escapeQ, DriveFile } from './driveCore';
import { CreateNoteArgs, NOTES_FOLDER, noteFileContent, noteFileName, stripTxt } from './keepCore';

/**
 * Notes stored as text files in the Drive folder "Prathama Notes".
 * Works for personal @gmail.com accounts (no Keep API needed) and uses the
 * Drive sign-in that already exists. Delete only moves a note to Drive trash.
 */

let folderId: string | null = null;

async function folder(): Promise<string> {
  if (folderId) return folderId;
  const q = `name = '${escapeQ(NOTES_FOLDER)}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`;
  const found = await listFilesRaw(q, 1);
  folderId = found[0]?.id ?? (await createFolder(NOTES_FOLDER)).id ?? null;
  if (!folderId) throw new Error('Could not create the notes folder in Drive');
  return folderId;
}

const line = (f: DriveFile, body?: string) =>
  `id:${f.id} · ${stripTxt(f.name)} · ${(f.modifiedTime ?? '').slice(0, 10)}${
    body ? `\n   ${body.replace(/\s+/g, ' ').slice(0, 140)}` : ''
  }`;

export async function listDriveNotes(a: { max?: number; query?: string }): Promise<string> {
  const parent = await folder();
  const max = Math.min(Math.max(a.max ?? 20, 1), 50);
  const term = a.query?.trim();
  const q = `'${parent}' in parents and trashed = false${term ? ` and fullText contains '${escapeQ(term)}'` : ''}`;
  const files = await listFilesRaw(q, max);
  if (!files.length) return term ? `No notes matched “${term}”.` : 'No notes.';
  return files.map(f => line(f)).join('\n');
}

export async function getDriveNote(id: string): Promise<{ meta: DriveFile; text: string }> {
  const { meta, text } = await readFile(id, 20000);
  return { meta, text };
}

export async function createDriveNote(a: CreateNoteArgs): Promise<string> {
  const content = noteFileContent(a);
  const f = await createTextFile(noteFileName(a), content, await folder());
  return line(f, content);
}

export async function updateDriveNote(id: string, a: CreateNoteArgs & { append?: boolean }): Promise<string> {
  const cur = await getMeta(id);
  let f = cur;
  if (a.text !== undefined || a.items !== undefined) {
    let content = noteFileContent({ text: a.text, items: a.items, title: a.title || 'x' });
    if (a.append) {
      const old = (await readFile(id, 20000)).text;
      content = `${old.replace(/\s+$/, '')}\n${content}`;
    }
    f = await overwriteTextFile(id, content);
  }
  if (a.title?.trim()) f = await renameOrMove(id, { name: noteFileName({ title: a.title }) });
  return line(f);
}

export async function trashDriveNote(id: string): Promise<void> {
  await trashFile(id);
}

/**
 * Ek hi naam ki note: ho to uski jagah naya paath, na ho to nayi banao. "गलती की कॉपी" jaisi
 * chalti rehne wali note ke liye, taaki har baar nayi file na bane.
 */
export async function upsertDriveNote(title: string, text: string): Promise<string> {
  const parent = await folder();
  const name = noteFileName({ title });
  const content = noteFileContent({ title, text });
  const found = await listFilesRaw(`'${parent}' in parents and name = '${escapeQ(name)}' and trashed = false`, 1);
  const f = found[0]?.id ? await overwriteTextFile(found[0].id, content) : await createTextFile(name, content, parent);
  return line(f);
}
