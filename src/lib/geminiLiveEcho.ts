/** Pure helpers for spotting Gemini Live hearing its own voice. */

/** Echo comparison that understands Devanagari (the shared barge helper is Latin-only). */
function echoWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\u0900-\u097f\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

/** True when `heard` is mostly the tail of what the assistant itself just said. */
export function looksLikeOwnVoice(heard: string, spoken: string): boolean {
  const heardWords = echoWords(heard);
  if (heardWords.length < 2) return false;
  const tail = new Set(echoWords(spoken).slice(-40));
  if (!tail.size) return false;
  let hit = 0;
  for (const w of heardWords) if (tail.has(w)) hit++;
  return hit / heardWords.length >= 0.7;
}
