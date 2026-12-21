import { docsToPrompt } from '../lib/chatDocsCore';
import { withLanguageRule } from '../lib/languageRule';
import { Message, ChatFile } from '../types';
import { Source } from './tools';
import { recordSent, recordBlocked } from '../lib/quota';
import { approxTokens } from '../lib/measure';
import { isPuterEndpoint, puterChat, puterModels, PuterWireMsg } from './puter';
import { pickKey, markGood, markLimited, isRotatable, noteModelCall } from '../lib/keyPool';

export interface ChatRequest {
  baseUrl: string;
  apiKey: string;
  /** extra keys to rotate through when one hits its limit (apiKey is tried first) */
  apiKeys?: string[];
  model: string;
  messages: Message[];
  systemPrompt: string;
  temperature: number;
  maxTokens: number;
  stream: boolean;
  reasoningEffort?: 'off' | 'minimal' | 'low' | 'medium' | 'high';
  simulate429?: boolean;
}

export class ApiError extends Error {
  status: number;
  /** untouched provider message, used to read the retry delay for key rotation */
  raw: string;
  constructor(message: string, status = 0, raw = '') {
    super(message);
    this.status = status;
    this.raw = raw || message;
  }
}

/** ~4 chars per token is close enough for a live counter. */
export const estimateTokens = (text: string) => Math.ceil(text.length / 4);

const trimBase = (baseUrl: string) => baseUrl.replace(/\/+$/, '');

/** Turn a 429 into something actionable: which model, how many, how long. */
export function explain429(raw: string): string {
  const lim = raw.match(/limit: (\d+), model: ([\w.-]+)/i);
  const mins = (() => {
    const m = raw.match(/retry in (?:\d+h)?(?:\d+m)?([\d.]+)s/i) ?? raw.match(/retry in (\d+)m/i);
    if (!m) return null;
    const v = parseFloat(m[1]);
    return v > 60 ? `${Math.ceil(v / 60)} min` : `${Math.ceil(v)} s`;
  })();
  if (lim) {
    return (
      `Quota used up: ${lim[1]} requests/day on ${lim[2]}. ` +
      (mins ? `Resets in ~${mins}. ` : '') +
      'Switch to gemini-2.5-flash-lite (separate quota) in the model picker.'
    );
  }
  return raw.slice(0, 200) || 'Rate limited — try again shortly.';
}


/* ------------------------------ wire format ------------------------------ */

type WireMsg =
  | { role: 'system' | 'user'; content: any }
  | { role: 'assistant'; content: any; tool_calls?: ToolCall[] }
  | { role: 'tool'; content: string; tool_call_id: string };

export interface ToolDef {
  type: 'function';
  function: { name: string; description: string; parameters: any };
}

export interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
  /** Gemini 3 puts its thought_signature here; it must be echoed back verbatim. */
  extra_content?: any;
}

export interface ExecuteResult {
  content: string;
  sources?: Source[];
  /** files the tool created; they are attached under the final answer */
  files?: ChatFile[];
}

/**
 * Message → wire format. Exported for the multi-image test: the attachment
 * shape (text part + N image parts) is the whole contract with vision models.
 */
export function toWire(messages: Message[], systemPrompt: string): WireMsg[] {
  const out: WireMsg[] = [];
  if (systemPrompt.trim()) out.push({ role: 'system', content: systemPrompt.trim() });
  for (const m of messages) {
    if (m.role === 'system') continue;
    // 1-8 images since 3.7; the single-image fields are kept so old stored
    // conversations still render and still send.
    const images = m.imageDatas?.length ? m.imageDatas : m.imageData ? [m.imageData] : [];
    // PDFs travel as their extracted text (v106), after what the user typed.
    const docText = m.role === 'user' ? docsToPrompt(m.docs) : '';
    if (images.length) {
      out.push({
        role: m.role as 'user',
        content: [
          { type: 'text', text: (m.content || 'Describe these images.') + docText },
          ...images.slice(0, 8).map(url => ({ type: 'image_url', image_url: { url } })),
        ],
      });
      continue;
    }
    if (!m.content.trim() && !docText) continue;
    out.push({
      role: m.role as 'user' | 'assistant',
      content: docText ? (m.content.trim() || 'इस PDF के बारे में बताओ।') + docText : m.content,
    });
  }
  return out;
}

