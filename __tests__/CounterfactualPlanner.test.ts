import { simulateMissionPaths } from '../src/lib/counterfactualPlanner';
import type { AvoidEntry } from '../src/lib/avoidList';

describe('Module 7.1 counterfactual mission planner', () => {
  it('prefers a confirmed direct file over browser and native recovery', () => {
    const plan = simulateMissionPaths({ url: 'https://example.com/book.pdf', goal: 'download pdf', isFile: true }, 1000);
    expect(plan.selected).toBe('direct_file');
    expect(plan.candidates).toHaveLength(3);
    expect(plan.candidates.find(x => x.path === 'native_handoff')!.reasons[0]).toMatch(/reserve/i);
  });

  it('uses webview when the URL is not a direct file', () => {
    const plan = simulateMissionPaths({ url: 'https://example.com/notice', goal: 'read notice' }, 1000);
    expect(plan.selected).toBe('webview');
  });

  it('penalizes known dead-end hosts without blocking the user URL', () => {
    const avoid: AvoidEntry[] = [{
      scope: 'domain:example.com', kind: 'url', value: 'ads.example.com', reason: 'popup',
      hits: 4, firstAt: 1, lastAt: 900,
    }];
    const plan = simulateMissionPaths({ url: 'https://example.com/file.pdf', goal: 'get file', isFile: true, avoidEntries: avoid }, 1000);
    expect(plan.candidates.every(c => Number.isFinite(c.score))).toBe(true);
    expect(plan.selected).toBe('direct_file');
  });

  it('always keeps native handoff as a recovery candidate, not first choice', () => {
    const plan = simulateMissionPaths({ url: 'https://example.com/page', goal: 'read' }, 1000);
    expect(plan.candidates.some(c => c.path === 'native_handoff')).toBe(true);
    expect(plan.selected).not.toBe('native_handoff');
  });
});
