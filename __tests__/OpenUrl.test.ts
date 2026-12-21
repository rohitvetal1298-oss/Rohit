jest.mock('../src/lib/automation', () => ({
  hasAutomation: true,
  openUrl: jest.fn(async (url: string) => ({ status: 'success', ok: true, action: 'open_url', message: url, data: { url } })),
}));

import * as T from '../src/lib/automationTools';
import * as A from '../src/lib/automation';

describe('open_url (fast website opener)', () => {
  test('is advertised as an automation tool', () => {
    expect(T.AUTOMATION_TOOL_DEFS.some(t => t.function.name === 'open_url')).toBe(true);
  });

  test('site name becomes the real site', () => {
    expect(T.resolveOpenUrl({ site: 'github' }).url).toBe('https://github.com');
    expect(T.resolveOpenUrl({ site: 'GitHub.com' }).url).toBe('https://github.com');
    expect(T.resolveOpenUrl({ site: 'github', path: 'torvalds/linux' }).url).toBe('https://github.com/torvalds/linux');
  });

  test('youtube path is a search; bare domains and full links pass through', () => {
    expect(T.resolveOpenUrl({ site: 'youtube', path: 'lofi music' }).url).toBe(
      'https://www.youtube.com/results?search_query=lofi%20music',
    );
    expect(T.resolveOpenUrl({ url: 'github.com/amit/repo' }).url).toBe('https://github.com/amit/repo');
    expect(T.resolveOpenUrl({ url: 'https://example.org/a?b=1' }).url).toBe('https://example.org/a?b=1');
  });

  test('query opens a Google search; nothing at all is an error', () => {
    expect(T.resolveOpenUrl({ query: 'react native' }).url).toBe('https://www.google.com/search?q=react%20native');
    expect(T.resolveOpenUrl({}).error).toBeTruthy();
    expect(T.resolveOpenUrl({ url: 'not a link' }).error).toBeTruthy();
  });

  test('executor calls the native opener with the resolved link', async () => {
    const r = await T.executeAutomationTool('open_url', { site: 'github' });
    expect(JSON.parse(r.content).ok).toBe(true);
    expect((A as any).openUrl).toHaveBeenCalledWith('https://github.com', undefined);
  });
});
