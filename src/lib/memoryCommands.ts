/**
 * Deterministic memory commands.
 *
 * Some providers (the local AmitAI Bridge among them) do not forward tool
 * definitions, so `remember …` never reaches the model's `remember` tool.
 * These two phrasings are handled locally instead: same note store, same
 * Memory tab, no network required. Everything else still goes to the model.
 */

export type MemoryCommand =
  | { kind: 'remember'; text: string }
  | { kind: 'recall' };

const REMEMBER =
  /^(?:please\s+|pls\s+)?remember\s+(?:that\s+)?(.{3,})$/i;
const REMEMBER_HINDI =
  /^(?:(?:इसे|यह)\s+)?(?:याद\s+रखो|याद\s+रखना|ध्यान\s+रखो|ध्यान\s+रखना)(?:\s+कि)?\s+(.{3,})$/u;
const REMEMBER_ROMAN_HINDI =
  /^(?:please\s+)?(?:yaad\s+rakho|yaad\s+rakhna|dhyan\s+rakho|dhyaan\s+rakhna)(?:\s+ki)?\s+(.{3,})$/i;

// "remember when we…" is a question about the past, not a request to store.
const NOT_A_COMMAND = /^remember\s+(?:when|how|the\s+time|that\s+time)\b/i;

const RECALL =
  /^(?:what\s+do\s+you\s+(?:know|remember)\s+about\s+me|what(?:'s|\s+is)?\s+in\s+(?:your\s+)?memory|list\s+(?:your\s+)?(?:notes|memories)|show\s+(?:your\s+)?memory|आपको\s+मेरे\s+बारे\s+में\s+क्या\s+याद\s+है|मेरी\s+(?:यादें|मेमोरी)\s+(?:बताओ|दिखाओ)|मेमोरी\s+दिखाओ|यादें\s+बताओ)\s*\??$/iu;

export function parseMemoryCommand(raw: string): MemoryCommand | null {
  const text = raw.replace(/\s+/g, ' ').trim();
  if (!text) return null;

  if (RECALL.test(text)) return { kind: 'recall' };

  if (NOT_A_COMMAND.test(text)) return null;

  const m = text.match(REMEMBER) || text.match(REMEMBER_HINDI) || text.match(REMEMBER_ROMAN_HINDI);
  if (m) {
    const note = m[1].trim().replace(/[.!]+$/, '');
    if (note.length >= 3) return { kind: 'remember', text: note };
  }
  return null;
}