/* ---------------------------- reasoning effort --------------------------- */

const isGeminiEndpoint = (baseUrl: string, model: string) =>
  /generativelanguage\.googleapis\.com/i.test(baseUrl) || /^(models\/)?gemini/i.test(model);

/**
 * Settings value → what actually goes on the wire.
 *
 * Omitting `reasoning_effort` does NOT mean "no thinking": Gemini then uses the
 * model's own default level, which on 3.x is far deeper than a phone-control
 * loop needs and adds seconds to EVERY round. So "off" is sent explicitly:
 *   Gemini 2.5  → "none"     (thinking can really be disabled)
 *   Gemini 3.x  → "minimal"  (the lowest level; thinking cannot be fully off)
 * Other providers keep the old behaviour (off = omit; minimal = low).
 */
export function wireEffort(
  baseUrl: string,
  model: string,
  effort?: 'off' | 'minimal' | 'low' | 'medium' | 'high',
): string | undefined {
  if (!effort) return undefined;
  if (isGeminiEndpoint(baseUrl, model)) {
    const is25 = /gemini-2\.5/i.test(model);
    if (effort === 'off') return is25 ? 'none' : 'minimal';
    if (effort === 'minimal') return is25 ? 'low' : 'minimal';
    return effort;
  }
  if (effort === 'off') return undefined;
  if (effort === 'minimal') return 'low';
  return effort;
}

/* -------------------------------- one call ------------------------------- */

interface StreamResult {
  text: string;
  toolCalls: ToolCall[];
  timings: StreamTimings;
}

/** What one HTTP call cost, in wall-clock ms and output tokens. */
export interface StreamTimings {
  /** time until the first visible character of the answer, 0 if none came */
  ttftMs: number;
  totalMs: number;
  /** output tokens from the provider's usage report, 0 when it sent none */
  tokensOut: number;
  exact: boolean;
}

/** Aggregate for the whole agent loop (every tool round included). */
export interface RunStats {
  /** when the first character appeared, measured from the send */
  ttftMs: number;
  /** the whole exchange, tools included */
  totalMs: number;
  tokensOut: number;
  /** true when `tokensOut` is the provider's number, not chars/4 */
  exact: boolean;
  /** output tokens per second, over generation time only */
  tps: number;
}

/**
 * Single request, streamed over XHR+SSE.
 *
 * React Native's fetch cannot expose a response body stream, so we read
 * `xhr.responseText` growth through onprogress. Tool calls arrive as fragments
 * keyed by `index` and have to be reassembled across chunks.
 */
