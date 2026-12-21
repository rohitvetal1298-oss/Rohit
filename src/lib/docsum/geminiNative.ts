/**
 * Minimal client for Gemini's native generateContent endpoint.
 *
 * The app's chat uses the OpenAI-compatible endpoint, which cannot take a PDF.
 * The native endpoint reads PDF pages directly (text, tables, scans, charts),
 * which is what gives the summary its quality. Plain TypeScript, `fetch`
 * injected, so it is testable without a phone.
 */

export type Part =
  | { text: string }
  | { inline_data: { mime_type: string; data: string } }
  /** a public YouTube link, which Gemini watches itself (audio and picture) */
  | { file_data: { file_uri: string; mime_type?: string } };

export class GeminiError extends Error {
  status: number;
  raw: string;
  constructor(message: string, status = 0, raw = '') {
    super(message);
    Object.setPrototypeOf(this, GeminiError.prototype);
    this.name = 'GeminiError';
    this.status = status;
    this.raw = raw || message;
  }
}

export interface GenInput {
  key: string;
  model: string;
  system?: string;
  parts: Part[];
  maxOutputTokens: number;
  temperature?: number;
  /** 'low' uses about a third of the tokens per second of video; enough for lectures */
  mediaResolution?: 'low' | 'medium' | 'high';
  /** native base, e.g. https://generativelanguage.googleapis.com */
  baseUrl?: string;
  signal?: { aborted: boolean };
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface GenOutput {
  text: string;
  promptTokens: number;
  outTokens: number;
  finishReason: string;
  /** set when the model refused or the content was blocked */
  blocked?: string;
}

export const GEMINI_HOST = 'https://generativelanguage.googleapis.com';

/** The app stores the OpenAI-compatible URL; the native API lives one level up. */
export function nativeBaseFrom(openaiBase?: string): string {
  if (!openaiBase) return GEMINI_HOST;
  const b = openaiBase.replace(/\/+$/, '').replace(/\/v1beta\/openai$/i, '').replace(/\/v1beta$/i, '');
  return b || GEMINI_HOST;
}

export async function generate(i: GenInput): Promise<GenOutput> {
  const f = i.fetchImpl ?? fetch;
  const base = (i.baseUrl ?? GEMINI_HOST).replace(/\/+$/, '');
  const url = `${base}/v1beta/models/${encodeURIComponent(i.model.replace(/^models\//, ''))}:generateContent`;

  const body: any = {
    contents: [{ role: 'user', parts: i.parts }],
    generationConfig: {
      temperature: i.temperature ?? 0.2,
      maxOutputTokens: i.maxOutputTokens,
    },
  };
  if (i.mediaResolution) body.generationConfig.mediaResolution = `MEDIA_RESOLUTION_${i.mediaResolution.toUpperCase()}`;
  if (i.system) body.systemInstruction = { parts: [{ text: i.system }] };

  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), i.timeoutMs ?? 240_000);
  const stopper = setInterval(() => {
    if (i.signal?.aborted) ctl.abort();
  }, 400);

  try {
    let res: Response;
    try {
      res = await f(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': i.key },
        body: JSON.stringify(body),
        signal: ctl.signal,
      });
    } catch (e: any) {
      if (i.signal?.aborted) throw new GeminiError('Stopped', -1);
      // network drop or our own timeout: status 0 = "retry with backoff"
      throw new GeminiError(
        ctl.signal.aborted ? 'Request timed out' : `Network error: ${e?.message ?? e}`,
        0,
      );
    }

    const text = await res.text();
    if (!res.ok) {
      let msg = `HTTP ${res.status}`;
      try {
        msg = JSON.parse(text)?.error?.message ?? msg;
      } catch {}
      throw new GeminiError(msg, res.status, text || msg);
    }

    let j: any;
    try {
      j = JSON.parse(text);
    } catch {
      throw new GeminiError('Unreadable reply from Gemini', 502, text.slice(0, 300));
    }

    const cand = j?.candidates?.[0];
    const out = (cand?.content?.parts ?? [])
      .filter((p: any) => typeof p?.text === 'string' && !p?.thought)
      .map((p: any) => p.text)
      .join('');
    const usage = j?.usageMetadata ?? {};
    const blockReason = j?.promptFeedback?.blockReason;
    const finish: string = cand?.finishReason ?? (blockReason ? 'BLOCKED' : 'UNKNOWN');
    return {
      text: out,
      promptTokens: Number(usage.promptTokenCount) || 0,
      outTokens: (Number(usage.candidatesTokenCount) || 0) + (Number(usage.thoughtsTokenCount) || 0),
      finishReason: finish,
      blocked: blockReason || (/SAFETY|PROHIBITED|BLOCKLIST|SPII|RECITATION/i.test(finish) ? finish : undefined),
    };
  } finally {
    clearTimeout(timer);
    clearInterval(stopper);
  }
}
