import type { ExecuteResult, ToolDef } from '../api/openai';
import { createPdfFromText, createUpscNotesPdf, hasPdfMaker } from './pdfMake';
import { UPSC_NOTES_JSON_SCHEMA } from './upscPdfTemplate';
import { writeLongPdf } from './longPdf';
import { clampWords } from './longPdfCore';
import type { Settings } from '../types';

export const PDF_TOOL_DEFS: ToolDef[] = [
  {
    type: 'function',
    function: {
      name: 'create_pdf',
      description:
        'Create a PDF file on the phone and attach it to this chat, where the user can open or share it. ' +
        'Call it whenever the user asks to make, save, export or convert something into a PDF/document ' +
        '(notes, summary, answer, letter, report, quiz, timetable…). Put the COMPLETE final text in `content` ' +
        '(markdown allowed: # headings, - bullets, 1. lists, **bold**, | tables |, ``` code ```), in the language the user wants. ' +
        'Use this tool only for SHORT documents (under about 800 words). For anything longer use write_pdf_report. ' +
        'For UPSC study notes use create_upsc_notes_pdf instead (designed layout). ' +
        'After the tool succeeds, reply with one short line; do not paste the whole text again.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Document title, printed at the top.' },
          content: { type: 'string', description: 'The full text of the PDF.' },
          file_name: { type: 'string', description: 'Optional file name without path, e.g. "Polity notes".' },
        },
        required: ['title', 'content'],
      },
    },
  } as ToolDef,
  {
    type: 'function',
    function: {
      name: 'write_pdf_report',
      description:
        'Write a LONG document (about 800–8000 words) on a topic and attach it as a PDF. The app itself plans the sections, ' +
        'writes each one separately across all API keys, and builds the PDF, so you must NOT write the text yourself: ' +
        'just pass the topic. Use it for requests like "3000 words ki PDF banao", essays, detailed notes, full reports, ' +
        'chapter notes. It takes a minute or two. Afterwards reply with one short line.',
      parameters: {
        type: 'object',
        properties: {
          topic: { type: 'string', description: 'What the document is about, with every detail the user gave.' },
          words: { type: 'integer', description: 'Target length in words. Default 3000.' },
          language: { type: 'string', description: 'e.g. "Hindi", "English", "Hinglish". Omit to follow the user.' },
          title: { type: 'string', description: 'Optional document title.' },
          instructions: { type: 'string', description: 'Optional style/level/format wishes (exam notes, simple words, tables…).' },
          file_name: { type: 'string', description: 'Optional file name without path.' },
        },
        required: ['topic'],
      },
    },
  } as ToolDef,
  {
    type: 'function',
    function: {
      name: 'create_upsc_notes_pdf',
      description:
        'Make a publication-grade UPSC study-notes PDF (A4, running header, Page X of Y, amber Prelims boxes, slate Mains boxes, ' +
        'tables, flowcharts, practice questions, margin for handwritten notes) and attach it to this chat. ' +
        'Use it when the user wants UPSC / IAS / civil-services notes as a PDF (\"Vision/Drishti jaise notes\", \"GS ke notes PDF\"). ' +
        'FIRST research the topic with web_search / open_page, THEN call this once with the finished content as structured fields. ' +
        'Write in the language the user wants (Hindi Devanagari for Hindi medium). Use only facts from the sources; never invent dates, ' +
        'numbers, article numbers or names. Keep sentences short; put **bold** on key terms. flowchartSvg is optional: a small inline <svg> ' +
        'with a viewBox, no scripts, no images. After success, reply with one short line; do not paste the notes again.',
      parameters: {
        ...UPSC_NOTES_JSON_SCHEMA,
        properties: {
          ...UPSC_NOTES_JSON_SCHEMA.properties,
          file_name: { type: 'string', description: 'Optional file name without path.' },
        },
      },
    },
  } as unknown as ToolDef,
];

export const PDF_TOOL_NAMES = new Set(['create_pdf', 'write_pdf_report', 'create_upsc_notes_pdf']);
export const pdfToolsEnabled = () => hasPdfMaker;

export async function executePdfTool(args: any, settings?: Settings, name = 'create_pdf'): Promise<ExecuteResult> {
  if (name === 'write_pdf_report') {
    const topic = String(args?.topic ?? '').trim();
    if (!topic) throw new Error('topic is empty — say what the document is about.');
    if (!settings) throw new Error('settings missing');
    const fileName = String(args?.file_name ?? '').trim();
    const r = await writeLongPdf(settings, {
      topic,
      words: clampWords(args?.words),
      language: String(args?.language ?? '').trim() || undefined,
      title: String(args?.title ?? '').trim() || undefined,
      instructions: String(args?.instructions ?? '').trim() || undefined,
      fileName: fileName ? fileName.replace(/\.pdf$/i, '') + '.pdf' : undefined,
    });
    return {
      content:
        `PDF created: "${r.file.name}" — ${r.words} words, ${r.sections} sections, ${r.file.pages ?? '?'} page(s), ` +
        `written across ${r.keysUsed} API key(s). It is attached to the chat; the user can open or share it.`,
      files: [r.file],
    };
  }
  if (name === 'create_upsc_notes_pdf') {
    const { file_name, ...rest } = args ?? {};
    // some models wrap everything in { notes: {...} } or send the JSON as a string
    const notes = rest.notes && typeof rest.notes !== 'undefined' && !rest.title ? rest.notes : rest;
    const fn = String(file_name ?? '').trim();
    const { file, designed } = await createUpscNotesPdf(notes, {
      fileName: fn ? fn.replace(/\.pdf$/i, '') + '.pdf' : undefined,
    });
    return {
      content:
        `UPSC notes PDF created: "${file.name}"${file.pages ? `, ${file.pages} page(s)` : ''}` +
        `${designed ? '' : ' (plain layout: the designed renderer was not available on this phone)'}. ` +
        'It is attached to the chat; the user can open or share it.',
      files: [file],
    };
  }
  const content = String(args?.content ?? '').trim();
  if (!content) throw new Error('content is empty — send the full text of the PDF.');
  const title = String(args?.title ?? '').trim() || undefined;
  const fileName = String(args?.file_name ?? '').trim();
  const file = await createPdfFromText(content, {
    title,
    fileName: fileName ? fileName.replace(/\.pdf$/i, '') + '.pdf' : undefined,
  });
  return {
    content: `PDF created: "${file.name}"${file.pages ? `, ${file.pages} page(s)` : ''}. It is attached to the chat; the user can open or share it from there.`,
    files: [file],
  };
}
