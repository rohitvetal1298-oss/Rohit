import { isGeminiLiveSwitchCommand } from '../src/lib/voiceCommands';

describe('spoken voice engine switch commands', () => {
  test.each([
    'Gemini Live par switch karo',
    'Gemini Live pe jao',
    'Gemini Live chalu karo',
    'Switch to Gemini Live',
    'Start Gemini Live',
    'जेमिनी लाइव पर स्विच करो',
    'जेमिनी लाइव चालू करो',
    'जेमिनी लाईव्ह वर स्विच करा',
  ])('recognizes explicit switch command: %s', phrase => {
    expect(isGeminiLiveSwitchCommand(phrase)).toBe(true);
  });

  test.each([
    'Gemini Live kya hai?',
    'Gemini Live connect nahi ho raha',
    'Aaj ka mausam batao',
    'Switch to Standard Voice',
  ])('does not switch for ordinary speech: %s', phrase => {
    expect(isGeminiLiveSwitchCommand(phrase)).toBe(false);
  });
});

import { parseVoiceEngineSwitch, isGeminiHandOverCommand } from '../src/lib/voiceCommands';

describe('parseVoiceEngineSwitch (both directions, plus "the other mode")', () => {
  test.each([
    ['Standard voice par switch karo', 'gemini', 'standard'],
    ['android recognizer pe jao', 'gemini', 'standard'],
    ['स्टैंडर्ड वॉइस पर स्विच करो', 'gemini', 'standard'],
    ['एंड्रॉइड रिकग्नाइज़र पर जाओ', 'gemini', 'standard'],
    ['Switch to Standard Voice', 'gemini', 'standard'],
    ['दूसरे लाइव मोड पर स्विच हो जाओ', 'gemini', 'standard'],
    ['दूसरे लाइव मोड पर स्विच हो जायो', 'standard', 'gemini'],
    ['dusre live mode par switch ho jao', 'standard', 'gemini'],
    ['switch to the other live mode', 'gemini', 'standard'],
    ['Gemini Live par switch karo', 'standard', 'gemini'],
    ['जेमिनी लाइव पर स्विच करो', 'standard', 'gemini'],
  ])('%s (now %s) -> %s', (phrase, current, expected) => {
    expect(parseVoiceEngineSwitch(phrase, current as any)).toBe(expected);
  });

  test.each([
    'Standard voice kya hai',
    'Aaj ka mausam batao',
    'दूसरे मोड के बारे में बताओ',
    'Gemini Live connect nahi ho raha',
    'mujhe batao ki android recognizer aur gemini live mein kya fark hai aur kaun sa behtar hai aaj kal',
  ])('ordinary speech does not switch: %s', phrase => {
    expect(parseVoiceEngineSwitch(phrase, 'gemini')).toBeNull();
    expect(parseVoiceEngineSwitch(phrase, 'standard')).toBeNull();
  });
});

describe('hand-over phrases the first recogniser must understand', () => {
  test.each([
    'Gemini Live ko bulao',
    'jemini live ko hand over karo',
    'gemini ko de do',
    'जमीनी लाइव को बुलाओ',
    'जेमिनी लाइव को हैंड ओवर कर दो',
    'gemini live shuru karo',
    'Jarvis gemini live ko chalu karo',
  ])('hands over: %s', phrase => {
    expect(isGeminiHandOverCommand(phrase)).toBe(true);
    expect(parseVoiceEngineSwitch(phrase, 'standard')).toBe('gemini');
  });

  test.each([
    'Gemini Live kya hai',
    'gemini live connect nahi ho raha',
    'gemini ka naya model kaun sa hai',
    'aaj ka mausam batao',
  ])('does not hand over: %s', phrase => {
    expect(isGeminiHandOverCommand(phrase)).toBe(false);
  });
});