function streamOnce(
  opts: {
    baseUrl: string;
    apiKey: string;
    model: string;
    wire: WireMsg[];
    temperature: number;
    maxTokens: number;
    stream: boolean;
    reasoningEffort?: string;
    tools?: ToolDef[];
    simulate429?: boolean;
  },
  onDelta: (t: string) => void,
  registerAbort: (fn: () => void) => void,
): Promise<StreamResult> {
  const startedAt = Date.now();
  let firstTokenAt = 0;
  let usageTokens = 0;

  /** Every visible character passes through here, so the first one is timed. */
  const emit = (t: string) => {
    if (!t) return;
    if (!firstTokenAt) firstTokenAt = Date.now();
    onDelta(t);
  };

  /** Attach the measured numbers to whatever the call produced. */
  const measured = (r: {
    text: string;
    toolCalls: ToolCall[];
    tokensOut?: number;
    exact?: boolean;
  }): StreamResult => ({
    text: r.text,
    toolCalls: r.toolCalls,
    timings: {
      ttftMs: firstTokenAt ? firstTokenAt - startedAt : 0,
      totalMs: Date.now() - startedAt,
      tokensOut: r.tokensOut ?? usageTokens,
      exact: r.exact ?? usageTokens > 0,
    },
  });

  // Puter speaks its own driver API; everything else speaks the OpenAI wire.
  if (isPuterEndpoint(opts.baseUrl)) {
    return puterChat(
      {
        token: opts.apiKey,
        model: opts.model,
        wire: opts.wire as PuterWireMsg[],
        temperature: opts.temperature,
        maxTokens: opts.maxTokens,
        stream: opts.stream,
        reasoningEffort: opts.reasoningEffort as any,
        tools: opts.tools as any,
        simulate429: opts.simulate429,
        vision: opts.wire.some(m => Array.isArray(m.content)),
      },
      emit,
      registerAbort,
    ).then(measured);
  }

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    let seen = 0;
    let carry = '';
    let text = '';
    const calls: ToolCall[] = [];
    let settled = false;

    const done = (r: StreamResult) => {
      if (settled) return;
      settled = true;
      resolve(r);
    };
    const fail = (e: Error) => {
      if (settled) return;
      settled = true;
      reject(e);
    };

    const body: any = {
      model: opts.model,
      messages: opts.wire,
      temperature: opts.temperature,
      max_tokens: opts.maxTokens,
      stream: opts.stream,
    };
    const effort = wireEffort(opts.baseUrl, opts.model, opts.reasoningEffort);
    if (effort) body.reasoning_effort = effort;
    if (opts.tools?.length) {
      body.tools = opts.tools;
      body.tool_choice = 'auto';
    }

    if (opts.simulate429) {
      const raw =
        'You exceeded your current quota, please check your plan and billing details. ' +
        '* Quota exceeded for metric: generativelanguage.googleapis.com/' +
        'generate_content_free_tier_requests, limit: 20, model: ' +
        opts.model +
        '. Please retry in 30m48.812s.';
      recordSent(opts.model).catch(() => {});
      recordBlocked(opts.model, raw)
        .catch(() => {})
        .finally(() => fail(new ApiError(explain429(raw), 429, raw)));
      return;
    }

    xhr.open('POST', `${trimBase(opts.baseUrl)}/chat/completions`, true);
    xhr.setRequestHeader('Content-Type', 'application/json');
    if (opts.apiKey) xhr.setRequestHeader('Authorization', `Bearer ${opts.apiKey}`);
    xhr.setRequestHeader('Accept', opts.stream ? 'text/event-stream' : 'application/json');
    xhr.timeout = isLocalEndpoint(opts.baseUrl) ? LOCAL_MS : FIRST_TOKEN_MS;
    registerAbort(() => xhr.abort());

    const mergeToolDelta = (tc: any) => {
      const idx = typeof tc.index === 'number' ? tc.index : calls.length;
      if (!calls[idx]) {
        calls[idx] = {
          id: tc.id ?? `call_${idx}`,
          type: 'function',
          function: { name: '', arguments: '' },
        };
      }
      if (tc.id) calls[idx].id = tc.id;
      if (tc.extra_content) {
        calls[idx].extra_content = { ...(calls[idx].extra_content ?? {}), ...tc.extra_content };
      }
      if (tc.function?.name) calls[idx].function.name += tc.function.name;
      if (tc.function?.arguments) calls[idx].function.arguments += tc.function.arguments;
    };

    const parseEvent = (payload: string) => {
      if (payload === '[DONE]') return done(measured({ text, toolCalls: calls.filter(Boolean) }));
      let json: any;
      try {
        json = JSON.parse(payload);
      } catch {
        return;
      }
      if (json.error) return fail(new ApiError(json.error.message || 'API error'));

      // Some gateways report exact usage on the final chunk.
      const u = json.usage;
      if (u) {
        const n = u.completion_tokens ?? u.output_tokens ?? 0;
        if (typeof n === 'number' && n > 0) usageTokens = Math.round(n);
      }

      const choice = json.choices?.[0];
      if (!choice) return;

      const delta = choice.delta ?? choice.message ?? {};
      if (typeof delta.content === 'string' && delta.content) {
        text += delta.content;
        emit(delta.content);
      }
      if (Array.isArray(delta.tool_calls)) delta.tool_calls.forEach(mergeToolDelta);

      if (choice.finish_reason) {
        done(measured({ text, toolCalls: calls.filter(c => c && c.function.name) }));
      }
    };

    const drain = () => {
      const full: string = xhr.responseText || '';
      if (full.length <= seen) return;
      const slice = full.slice(seen);
      seen = full.length;
      if (!opts.stream) return;

      const parts = (carry + slice).split(/\r?\n/);
      carry = parts.pop() ?? '';
      for (const line of parts) {
        const t = line.trim();
        if (!t || t.startsWith(':')) continue;
        if (t.startsWith('data:')) parseEvent(t.slice(5).trim());
      }
    };

    xhr.onprogress = drain;

    xhr.onload = () => {
      if (xhr.status < 200 || xhr.status >= 300) {
        let msg = `HTTP ${xhr.status}`;
        try {
          const parsed = JSON.parse(xhr.responseText);
          const first = Array.isArray(parsed) ? parsed[0] : parsed;
          msg = first?.error?.message || msg;
        } catch {
          msg = `${msg}: ${(xhr.responseText || '').slice(0, 180)}`;
        }
        const rawMsg = msg;
        if (xhr.status === 429) msg = explain429(msg);
        return fail(new ApiError(msg, xhr.status, rawMsg));
      }

      if (opts.stream) {
        drain();
        if (carry.trim().startsWith('data:')) parseEvent(carry.trim().slice(5).trim());
        return done(measured({ text, toolCalls: calls.filter(c => c && c.function.name) }));
      }

      try {
        const j = JSON.parse(xhr.responseText);
        const msg = j.choices?.[0]?.message ?? {};
        if (typeof msg.content === 'string' && msg.content) {
          text = msg.content;
          emit(text);
        }
        (msg.tool_calls ?? []).forEach(mergeToolDelta);
        const n = j.usage?.completion_tokens ?? j.usage?.output_tokens ?? 0;
        if (typeof n === 'number' && n > 0) usageTokens = Math.round(n);
        done(measured({ text, toolCalls: calls.filter(c => c && c.function.name) }));
      } catch (e: any) {
        fail(new ApiError('Could not parse response: ' + e.message));
      }
    };

    xhr.onerror = () => fail(new ApiError('Network error — check the base URL and connection.'));
    xhr.ontimeout = () =>
      fail(
        new ApiError(
          isLocalEndpoint(opts.baseUrl)
            ? 'Local model timed out — it is probably swapping. Close other apps and retry.'
            : 'Request timed out after 3 minutes.',
        ),
      );
    xhr.onabort = () => fail(new ApiError('Stopped', -1));

    xhr.send(JSON.stringify(body));
  });
}

