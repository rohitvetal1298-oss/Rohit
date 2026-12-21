export {};
/** The offline voices must be loaded before the first answer, not while the user waits. */
function setup(provider: string) {
  jest.resetModules();
  const preloadLocal = jest.fn().mockResolvedValue(undefined);
  jest.doMock('../src/lib/native', () => ({
    hasTTS: true,
    preloadLocal,
    cacheLocalClip: jest.fn(),
    playClip: jest.fn(),
    speak: jest.fn(),
    stopSpeaking: jest.fn(),
    speakLocal: jest.fn(),
    stopLocal: jest.fn(),
    prepareLocal: jest.fn(),
    speakPreparedLocal: jest.fn(),
    discardPreparedLocal: jest.fn(),
  }));
  const speech = require('../src/lib/speech');
  speech.configureVoice({ ttsProvider: provider, ttsVoice: 0, ttsSpeed: 1 });
  return { speech, preloadLocal };
}
const flush = () => new Promise<void>(r => setTimeout(() => r(), 0));

test('Hindi + English loads Pratham and the English voice, one after the other', async () => {
  const { speech, preloadLocal } = setup('hindi');
  speech.warmLocalVoices();
  await flush();
  expect(preloadLocal.mock.calls.map((c: any[]) => c[0])).toEqual(['hindi', 'piper']);
});

test('single-voice providers load just that voice', async () => {
  const a = setup('piper');
  a.speech.warmLocalVoices();
  await flush();
  expect(a.preloadLocal.mock.calls.map((c: any[]) => c[0])).toEqual(['piper']);
});

test('device voice needs no preload', async () => {
  const { speech, preloadLocal } = setup('device');
  speech.warmLocalVoices();
  await flush();
  expect(preloadLocal).not.toHaveBeenCalled();
});
