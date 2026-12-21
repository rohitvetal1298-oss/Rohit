/** Small, pure helpers for the raw Gemini Live WebSocket protocol. */
export function buildGeminiLiveAudioInput(base64: string): Record<string, unknown> {
  return {
    realtimeInput: {
      audio: {
        mimeType: 'audio/pcm;rate=16000',
        data: base64,
      },
    },
  };
}

/** One screen frame. Gemini Live takes video as separate JPEGs, at most one per second. */
export function buildGeminiLiveVideoInput(base64Jpeg: string): Record<string, unknown> {
  return {
    realtimeInput: {
      video: {
        mimeType: 'image/jpeg',
        data: base64Jpeg,
      },
    },
  };
}

export interface GeminiLiveServerEvents {
  interrupted: boolean;
  turnComplete: boolean;
  inputText?: string;
  outputText?: string;
  audioChunks: string[];
}

export function readGeminiLiveServerMessage(message: any): GeminiLiveServerEvents {
  const content = message?.serverContent ?? {};
  const audioChunks: string[] = [];
  const parts = content?.modelTurn?.parts;
  if (Array.isArray(parts)) {
    for (const part of parts) {
      const inline = part?.inlineData ?? part?.inline_data;
      const mime = inline?.mimeType ?? inline?.mime_type ?? '';
      if (typeof inline?.data === 'string' && /^audio\/pcm(?:;|$)/i.test(mime)) {
        audioChunks.push(inline.data);
      }
    }
  }

  const inputText =
    content?.inputTranscription?.text ?? message?.inputTranscription?.text ??
    content?.interimInputTranscription?.text ?? message?.interimInputTranscription?.text;
  const outputText = content?.outputTranscription?.text ?? message?.outputTranscription?.text;
  return {
    interrupted: content?.interrupted === true,
    turnComplete: content?.turnComplete === true,
    ...(typeof inputText === 'string' && inputText.trim() ? { inputText: inputText.trim() } : {}),
    ...(typeof outputText === 'string' && outputText.trim() ? { outputText: outputText.trim() } : {}),
    audioChunks,
  };
}

/**
 * Turn one WebSocket frame from Gemini Live into text.
 *
 * Google's Live endpoint sends its JSON inside *binary* frames. In React Native
 * those arrive as a Blob (or an ArrayBuffer when binaryType is 'arraybuffer'),
 * never as a string, so treating `event.data` as a string left `setupComplete`
 * unseen and the session sat on "connecting" until the setup watchdog fired.
 */
export async function geminiLiveFrameToText(data: any): Promise<string> {
  if (typeof data === 'string') return data;
  if (data == null) return '';
  const decodeBytes = (bytes: Uint8Array): string => {
    if (typeof TextDecoder === 'function') return new TextDecoder('utf-8').decode(bytes);
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return require('buffer').Buffer.from(bytes).toString('utf8');
  };
  if (data instanceof ArrayBuffer) return decodeBytes(new Uint8Array(data));
  if (ArrayBuffer.isView(data)) {
    return decodeBytes(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
  }
  if (typeof data.text === 'function') return String(await data.text());
  if (typeof data.arrayBuffer === 'function') {
    return decodeBytes(new Uint8Array(await data.arrayBuffer()));
  }
  if (typeof FileReader === 'function') {
    return new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result ?? ''));
      reader.onerror = () => reject(new Error('Gemini Live frame could not be read.'));
      reader.readAsText(data);
    });
  }
  throw new Error('Unsupported Gemini Live frame type.');
}
