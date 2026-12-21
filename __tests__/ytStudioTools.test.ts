import { NativeModules } from 'react-native';

const mockClip = { value: '' };
jest.mock('../src/lib/native', () => ({ readClipboard: jest.fn(async () => mockClip.value), copyText: jest.fn(async () => true) }));
jest.mock('../src/lib/ytStudio', () => ({ runStudioOnce: jest.fn(async () => ({ ok: true, jobId: 'j1', storyboard: { title: 't' } })), syncAnalytics: jest.fn(async () => ({ ok: true })) }));
jest.mock('../src/lib/ytStudio/ytGuard', () => ({ isPaused: jest.fn(async () => false), setPaused: jest.fn(async () => ({ ok: true, remote: 'synced' })) }));
jest.mock('../src/lib/ytStudio/githubBridge', () => ({ saveGithubConfig: jest.fn(async () => true), loadGithubConfig: jest.fn(async () => ({})), getLatestRenderStatus: jest.fn(async () => ({ ok: false, reason: 'run not found yet' })) }));

import { executeStudioTool, studioToolsEnabled } from '../src/lib/ytStudioTools';
import { runStudioOnce, syncAnalytics } from '../src/lib/ytStudio';
import { setPaused } from '../src/lib/ytStudio/ytGuard';
import { saveGithubConfig } from '../src/lib/ytStudio/githubBridge';

const call = (name: string, args: any = {}) => executeStudioTool(name, args, {} as any);

test('tools need the secure storage bridge', () => {
  expect(studioToolsEnabled()).toBe(false);
  (NativeModules as any).AmitVoice = { saveSecureJson: jest.fn() };
  expect(studioToolsEnabled()).toBe(true);
});
test('run, sync and pause reach the studio', async () => {
  await call('studio_run_short'); expect(runStudioOnce).toHaveBeenCalled();
  await call('studio_sync_analytics'); expect(syncAnalytics).toHaveBeenCalled();
  await call('studio_set_paused', { paused: true }); expect(setPaused).toHaveBeenCalledWith(true);
});
test('token comes from the clipboard and is never echoed', async () => {
  mockClip.value = 'github_pat_' + 'a'.repeat(40);
  const r = await call('studio_connect_github', { owner: 'me', repo: 'app' });
  expect(saveGithubConfig).toHaveBeenCalledWith({ gh_owner: 'me', gh_repo: 'app', gh_pat: mockClip.value });
  expect(r.content).not.toContain('github_pat_');
});
test('refuses a clipboard that is not a token', async () => {
  mockClip.value = 'hello';
  await expect(call('studio_connect_github', { owner: 'me', repo: 'app' })).rejects.toThrow('clipboard');
});
