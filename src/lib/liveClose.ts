/**
 * Sovereign · Module 3 · Live voice recovery: which HTTP-like status a Gemini Live WebSocket close stands for.
 * Pure TypeScript, unit-tested. GeminiLiveSessionManager feeds the result to the shared (key, model) matrix, which rests
 * ONLY that pair (429 45 s, 503 20 s) or flags the key invalid (401/403), then opens the next healthy key and rebuilds the
 * setup (memory + CURRENT LIVE SESSION CONTINUITY) so the call goes on where it stopped.
 *
 * 0 = an ordinary network drop: retry the same key with backoff, nobody is blamed.
 */
export function classifyLiveClose(code: number | undefined, reason: string | undefined): number {
  const text = String(reason ?? '');
  if (/\b401\b|API_KEY_INVALID|API key (not valid|expired)|unauthenticated/i.test(text)) return 401;
  if (/\b403\b|permission denied|forbidden/i.test(text)) return 403;
  if (/\b429\b|RESOURCE_EXHAUSTED|quota|rate.?limit/i.test(text)) return 429;
  if (/\b503\b|\bUNAVAILABLE\b|overloaded|high demand/i.test(text)) return 503;
  switch (code) {
    case 1013: return 429;               // "try again later": Live uses it when a key / project is over its limit
    case 1008:                           // policy violation: Live sends it for quota, key and permission problems, often with no text.
    case 1011:                           // server-side error
    case 1012:                           // service restart
    case 1014: return 503;               // bad gateway
    default: return 0;                   // 1000 / 1001 / 1006 ...: network, not the key's fault
  }
}