/* ----------------------------- key rotation ------------------------------ */

type StreamOpts = Parameters<typeof streamOnce>[0];

/**
 * streamOnce with key rotation. If a key is rate-limited or rejected BEFORE any
 * answer text has reached the screen, the same request is replayed at once with
 * the next key. Nothing but the Authorization header differs between attempts,
 * so the conversation, memory and tools are untouched.
 */
async function streamRotating(
  keys: string[],
  opts: StreamOpts,
  onDelta: (t: string) => void,
  registerAbort: (fn: () => void) => void,
): Promise<StreamResult> {
  const pool = keys.length ? keys : [opts.apiKey];
  const tried = new Set<string>();
  let emitted = false;
  let lastErr: any = null;

  while (tried.size < pool.length) {
    const key = await pickKey(pool, opts.model, tried);
    if (!key) break; // every remaining key is cooling down
    tried.add(key);
    const startedAt = Date.now();
    try {
      const r = await streamOnce(
        { ...opts, apiKey: key },
        t => {
          emitted = true;
          onDelta(t);
        },
        registerAbort,
      );
      markGood(opts.model, key);
      noteModelCall(opts.model, 'chat', true, Date.now() - startedAt);
      return r;
    } catch (e: any) {
      lastErr = e;
      const status = typeof e?.status === 'number' ? e.status : 0;
      const raw: string = e?.raw ?? e?.message ?? '';
      // A model that does not know the effort level answers 400 — drop the
      // parameter and replay once instead of failing the whole turn.
      if (!emitted && status === 400 && opts.reasoningEffort && /reasoning|thinking/i.test(raw)) {
        tried.delete(key);
        opts = { ...opts, reasoningEffort: undefined };
        continue;
      }
      if (status !== -1 && isRotatable(status, raw)) noteModelCall(opts.model, 'chat', false, 0);   // only limits / busy / bad key count against the model
      if (emitted || pool.length < 2 || !isRotatable(status, raw)) throw e;
      await markLimited(opts.model, key, status, raw);
      // loop → next key
    }
  }
  // all keys exhausted: surface the last real error (Google's own 429 text)
  if (lastErr) throw lastErr;
  // every key was already benched from earlier calls: try the first once anyway
  return streamOnce({ ...opts, apiKey: pool[0] }, onDelta, registerAbort);
}

