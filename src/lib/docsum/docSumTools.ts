import { ExecuteResult, ToolDef } from '../../api/openai';
import { Settings } from '../../types';
import { notesForRange } from './pipeline';
import { lectureNotesFromYouTube, publishNotes, publishLine } from '../lectureNotes';
import {
  activeJob,
  clearPickedDoc,
  docStore,
  docSumToolsEnabled,
  getPickedDoc,
  listJobs,
  loadJob,
  loadResult,
  pickDocument,
  resumeSummary,
  startSummary,
} from './runtime';

/**
 * Chat tools for long documents. The model starts a job, then asks for its
 * status; the heavy work (key rotation, retries, merging) never goes through
 * the chat model's context.
 */

export const DOCSUM_TOOL_NAMES = new Set(['summarize_document', 'document_summary_status', 'document_notes', 'youtube_lecture_notes']);

export const docSumToolsOn = (s: Settings) => docSumToolsEnabled(s);

export const DOCSUM_TOOL_DEFS: ToolDef[] = [
  {
    type: 'function',
    function: {
      name: 'summarize_document',
      description:
        'Summarise a document of any size (PDF, Word, PowerPoint, Excel, EPUB, text, image, audio) with page citations. ' +
        'The speed is picked from the file size: up to 100 pages = fast (well under a minute, one request); 101-500 pages = medium (about 1 minute); over 500 pages = deep (about 5 minutes, up to 1000+ pages). ' +
        'Opens the phone file chooser unless the user already picked a file in Settings › Document summary. ' +
        'It runs in the background: after starting, tell the user it has started and how long it should take, then call document_summary_status; for a fast job one status call shortly after is enough.',
      parameters: {
        type: 'object',
        properties: {
          pick_new: { type: 'boolean', description: 'true = always open the file chooser, even if a file was picked earlier.' },
          mode: { type: 'string', enum: ['general', 'upsc', 'technical'], description: 'upsc = exam-oriented notes (Prelims facts, Mains angles, probable questions). Default general.' },
          detail: { type: 'string', enum: ['brief', 'standard', 'detailed'], description: 'Default standard.' },
          language: { type: 'string', description: 'Language of the summary, e.g. "English", "Hindi (Devanagari)", "Hinglish". Default: same as the document.' },
          focus: { type: 'string', description: 'Optional: what the user especially wants from the document.' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'document_summary_status',
      description:
        'Progress of a document summary, or the finished summary. Without job_id it reports the latest job. Set resume=true to continue a paused job.',
      parameters: {
        type: 'object',
        properties: {
          job_id: { type: 'string' },
          resume: { type: 'boolean', description: 'Continue a paused job (it keeps all finished work).' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'document_notes',
      description:
        'Detailed notes of a finished or partly finished summary job for a page range, with page citations. Use it to answer specific questions about the document that the summary does not cover.',
      parameters: {
        type: 'object',
        properties: {
          job_id: { type: 'string' },
          from_page: { type: 'integer' },
          to_page: { type: 'integer' },
        },
        required: ['from_page', 'to_page'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'youtube_lecture_notes',
      description:
        'Make study notes from a YouTube lecture link (UPSC style). The video is watched and heard by Gemini itself, so the notes hold the speaker\'s points with [mm:ss] timestamps, what the slides and board show, Prelims facts, Mains points, syllabus link and flashcard questions, not only a transcript. Takes about 1-4 minutes for a one-hour lecture. Use when the user gives a YouTube link and wants notes or a summary. For a PDF (NCERT etc.) use summarize_document with mode upsc instead.',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'YouTube video link.' },
          detail: { type: 'string', enum: ['brief', 'standard', 'detailed'], description: 'Default standard.' },
          language: { type: 'string', description: 'e.g. "Hindi (Devanagari)", "English", "Hinglish". Default Hindi (Devanagari).' },
          focus: { type: 'string', description: 'Optional: what the user especially wants from the lecture.' },
          save_to_drive: { type: 'boolean', description: 'Save the notes as a note in Drive. Default true.' },
          send_telegram: { type: 'boolean', description: 'Also send the notes to the user\'s Telegram Saved Messages. Default false.' },
        },
        required: ['url'],
      },
    },
  },
];

export function docSumLabel(name: string): string {
  if (name === 'summarize_document') return 'Starting document summary';
  if (name === 'document_summary_status') return 'Checking summary progress';
  if (name === 'youtube_lecture_notes') return 'Watching the lecture and making notes';
  return 'Reading document notes';
}

const MAX_RETURN_CHARS = 14_000;

async function latestJobId(): Promise<string | null> {
  const jobs = await listJobs(docStore);
  return jobs[0]?.id ?? null;
}

export async function executeDocSumTool(name: string, args: any, settings: Settings): Promise<ExecuteResult> {
  if (name === 'youtube_lecture_notes') {
    const url = String(args?.url ?? '').trim();
    if (!url) throw new Error('give the YouTube link (url)');
    const r = await lectureNotesFromYouTube(settings, url, {
      detail: args?.detail,
      language: args?.language,
      focus: args?.focus,
    });
    const pub = await publishNotes({
      title: r.title,
      text: r.text,
      source: r.url,
      drive: args?.save_to_drive !== false,
      telegram: !!args?.send_telegram,
    });
    const cut = r.text.length > MAX_RETURN_CHARS;
    return {
      content:
        `Notes of “${r.title}” are ready. ${publishLine(pub) || 'Not saved anywhere (Drive is not connected).'}\n\n` +
        r.text.slice(0, MAX_RETURN_CHARS) +
        (cut ? '\n\n[…cut here; the full notes are in the saved Drive note.]' : ''),
      sources: [{ title: r.title, url: r.url }],
    };
  }

  if (name === 'summarize_document') {
    let file = args?.pick_new ? null : getPickedDoc();
    if (!file) file = await pickDocument();
    if (!file) return { content: 'No file was chosen, so nothing was started.' };
    const started = await startSummary(settings, { uri: file.uri, name: file.name, mime: file.mime }, {
      mode: args?.mode,
      detail: args?.detail,
      language: args?.language,
      focus: args?.focus,
    });
    clearPickedDoc();
    const timeText = started.etaSec < 90 ? `about ${Math.max(10, Math.round(started.etaSec / 10) * 10)} seconds` : `about ${started.etaMin} min`;
    const tierText = { fast: 'FAST (up to 100 pages)', medium: 'MEDIUM (101-500 pages)', deep: 'DEEP (over 500 pages)' }[started.tier];
    return {
      content:
        `Started job ${started.id} for “${started.name}” (${started.kind}, ${started.units} ${started.unit}s, ${started.parts} part${started.parts === 1 ? '' : 's'}, ${started.keys} API key${started.keys === 1 ? '' : 's'}). ` +
        `Speed tier: ${tierText}. Expected time: ${timeText}${started.keyLimited ? ' (more API keys in Settings would make it faster)' : ''}. The app has to stay open. ` +
        `Tell the user it has started and the expected time; progress is also shown in Settings › Document summary. Call document_summary_status to fetch the result.`,
    };
  }

  if (name === 'document_summary_status') {
    const id = String(args?.job_id ?? '').trim() || (await latestJobId());
    if (!id) return { content: 'There is no summary job yet.' };
    if (args?.resume) {
      const s = await resumeSummary(settings, id);
      return { content: `Continuing job ${id} for “${s.name}” (${s.parts} parts; finished parts are kept).` };
    }
    const meta = await loadJob(docStore, id);
    if (!meta) return { content: `No job with id ${id}.` };
    const live = activeJob(id)?.progress;
    if (meta.status === 'done') {
      const text = (await loadResult(docStore, id)) ?? '';
      const cut = text.length > MAX_RETURN_CHARS;
      return {
        content:
          `Summary of “${meta.name}” is finished (job ${id}).\n\n` +
          text.slice(0, MAX_RETURN_CHARS) +
          (cut ? '\n\n[…cut here; the full text is in Settings › Document summary. Ask for a page range to get detailed notes.]' : ''),
      };
    }
    if (meta.status === 'paused') {
      const until = meta.pausedUntil ? ` Try again after ${new Date(meta.pausedUntil).toLocaleTimeString()}.` : '';
      return { content: `Job ${id} is paused: ${meta.message}${until} Finished work is saved; call this tool with resume=true to continue.` };
    }
    if (meta.status === 'error') return { content: `Job ${id} failed: ${meta.error ?? meta.message}` };
    const p = live;
    return {
      content: p
        ? `Job ${id} is running: ${p.message} (${p.done}/${p.total}), ${p.keys.ready} of ${p.keys.total} keys ready${p.etaMs ? `, about ${Math.max(1, Math.round(p.etaMs / 60000))} min left for the notes stage` : ''}.`
        : `Job ${id} is running: ${meta.message}.`,
    };
  }

  if (name === 'document_notes') {
    const id = String(args?.job_id ?? '').trim() || (await latestJobId());
    if (!id) return { content: 'There is no summary job yet.' };
    const from = Math.max(1, Math.floor(Number(args?.from_page) || 1));
    const to = Math.max(from, Math.floor(Number(args?.to_page) || from));
    const notes = await notesForRange(docStore, id, from, Math.min(to, from + 120));
    if (!notes) return { content: `No notes cover pages ${from}-${to} yet.` };
    return { content: notes.slice(0, MAX_RETURN_CHARS) };
  }

  throw new Error(`unknown tool ${name}`);
}
