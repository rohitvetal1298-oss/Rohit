/**
 * Custom Voice Server (FastAPI on Colab: Groq Whisper STT + Edge-TTS).
 * The URL setting, the /health check, and cleaning of the server's transcripts.
 */

/** Trim spaces and drop every trailing "/" so `${base}/health` is always clean. */
export function normalizeVoiceServerUrl(raw: string | undefined | null): string {
  return (raw ?? '').trim().replace(/\/+$/, '');
}

export interface VoiceServerTest {
  ok: boolean;
  message: string;
}

/** GET <base>/health. Connected only when HTTP 200 and {"status":"online"}. */
export async function testVoiceServer(baseUrl: string, timeoutMs = 8000): Promise<VoiceServerTest> {
  const base = normalizeVoiceServerUrl(baseUrl);
  if (!base) return { ok: false, message: 'Server URL खाली है।' };
  if (!/^https?:\/\//i.test(base)) {
    return { ok: false, message: 'URL http:// या https:// से शुरू होना चाहिए।' };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${base}/health`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        // ngrok's free tunnel otherwise answers with an HTML warning page.
        'ngrok-skip-browser-warning': 'true',
      },
      signal: controller.signal,
    });
    if (res.status !== 200) {
      return { ok: false, message: `Server ने HTTP ${res.status} दिया।` };
    }
    let body: any = null;
    try {
      body = await res.json();
    } catch {
      return { ok: false, message: 'Server का जवाब JSON नहीं है। URL सही है?' };
    }
    if (body?.status === 'online') return { ok: true, message: 'Connected!' };
    return { ok: false, message: 'Server मिला, पर status "online" नहीं है।' };
  } catch (e: any) {
    if (e?.name === 'AbortError') {
      return { ok: false, message: 'Server ने समय पर जवाब नहीं दिया (timeout)। Colab चालू है?' };
    }
    return { ok: false, message: 'Server तक नहीं पहुँच पाया। URL या internet जाँचो।' };
  } finally {
    clearTimeout(timer);
  }
}

/* ------------------------- server transcript cleaning ------------------------- */

/**
 * Whisper (the server's STT) is often given an "initial prompt" such as
 * "मैं देवनागरी में ही बोलूँगा" so that it writes Devanagari. On noise, a fan or
 * a very short word it then answers with that prompt itself - every time the
 * same sentence, which the assistant used to treat as a real question.
 *
 * The match is deliberately loose (anusvara / chandrabindu, nukta, spacing and
 * spelling variants), and the phrase is REMOVED instead of the whole transcript
 * being thrown away: "रुको। मैं देवनागरी में ही बोलूँगा" is still a hold command.
 */
const PROMPT_ECHO =
  /(?:मैं|मै|में|मे)?[\s,.।]*(?:देवनागरी|देवनगरी|देवनागिरी|devanagari)[\s,.।]*(?:में|मे|mein|me)?[\s,.।]*(?:ही|hi)?[\s,.।]*(?:बोल[ूुू][ंँ]?ग[ाी]|बोलूं|बोलुं|bolunga)?[\s,.।]*/giu;

/** Known Whisper inventions on silence / noise (never real commands for this app). */
const WHISPER_JUNK = [
  /^(?:the|you|\s)+$/i,
  /^thank(?:s| you)(?: so much)?(?: for watching| for listening)?$/i,
  /^please subscribe(?: to (?:my|the) channel)?$/i,
  /^subtitles? by .*$/i,
  /^(?:बाय|bye)(?: bye)?$/i,
  /^(?:thanks for watching|thank you for watching)$/i,
];

export interface CleanedTranscript {
  /** What to hand to the assistant ('' when junk). */
  text: string;
  /** True when nothing real was said (noise, silence, or only the server's own prompt). */
  junk: boolean;
}

const squash = (s: string) =>
  s
    .replace(/[.,!?।;:'"“”()\-–—…]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** Clean one transcript from the voice server. Pure, so it is unit tested. */
export function cleanServerTranscript(raw: string | undefined | null): CleanedTranscript {
  const original = String(raw ?? '').trim();
  if (!original) return { text: '', junk: true };

  const withoutEcho = original.replace(PROMPT_ECHO, ' ').replace(/\s+/g, ' ').trim();
  const body = squash(withoutEcho);
  if (!body) return { text: '', junk: true };
  if (WHISPER_JUNK.some(re => re.test(body))) return { text: '', junk: true };

  // A transcript that is one short word repeated again and again is a decoder loop.
  const words = body.toLowerCase().split(' ');
  if (words.length >= 4 && new Set(words).size === 1) return { text: '', junk: true };

  return { text: withoutEcho.replace(/^[\s,.।]+/, '').trim(), junk: false };
}
