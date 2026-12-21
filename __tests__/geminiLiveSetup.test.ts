jest.mock('../src/lib/geminiLiveContext', () => ({
  buildGeminiLiveSystemInstruction: jest.fn(async (base: string) =>
    `${base}\n\n[SAVED MEMORY SNAPSHOT]`
  ),
}));

import { buildGeminiLiveSystemInstruction } from '../src/lib/geminiLiveContext';
import {
  buildGeminiLiveSetup,
  GEMINI_LIVE_DEFAULT_MODEL,
} from '../src/lib/geminiLiveSetup';

describe('Gemini Live setup payload', () => {
  beforeEach(() => jest.clearAllMocks());

  test('uses native audio response mode and embeds the current local memory', async () => {
    const result: any = await buildGeminiLiveSetup({
      systemInstruction: 'You are AmitAI. Reply in Hindi.',
      voice: 'Kore',
    });

    expect(result.setup.model).toBe(`models/${GEMINI_LIVE_DEFAULT_MODEL}`);
    expect(result.setup.generationConfig.responseModalities).toEqual(['AUDIO']);
    expect(result.setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName).toBe('Kore');
    expect(result.setup.systemInstruction.parts[0].text).toContain('[SAVED MEMORY SNAPSHOT]');
    expect(buildGeminiLiveSystemInstruction).toHaveBeenCalledWith('You are AmitAI. Reply in Hindi.', undefined);
  });

  test('accepts a models/ prefixed model without duplicating the prefix', async () => {
    const result: any = await buildGeminiLiveSetup({
      model: 'models/custom-live-model',
      systemInstruction: 'AmitAI',
    });
    expect(result.setup.model).toBe('models/custom-live-model');
  });

  test('falls back to Kore for an unsupported voice', async () => {
    const result: any = await buildGeminiLiveSetup({
      systemInstruction: 'AmitAI',
      voice: 'NotARealVoice',
    });
    expect(result.setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName).toBe('Kore');
  });

  test('preserves optional tool declarations in setup', async () => {
    const tools = [{ functionDeclarations: [{ name: 'remember', description: 'Save a note', parameters: { type: 'OBJECT' } }] }];
    const result: any = await buildGeminiLiveSetup({ systemInstruction: 'AmitAI', tools });
    expect(result.setup.tools).toEqual(tools);
  });

  test('makes speech detection less trigger-happy so the phone speaker is not taken for the user', async () => {
    const result: any = await buildGeminiLiveSetup({ systemInstruction: 'AmitAI' });
    const detection = result.setup.realtimeInputConfig.automaticActivityDetection;
    expect(detection.startOfSpeechSensitivity).toBe('START_SENSITIVITY_HIGH');
    expect(detection.silenceDurationMs).toBeGreaterThan(0);
  });
});