/**
 * Action Mode piles up one screen dump per step, and every round re-sends all
 * of them. Only the newest results matter to the next decision, so older tool
 * outputs are cut to a short head. Pairing with tool_call_id is untouched.
 */
const KEEP_FULL_TOOL_RESULTS = 2;
const OLD_TOOL_RESULT_CHARS = 500;
function shrinkOldToolResults(wire: WireMsg[]) {
  let seen = 0;
  for (let i = wire.length - 1; i >= 0; i--) {
    const m = wire[i];
    if (m.role !== 'tool') continue;
    seen++;
    if (seen <= KEEP_FULL_TOOL_RESULTS) continue;
    if (m.content.length > OLD_TOOL_RESULT_CHARS) {
      m.content = m.content.slice(0, OLD_TOOL_RESULT_CHARS) + ' …[older result trimmed]';
    }
  }
}

/* ------------------------------- agent loop ------------------------------ */

export interface AgentOptions extends ChatRequest {
  tools?: ToolDef[];
  maxRounds?: number;
  execute?: (name: string, args: any) => Promise<ExecuteResult>;
}

export interface AgentHandlers {
  onDelta: (t: string) => void;
  onToolStart?: (name: string, args: any) => void;
  onToolDone?: (name: string, ok: boolean, summary: string) => void;
  onSources?: (sources: Source[]) => void;
  onFiles?: (files: ChatFile[]) => void;
  /** how long the answer took and how fast it came; fires just before onDone */
  onStats?: (stats: RunStats) => void;
  /** fires once with the final answer text */
  onDone?: (text: string) => void;
  onError?: (err: Error) => void;
}

export interface RunHandle {
  stop: () => void;
}

/**
 * Runs the model, executing any tools it asks for, up to `maxRounds`.
 *
 * Round 1: model sees the question and the tool list. If it answers directly
 * we are done. If it returns tool_calls, we run them locally, append the
 * results as `role:"tool"` messages and ask again — the model then answers
 * with the real data in context.
 */
export function runAgent(opts: AgentOptions, handlers: AgentHandlers): RunHandle {
  let aborted = false;
  let abortCurrent: (() => void) | null = null;

  const stop = () => {
    aborted = true;
    abortCurrent?.();
  };

  (async () => {
    // The Devanagari-only rule rides on every request, whatever the Settings prompt says.
    const wire = toWire(opts.messages, withLanguageRule(opts.systemPrompt));
    const sources: Source[] = [];
    const files: ChatFile[] = [];
    const maxRounds = opts.maxRounds ?? 3;

    // Timing is measured for the whole exchange, so a model that spends 20 s in
    // three tool rounds shows 20 s — that is the wait the user actually feels.
    const runStartedAt = Date.now();
    let firstTokenAt = 0;
    let tokensOut = 0;
    let exact = false;

    const statsFor = (text: string): RunStats => {
      const totalMs = Date.now() - runStartedAt;
      const ttftMs = firstTokenAt ? firstTokenAt - runStartedAt : 0;
      const tokens = exact && tokensOut ? tokensOut : approxTokens(text);
      // Generation time is the honest denominator — but only when there was a
      // generation window at all. A provider that buffers and delivers the
      // whole answer in one burst at the end (Puter does this on some upstreams)
      // leaves ~1 ms between first and last token, and dividing by it printed
      // "450000 tok/s". Below a quarter second there is no measurable window,
      // so no speed is claimed.
      const generationMs = totalMs - ttftMs;
      const measurable = generationMs >= 250;
      return {
        ttftMs,
        totalMs,
        tokensOut: tokens,
        exact: exact && !!tokensOut,
        tps: measurable && tokens > 0 ? tokens / (generationMs / 1000) : 0,
      };
    };

    for (let round = 0; round < maxRounds; round++) {
      shrinkOldToolResults(wire);
      const result = await streamRotating(
        opts.apiKeys ?? [opts.apiKey],
        {
          baseUrl: opts.baseUrl,
          apiKey: opts.apiKey,
          model: opts.model,
          wire,
          temperature: opts.temperature,
          maxTokens: opts.maxTokens,
          stream: opts.stream,
          reasoningEffort: opts.reasoningEffort,
          simulate429: opts.simulate429,
          tools: opts.tools,
        },
        t => {
          if (!firstTokenAt) firstTokenAt = Date.now();
          handlers.onDelta(t);
        },
        fn => {
          abortCurrent = fn;
        },
      );

      if (result.timings.tokensOut > 0) {
        tokensOut = result.timings.tokensOut;
        exact = result.timings.exact;
      }

      if (aborted) return;

      if (!result.toolCalls.length || !opts.execute) {
        if (files.length) handlers.onFiles?.(files);
        handlers.onSources?.(sources);
        handlers.onStats?.(statsFor(result.text));
        handlers.onDone?.(result.text);
        return; // final answer
      }

      // model wants tools: record the call, run each, feed results back
      wire.push({
        role: 'assistant',
        content: result.text || null,
        tool_calls: result.toolCalls,
      });

      for (const call of result.toolCalls) {
        let args: any = {};
        try {
          args = call.function.arguments ? JSON.parse(call.function.arguments) : {};
        } catch {
          args = {};
        }

        handlers.onToolStart?.(call.function.name, args);

        let content: string;
        try {
          const out = await opts.execute(call.function.name, args);
          content = out.content;
          if (out.files?.length) files.push(...out.files);
          if (out.sources?.length) {
            for (const s of out.sources) {
              if (!sources.some(x => x.url === s.url)) sources.push(s);
            }
          }
          handlers.onToolDone?.(call.function.name, true, content.slice(0, 90));
        } catch (e: any) {
          content = `Tool failed: ${e?.message ?? 'unknown error'}`;
          handlers.onToolDone?.(call.function.name, false, content);
        }
        if (aborted) return;

        wire.push({ role: 'tool', tool_call_id: call.id, content });
      }
    }

    // ran out of rounds without a plain answer: return what we have
    if (files.length) handlers.onFiles?.(files);
    handlers.onSources?.(sources);
    handlers.onStats?.(statsFor(''));
    handlers.onDone?.('');
  })().catch(err => {
    if (aborted || err?.status === -1) return;
    handlers.onError?.(err);
  });

  return { stop };
}

