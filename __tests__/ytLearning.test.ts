import {
  MAX_AVOID_STYLES, addAvoidHookStyle, emptyLearning, learningPromptHint, loadLearning, mergeLearning,
  normalizeLearning, popFollowUp, saveLearning, YT_LEARNING_KEY,
} from '../src/lib/ytStudio/ytLearning';
import type { YtKV } from '../src/lib/ytStudio/ytGuard';

const memKv = (): YtKV & { map: Map<string, string> } => {
  const map = new Map<string, string>();
  return { map, get: async k => (map.has(k) ? (map.get(k) as string) : null), set: async (k, v) => { map.set(k, v); } };
};

describe('YouTube learning store', () => {
  test('garbage input becomes a valid empty store', () => {
    expect(normalizeLearning(null)).toEqual(emptyLearning());
    expect(normalizeLearning('x')).toEqual(emptyLearning());
    expect(normalizeLearning({ avoidHookStyles: 5, sharpenBeat1: 'yes' })).toEqual(emptyLearning());
  });

  test('lists are deduped (case-insensitive) and bounded', () => {
    const many = Array.from({ length: 80 }, (_, i) => `style ${i}`);
    const n = normalizeLearning({ avoidHookStyles: ['Question hook', 'question hook', ...many] });
    expect(n.avoidHookStyles).toHaveLength(MAX_AVOID_STYLES);
    expect(n.avoidHookStyles.filter(s => s.toLowerCase() === 'question hook')).toHaveLength(1);
  });

  test('merge puts cloud styles first, ORs sharpenBeat1, unions the queue', () => {
    const local = { ...emptyLearning(), avoidHookStyles: ['old'], followUpQueue: ['A'], lastSyncedAt: 5 };
    const m = mergeLearning(local, { avoidHookStyles: ['new', 'old'], sharpenBeat1: true, followUpQueue: ['A', 'B'] }, 100);
    expect(m.avoidHookStyles).toEqual(['new', 'old']);
    expect(m.sharpenBeat1).toBe(true);
    expect(m.followUpQueue).toEqual(['A', 'B']);
    expect(m.lastSyncedAt).toBe(100);
  });

  test('avoiding a style flags Beat 1 for sharpening; hint mentions both', () => {
    const l = addAvoidHookStyle(emptyLearning(), 'rhetorical question');
    expect(l.sharpenBeat1).toBe(true);
    const hint = learningPromptHint(l);
    expect(hint).toContain('rhetorical question');
    expect(hint).toContain('Beat 1');
    expect(learningPromptHint(emptyLearning())).toBe('');
  });

  test('popFollowUp takes from the front', () => {
    const r = popFollowUp({ ...emptyLearning(), followUpQueue: ['A', 'B'] });
    expect(r.next).toBe('A');
    expect(r.learning.followUpQueue).toEqual(['B']);
    expect(popFollowUp(emptyLearning()).next).toBeNull();
  });

  test('save then load round-trips under the amitai:yt:learning:v1 key; broken JSON loads empty', async () => {
    const kv = memKv();
    const l = addAvoidHookStyle(emptyLearning(), 'shock stat');
    expect(await saveLearning(l, kv, () => {})).toBe(true);
    expect(kv.map.has(YT_LEARNING_KEY)).toBe(true);
    expect((await loadLearning(kv)).avoidHookStyles).toEqual(['shock stat']);
    kv.map.set(YT_LEARNING_KEY, '{not json');
    expect(await loadLearning(kv)).toEqual(emptyLearning());
  });
});
