import { Settings } from '../types';
import { ExecuteResult, ToolDef } from '../api/openai';
import * as A from './automation';
import { Env, markPrompt, parseMarkReply, runPlaybook, DriftInfo, TAG } from './playbookCore';

/**
 * Zero-AI playbook tools (Module 4). Native does the work (AutomationManager); this file only
 * wires the single-step vision repair to the key pool and exposes three tools to the agent.
 */

export const PLAYBOOK_TOOL_DEFS: ToolDef[] = [
  {
    type: 'function',
    function: {
      name: 'playbook_record',
      description:
        'Record a repeated phone flow so it can be replayed later with NO model calls. start=true, then do the flow with get_screen_marks + tap_index ' +
        '(each safe tap is remembered; passwords and send/pay/delete style buttons are never stored), then call again with start=false to save it under flow.',
      parameters: {
        type: 'object',
        properties: { flow: { type: 'string', description: 'Short name, e.g. "exam_form_download".' }, start: { type: 'boolean' } },
        required: ['flow', 'start'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'playbook_replay',
      description:
        'Run a saved playbook instantly with no model calls. If the app changed, only the one broken step is repaired (one vision call) and the flow continues. ' +
        'The right app must already be open on the first screen of the flow.',
      parameters: { type: 'object', properties: { flow: { type: 'string' } }, required: ['flow'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'playbook_list',
      description: 'List saved playbooks (name, steps, status).',
      parameters: { type: 'object', properties: {} },
    },
  },
];

export const PLAYBOOK_TOOL_NAMES = new Set(PLAYBOOK_TOOL_DEFS.map(t => t.function.name));
export const playbookToolsEnabled = (s: Settings): boolean => A.hasAutomation && !!s.actionMode && !!s.toolsAutomation;
export const playbookLabel = (name: string, args: any) =>
  name === 'playbook_record' ? (args?.start ? 'Recording a playbook' : 'Saving the playbook')
    : name === 'playbook_list' ? 'Listing playbooks' : `Replaying “${String(args?.flow ?? '').slice(0, 30)}”`;

const asEnv = (e: any): Env => ({ ok: !!e?.ok, status: e?.status, message: String(e?.message ?? ''), error_code: e?.error_code ?? null, data: e?.data ?? {} });
const result = (e: Env, extra?: string): ExecuteResult => ({
  content: JSON.stringify({ ok: e.ok, status: e.status, message: extra ? `${e.message} ${extra}` : e.message, error_code: e.error_code, data: e.data }),
});

/** The ONE vision call for ONE drifted step: marked screenshot + numbered list -> the element number. */
export function geminiMarkPicker(settings: Settings): (d: DriftInfo) => Promise<number | null> {
  return async (d: DriftInfo) => {
    const { geminiKeysOf } = require('./webAgentTools');
    const { pickKey, reportKeyOutcome, ladderFor, markGood, noteModelCall } = require('./keyPool');
    const { generate, nativeBaseFrom } = require('./docsum/geminiNative');
    const keys: string[] = geminiKeysOf(settings);
    const ladder: string[] = ladderFor(settings, 'webagent');
    if (!keys.length || !ladder.length) return null;
    const cap = await A.captureMarkedScreen(1024, 60);
    const marksText = Array.isArray(d.screen?.lines) ? d.screen.lines.join('\n') : '';
    const parts: any[] = [{ text: markPrompt(d, marksText) }];
    if (cap.ok && cap.data?.base64) parts.push({ inline_data: { mime_type: 'image/jpeg', data: cap.data.base64 } });
    const model = ladder[0];
    const tried = new Set<string>();
    for (let i = 0; i < Math.min(3, keys.length); i++) {
      const key: string | null = await pickKey(keys, model, tried);
      if (!key) break;
      tried.add(key);
      const t0 = Date.now();
      try {
        const out = await generate({ key, model, parts, maxOutputTokens: 16, temperature: 0, baseUrl: nativeBaseFrom(undefined), timeoutMs: 20_000 });
        markGood(model, key);
        noteModelCall(model, 'webagent', true, Date.now() - t0);
        return parseMarkReply(out.text);
      } catch (e: any) {
        noteModelCall(model, 'webagent', false, Date.now() - t0);
        await reportKeyOutcome(model, key, Number(e?.status ?? 0), String(e?.raw ?? e?.message ?? ''), keys.length);
        if (![0, 401, 403, 429, 503].includes(Number(e?.status ?? 0))) return null;
      }
    }
    return null;
  };
}

export async function executePlaybookTool(name: string, args: any, settings: Settings): Promise<ExecuteResult> {
  if (name === 'playbook_list') return result(asEnv(await A.playbookList()));
  const flow = String(args?.flow ?? '').trim();
  if (!flow) return { content: JSON.stringify({ ok: false, error_code: 'invalid_argument', message: 'Give the flow a name.' }) };
  if (name === 'playbook_record') return result(asEnv(await A.playbookRecord(flow, !!args?.start)));
  if (name === 'playbook_replay') {
    const run = await runPlaybook(flow, {
      replay: async (f, from) => asEnv(await A.playbookReplay(f, from)),
      heal: async (f, step, mark) => asEnv(await A.playbookHeal(f, step, mark)),
      pickMark: geminiMarkPicker(settings),
      log: l => { try { console.log(l); } catch { /* ignore */ } },
    });
    return {
      content: JSON.stringify({
        ok: run.ok, message: run.message, error_code: run.errorCode ?? null,
        data: { steps_done: run.stepsDone, vision_calls: run.visionCalls, repaired_by_vision: run.healedByVision, ai_calls_for_replay: 0 },
      }),
    };
  }
  throw new Error(`Unknown playbook tool ${name} ${TAG}`);
}