/* -------------------------------- extras -------------------------------- */

/** One entry of an endpoint's `/models` list, with whatever metadata it offers. */
export interface RemoteModel {
  id: string;
  name?: string;
  description?: string;
}

/** Cheap connectivity + auth check for the settings screen. */
export async function ping(baseUrl: string, apiKey: string): Promise<RemoteModel[]> {
  // Puter publishes its catalogue unauthenticated, so this works before the
  // token is pasted — which is exactly when you want to know the URL is right.
  if (isPuterEndpoint(baseUrl)) return (await puterModels()).map(id => ({ id }));

  const res = await fetch(`${trimBase(baseUrl)}/models`, {
    headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : undefined,
  });
  if (!res.ok) throw new ApiError(`HTTP ${res.status} ${res.statusText}`, res.status);
  const j = await res.json();
  const list: RemoteModel[] = (j.data || []).map((m: any) => ({
    id: String(m.id).replace(/^models\//, ''),
    // Bridges and a few vendors publish a friendlier name next to the id.
    name: typeof m.name === 'string' && m.name ? m.name : undefined,
    description: typeof m.description === 'string' && m.description ? m.description : undefined,
  }));
  return list.sort((a, b) => a.id.localeCompare(b.id));
}

/** Read a local file:// uri into a data: URL so vision models can see it. */
export function fileToDataUrl(uri: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('GET', uri, true);
    xhr.responseType = 'blob';
    xhr.onload = () => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error('Could not read image'));
      reader.readAsDataURL(xhr.response);
    };
    xhr.onerror = () => reject(new Error('Could not open image'));
    xhr.send();
  });
}

// Real OpenAI reasoning models delay the first token (chain-of-thought); without a timeout the UI spins.
const FIRST_TOKEN_MS = 240_000;

/**
 * A GGUF on loopback cannot do OpenAI-style `tool_calls`: a 1–2B model writes the
 * call as plain text (`{"name":"get_time","arguments":{}}`), which the client then
 * shows as the answer. For those endpoints we send no tools at all.
 */
export const isLocalEndpoint = (baseUrl: string) =>
  /(^|\/\/)(127\.0\.0\.1|localhost|\[::1\]):8080(\/|$)/.test(baseUrl);

/** On-device generation runs at ~4-7 tok/s, so a 2048-token answer needs minutes. */
const LOCAL_MS = 900_000;
