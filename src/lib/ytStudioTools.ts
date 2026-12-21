/**
 * Voice / chat control for the YouTube Studio (Module 8). No UI: these tools are the only way the phone
 * starts, pauses, syncs and configures the studio.
 * The GitHub token is read straight from the clipboard into the Android Keystore; it is never a tool
 * argument or result, so it never reaches the model or the chat history.
 */
import { NativeModules } from 'react-native';
import { ToolDef, ExecuteResult } from '../api/openai';
import { Settings } from '../types';
import { copyText, readClipboard } from './native';
import { runStudioOnce, syncAnalytics } from './ytStudio';
import { isPaused, setPaused } from './ytStudio/ytGuard';
import { getLatestRenderStatus, loadGithubConfig, saveGithubConfig } from './ytStudio/githubBridge';

const def = (name: string, description: string, properties: Record<string, unknown> = {}, required: string[] = []): ToolDef => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object', properties, required } },
});

export const STUDIO_TOOL_DEFS: ToolDef[] = [
  def('studio_run_short', 'Make one new YouTube Short now with Jarvis YouTube Studio: finds a story, writes and checks the script, and sends it to GitHub, which renders it and schedules it on the channel. Only when the user explicitly asks for a new short.'),
  def('studio_status', 'Status of the YouTube Studio: whether it is paused, the last run started from this phone, and its cloud render.'),
  def('studio_sync_analytics', 'Pull the latest YouTube Studio analytics and learning feedback from GitHub.'),
  def('studio_set_paused', 'Pause (true) or resume (false) all YouTube Studio jobs, on the phone and in the cloud. Only when the user asks.', { paused: { type: 'boolean' } }, ['paused']),
  def('studio_connect_github', 'Connect the YouTube Studio to GitHub. The user first copies their fine-grained GitHub token to the clipboard; this tool reads it itself. NEVER ask the user to say or type the token and never call read_clipboard for it.', { owner: { type: 'string', description: 'GitHub user or organisation' }, repo: { type: 'string', description: 'Repository name' } }, ['owner', 'repo']),
];
export const STUDIO_TOOL_NAMES = new Set(STUDIO_TOOL_DEFS.map(t => t.function.name));
export const studioToolsEnabled = (): boolean => !!NativeModules?.AmitVoice?.saveSecureJson;
export const studioLabel = (name: string): string =>
  name === 'studio_run_short' ? 'YouTube Short बना रहा हूँ'
    : name === 'studio_connect_github' ? 'GitHub जोड़ रहा हूँ'
      : 'YouTube Studio';

const TOKEN = /^(github_pat_[A-Za-z0-9_]{20,}|gh[pousr]_[A-Za-z0-9]{30,})$/;
let running = false;
let lastRun: { at: number; ok?: boolean; jobId?: string; title?: string; reason?: string } | null = null;
const reply = (content: string): ExecuteResult => ({ content });

export async function executeStudioTool(name: string, args: any, settings: Settings): Promise<ExecuteResult> {
  if (name === 'studio_set_paused') {
    const raw = String(args?.paused);
    if (raw !== 'true' && raw !== 'false') throw new Error('paused must be true or false');
    const r = await setPaused(raw === 'true');
    if (!r.ok) throw new Error('could not save the pause setting');
    const cloud = r.remote === 'synced' ? 'Cloud jobs updated too.' : 'The cloud switch was NOT updated (GitHub not connected, or the token lacks Variables permission), so cloud schedules are unchanged.';
    return reply(`YouTube Studio ${raw === 'true' ? 'paused' : 'resumed'} on this phone. ${cloud}`);
  }

  if (name === 'studio_connect_github') {
    const owner = String(args?.owner ?? '').trim();
    const repo = String(args?.repo ?? '').trim();
    if (!/^[A-Za-z0-9-]+$/.test(owner) || !/^[A-Za-z0-9._-]+$/.test(repo)) throw new Error('need the GitHub owner and repository name');
    const token = (await readClipboard()).trim();
    if (!TOKEN.test(token)) throw new Error('No GitHub token on the clipboard. Ask the user to copy the token (without saying it), then try again.');
    if (!(await saveGithubConfig({ gh_owner: owner, gh_repo: repo, gh_pat: token }))) throw new Error('secure storage unavailable, token not saved');
    await copyText(' ');
    if (await isPaused()) return reply('Token saved securely. The studio is paused, so access was not tested.');
    const probe = await getLatestRenderStatus('connection-test').catch(e => ({ ok: false, reason: String(e?.message || e) }));
    const works = probe.ok || probe.reason === 'run not found yet';
    return reply(works ? `GitHub connected: ${owner}/${repo}. The token is in the Android Keystore.` : `Token saved, but GitHub refused the test (${probe.reason}). Check the repository name and that the token has Actions read/write and Contents read.`);
  }

  if (name === 'studio_status') {
    const paused = await isPaused();
    const lines = [`Paused: ${paused ? 'yes' : 'no'}.`, running ? 'A run is in progress.' : ''];
    if (lastRun) {
      lines.push(`Last run: ${lastRun.ok ? `sent to GitHub, "${lastRun.title}" (${lastRun.jobId})` : `failed: ${lastRun.reason}`}.`);
      if (lastRun.ok && lastRun.jobId && !paused) {
        const s = await getLatestRenderStatus(lastRun.jobId).catch(e => ({ ok: false, reason: String(e?.message || e) }));
        lines.push(s.ok ? `Cloud render: ${s.run?.status}${s.run?.conclusion ? `, ${s.run.conclusion}` : ''}.` : `Cloud render: ${s.reason}.`);
      }
    } else if (!running) lines.push('No run has been started since the app opened.');
    return reply(lines.filter(Boolean).join(' '));
  }

  if (await isPaused()) return reply('YouTube Studio is paused. The user can ask to resume it.');
  if (!(await loadGithubConfig())) throw new Error('GitHub is not connected. Ask the user to copy their GitHub token and give the owner and repository name.');

  if (name === 'studio_sync_analytics') {
    const r = await syncAnalytics();
    return reply(r.ok ? 'Analytics synced; the summary is in Telegram Saved Messages.' : `Analytics not synced: ${r.reason ?? 'could not save'}.`);
  }

  if (running) return reply('A Short is already being prepared.');
  running = true;
  // Takes a few minutes, so it must not block the voice turn. The result also goes to Telegram Saved Messages.
  runStudioOnce(settings)
    .then((r: any) => { lastRun = { at: Date.now(), ok: !!r?.ok, jobId: r?.jobId, title: r?.storyboard?.title, reason: r?.reason || r?.dispatch?.reason }; })
    .catch((e: any) => { lastRun = { at: Date.now(), ok: false, reason: String(e?.message || e) }; })
    .finally(() => { running = false; });
  return reply('Started preparing a new Short. It takes a few minutes; keep the app open. Ask for the studio status to see how it went.');
}
