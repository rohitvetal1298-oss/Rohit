import { isJarvisLiveCommand, parseHoldCommand, parseVoiceEngineSwitch } from '../src/lib/voiceCommands';

describe('Jarvis Live (GPT) voice hand-over', () => {
  test.each([
    'Jarvis live ko bulao',
    'jarvis live par jao',
    'jarvice live chalu karo',
    'Jarvis live start karo',
    'gpt wali live mode par switch karo',
    'live mode jarvis ko do',
    'जार्विस लाइव को बुलाओ',
    'जार्विस लाइव पर जाओ',
  ])('switches to jarvis from Standard and from Gemini: %s', phrase => {
    expect(isJarvisLiveCommand(phrase)).toBe(true);
    expect(parseVoiceEngineSwitch(phrase, 'standard')).toBe('jarvis');
    expect(parseVoiceEngineSwitch(phrase, 'gemini')).toBe('jarvis');
  });

  test.each([
    'Jarvis live kya hai',
    'jarvis live nahi chal raha',
    'bolo Jarvis',
    'aaj ka mausam batao',
  ])('is not a Jarvis hand-over: %s', phrase => {
    expect(isJarvisLiveCommand(phrase)).toBe(false);
    expect(parseVoiceEngineSwitch(phrase, 'standard')).toBeNull();
  });

  test('Jarvis only addressing the assistant still hands over to Gemini', () => {
    expect(parseVoiceEngineSwitch('Jarvis gemini live ko bulao', 'standard')).toBe('gemini');
    expect(parseVoiceEngineSwitch('gemini live par jao', 'jarvis')).toBe('gemini');
  });

  test('other modes still reachable from Jarvis', () => {
    expect(parseVoiceEngineSwitch('standard voice par jao', 'jarvis')).toBe('standard');
  });

  test('a Jarvis hand-over is never read as a hold/resume', () => {
    expect(parseHoldCommand('jarvis live start karo')).toBeNull();
    expect(parseHoldCommand('bolo Jarvis')).toBe('resume');
  });
});
