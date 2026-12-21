import { buildDirectorPrompt, parseDirectorDecision, withStepPrefix } from '../src/lib/talkAiDirectorCore';

describe('Talk AI director', () => {
  test('parses plain, fenced and chatty JSON decisions', () => {
    expect(parseDirectorDecision('{"action":"send","message":"Add error handling to the parser","reason":"missing"}'))
      .toEqual({ action: 'send', message: 'Add error handling to the parser', reason: 'missing' });
    expect(parseDirectorDecision('Sure!\n```json\n{"action":"done","reason":"complete"}\n```')?.action).toBe('done');
    expect(parseDirectorDecision('{"action":"ask_user","message":"Which newspaper should I use?","reason":"r"}')?.action).toBe('ask_user');
  });

  test('rejects unusable decisions', () => {
    expect(parseDirectorDecision('no json')).toBeNull();
    expect(parseDirectorDecision('{"action":"send","message":"","reason":"x"}')).toBeNull();
    expect(parseDirectorDecision('{"action":"explode","message":"hello there"}')).toBeNull();
  });

  test('prefixes every follow-up with a unique step anchor', () => {
    expect(withStepPrefix('Add tests', 3)).toBe('Step 3: Add tests');
    expect(withStepPrefix('Step 4: Add tests', 4)).toBe('Step 4: Add tests');
  });

  test('director prompt carries the goal, the latest reply and history', () => {
    const text = buildDirectorPrompt({
      goal: 'Build a daily newspaper analysis mode', round: 2, maxRounds: 8, nextStep: 3,
      history: [{ prompt: 'first ask', reply: 'first answer' }, { prompt: 'second ask', reply: 'LATEST-ANSWER-BODY' }],
    });
    expect(text).toContain('Build a daily newspaper analysis mode');
    expect(text).toContain('LATEST-ANSWER-BODY');
    expect(text).toContain('first answer');
    expect(text).toContain('ROUND: 2 of at most 8');
  });
});
