import AsyncStorage from '@react-native-async-storage/async-storage';
import { addNote, loadNotes, __resetMemoryCache } from '../src/lib/memory';
import { runWeeklyReflection, saveMessageFeedback, loadLearningFeedback } from '../src/lib/learning';

beforeEach(async () => {
  await AsyncStorage.clear();
  __resetMemoryCache();
});

test('a correction is saved locally and becomes an editable memory rule', async () => {
  await saveMessageFeedback('assistant-1', 'down', 'Keep answers short and use simple Hinglish.');
  expect((await loadLearningFeedback())[0].correction).toContain('simple Hinglish');
  expect((await loadNotes()).some(n => n.text.includes('Keep answers short'))).toBe(true);
});

test('sensitive correction text is not retained', async () => {
  await saveMessageFeedback('assistant-2', 'down', 'My password is hunter2');
  expect((await loadLearningFeedback())[0].correction).toBeUndefined();
  expect((await loadNotes()).some(n => n.text.includes('hunter2'))).toBe(false);
});

test('weekly reflection creates one compact My rules note and is rate limited', async () => {
  const now = Date.now();
  await saveMessageFeedback('assistant-3', 'down', 'Use Hindi in Devanagari.');
  await saveMessageFeedback('assistant-4', 'down', 'Avoid unnecessarily long replies.');
  const first = await runWeeklyReflection(now);
  expect(first.created).toBe(2);
  const rules = (await loadNotes()).filter(n => n.text.startsWith('My rules (weekly reflection):'));
  expect(rules).toHaveLength(1);
  expect(rules[0].text).toContain('Use Hindi in Devanagari.');
  expect((await runWeeklyReflection(now + 1000)).skipped).toBe(true);
});


test('empty reflection does not block corrections submitted later that week', async () => {
  const now = Date.now();
  const empty = await runWeeklyReflection(now);
  expect(empty.created).toBe(0);
  expect(empty.skipped).toBe(false);

  await saveMessageFeedback('assistant-late', 'down', 'Prefer concise Hindi replies.');
  const learned = await runWeeklyReflection(now + 60_000);
  expect(learned.created).toBe(1);
  expect((await loadNotes()).some(n => n.text.includes('Prefer concise Hindi replies.'))).toBe(true);
});

test.each([
  'password: hunter2',
  'OTP 123456',
  'API key = sk-12345678901234567890',
  'Bearer abc.def.ghi',
])('secret-like correction is not saved: %s', async correction => {
  await saveMessageFeedback(`secret-${correction}`, 'down', correction);
  const feedback = await loadLearningFeedback();
  expect(feedback[0].correction).toBeUndefined();
  expect((await loadNotes()).some(n => n.text.includes(correction))).toBe(false);
});


test('positive feedback is recorded but does not create a learning rule', async () => {
  await saveMessageFeedback('assistant-positive', 'up');
  expect((await loadLearningFeedback())[0].rating).toBe('up');
  expect(await loadNotes()).toHaveLength(0);
});

test('weekly reflection keeps at most five distinct recent corrections', async () => {
  const now = Date.now();
  for (let i = 0; i < 7; i += 1) {
    await saveMessageFeedback(`assistant-rule-${i}`, 'down', `Rule ${i + 1}`);
  }
  const result = await runWeeklyReflection(now);
  expect(result.created).toBe(5);
  const rules = (await loadNotes()).find(n => n.text.startsWith('My rules (weekly reflection):'));
  expect(rules?.text).toContain('Rule 7');
  expect(rules?.text).toContain('Rule 3');
  expect(rules?.text).not.toContain('Rule 2');
});
