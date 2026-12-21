/** Glue for the long-document writer: real model calls + the PDF maker. */
import type { Settings } from '../types';
import { keysFor, keyStates, laneAdmitter, markLimited } from './keyPool';
import { KeyScheduler, type Health } from './docsum/keyScheduler';
import { generate, nativeBaseFrom, GeminiError } from './docsum/geminiNative';
import { writeReport, type Complete, type ReportArgs, type ReportResult } from './longPdfCore';
import { createPdfFromText } from './pdfMake';
import type { ChatFile } from './pdfCore';
import { isGeminiChat } from './chatDocs';

const trim = (u: string) => u.replace(/\/+$/, '');

/** One non-streaming request to any OpenAI-compatible endpoint. */
async function compatComplete(settings: Settings, key: string, system: string, prompt: string, maxOut: number) {
  const res = await fetch(`${trim(settings.baseUrl)}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model: settings.model,
      temperature: 0.5,
      max_tokens: maxOut,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: prompt },
      ],
    }),
  });
  const raw = await res.text();
  if (!res.ok) throw new GeminiError(`HTTP ${res.status}`, res.status, raw);
  let j: any;
  try {
    j = JSON.parse(raw);
  } catch {
    throw new GeminiError('Unreadable reply', 502, raw.slice(0, 300));
  }
  return {
    text: String(j?.choices?.[0]?.message?.content ?? ''),
    tokens: Number(j?.usage?.total_tokens) || 0,
  };
}

export function makeComplete(settings: Settings): Complete {
  if (isGeminiChat(settings)) {
    return async (key, req) => {
      const out = await generate({
        key,
        model: settings.model.replace(/^models\//, ''),
        system: req.system,
        parts: [{ text: req.prompt }],
        maxOutputTokens: Math.max(req.maxOut, 8192),
        temperature: req.json ? 0.3 : 0.6,
        baseUrl: nativeBaseFrom(settings.baseUrl),
        timeoutMs: 240_000,
      });
      if (out.blocked) throw new GeminiError(`blocked by the model (${out.blocked})`, 400, out.blocked);
      return { text: out.text, tokens: out.promptTokens + out.outTokens };
    };
  }
  return (key, req) => compatComplete(settings, key, req.system, req.prompt, req.maxOut);
}

const healthFor = (model: string): Health => ({
  coolingMs: async key => (await keyStates([key], model))[0]?.coolingMs ?? 0,
  limited: (key, status, raw) => markLimited(model, key, status, raw),
});

export interface LongPdfResult extends ReportResult {
  file: ChatFile;
}

/** Write the document across all keys, then turn it into a PDF. */
export async function writeLongPdf(
  settings: Settings,
  args: ReportArgs & { fileName?: string },
  onProgress?: (done: number, total: number) => void,
): Promise<LongPdfResult> {
  const keys = keysFor(settings);
  if (!keys.length) throw new Error('पहले API key जोड़िए।');
  const sched = new KeyScheduler(keys, { perKey: 1, health: healthFor(settings.model), admit: laneAdmitter(settings.model), maxWaitMs: 90_000 });
  const rep = await writeReport(args, sched, makeComplete(settings), { onProgress });
  const file = await createPdfFromText(`# ${rep.title}\n\n${rep.markdown}`, {
    title: rep.title,
    fileName: args.fileName,
  });
  return { ...rep, file };
}
