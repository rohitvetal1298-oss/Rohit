import {
  buildGeminiLiveAudioInput,
  readGeminiLiveServerMessage,
} from '../src/lib/geminiLiveProtocol';

describe('Gemini Live raw WebSocket protocol', () => {
  it('sends PCM input using realtimeInput.audio with the exact sample rate', () => {
    expect(buildGeminiLiveAudioInput('AQID')).toEqual({
      realtimeInput: {
        audio: { mimeType: 'audio/pcm;rate=16000', data: 'AQID' },
      },
    });
  });

  it('extracts input/output transcription and PCM response chunks', () => {
    expect(readGeminiLiveServerMessage({
      serverContent: {
        inputTranscription: { text: '  नमस्ते  ' },
        outputTranscription: { text: '  कैसे हैं?  ' },
        modelTurn: { parts: [
          { inlineData: { mimeType: 'audio/pcm;rate=24000', data: 'AAA=' } },
          { inlineData: { mimeType: 'image/jpeg', data: 'not-audio' } },
        ] },
        turnComplete: true,
        interrupted: false,
      },
    })).toEqual({
      interrupted: false,
      turnComplete: true,
      inputText: 'नमस्ते',
      outputText: 'कैसे हैं?',
      audioChunks: ['AAA='],
    });
  });


  it('accepts top-level transcription events used by Live server messages', () => {
    expect(readGeminiLiveServerMessage({
      inputTranscription: { text: 'नमस्ते' },
      outputTranscription: { text: 'जी, बताइए' },
    })).toEqual({
      interrupted: false,
      turnComplete: false,
      inputText: 'नमस्ते',
      outputText: 'जी, बताइए',
      audioChunks: [],
    });
  });

  it('recognizes server interruption even when no other content is present', () => {
    expect(readGeminiLiveServerMessage({ serverContent: { interrupted: true } })).toEqual({
      interrupted: true,
      turnComplete: false,
      audioChunks: [],
    });
  });
});

describe('geminiLiveFrameToText (Gemini sends JSON in binary frames)', () => {
  const { geminiLiveFrameToText } = require('../src/lib/geminiLiveProtocol');
  const json = '{"setupComplete":{}}';
  test('string, ArrayBuffer, typed array and Blob-like frames all decode', async () => {
    const bytes = new TextEncoder().encode(json);
    expect(await geminiLiveFrameToText(json)).toBe(json);
    expect(await geminiLiveFrameToText(bytes.buffer)).toBe(json);
    expect(await geminiLiveFrameToText(bytes)).toBe(json);
    expect(await geminiLiveFrameToText({ text: async () => json })).toBe(json);
    expect(await geminiLiveFrameToText({ arrayBuffer: async () => bytes.buffer })).toBe(json);
  });
});
