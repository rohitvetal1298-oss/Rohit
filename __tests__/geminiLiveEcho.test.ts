import { looksLikeOwnVoice } from '../src/lib/geminiLiveEcho';

describe('Gemini Live self-echo detection', () => {
  const said = 'आज दिल्ली में मौसम साफ़ रहेगा और तापमान तीस डिग्री के आसपास रहेगा';

  test('recognises the assistant\'s own Hindi words coming back through the mic', () => {
    expect(looksLikeOwnVoice('तापमान तीस डिग्री के आसपास रहेगा', said)).toBe(true);
  });

  test('does not swallow a genuinely new user question', () => {
    expect(looksLikeOwnVoice('मेरा कल का कैलेंडर बताओ', said)).toBe(false);
  });

  test('ignores single words and empty text', () => {
    expect(looksLikeOwnVoice('रहेगा', said)).toBe(false);
    expect(looksLikeOwnVoice('', said)).toBe(false);
    expect(looksLikeOwnVoice('मौसम साफ़', '')).toBe(false);
  });

  test('works for English too', () => {
    expect(looksLikeOwnVoice('the weather will be clear', 'today the weather will be clear in delhi')).toBe(true);
  });
});
