import { NativeModules, Platform } from 'react-native';

/**
 * Jarvis Live = the GPT voice mode. It runs through the normal chat agent (same tools,
 * memory and phone actions as Standard Voice and Gemini Live) but talks to the local
 * ChatMock proxy in Termux instead of the chat provider from Settings.
 * ChatMock is on port 8000, so it is NOT treated as the on-device GGUF server (8080)
 * and keeps its tools.
 */
export const JARVIS_ROUTE = {
  baseUrl: 'http://127.0.0.1:8000/v1',
  apiKey: 'dummy-key',
  model: 'gpt-6-luna',
} as const;

export const JARVIS_SERVER_DOWN =
  'Jarvis (ChatMock) server से जुड़ नहीं पाया। Termux में ChatMock चालू करें (127.0.0.1:8000)।';

/** Is the ChatMock server in Termux answering? Any HTTP reply means it is up. */
export async function pingJarvis(timeoutMs = 2500): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    await fetch(`${JARVIS_ROUTE.baseUrl}/models`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${JARVIS_ROUTE.apiKey}` },
      signal: controller.signal,
    });
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** Opens the standalone native ChatMock screen (no tools). Android only. */
export function openChatMockVoice(): void {
  if (Platform.OS !== 'android') return;
  NativeModules.ChatMockVoice?.open?.();
}
