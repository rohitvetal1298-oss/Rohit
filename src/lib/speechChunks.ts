/**
 * Convert streamed model deltas into speech-sized sentence chunks.
 *
 * `first` is true until the first chunk of an answer has been taken. The first
 * chunk decides how long the user waits in silence, so it is released earlier:
 * at a comma/clause break after ~20 characters, or after ~70 characters at a
 * word boundary. Later chunks keep the calmer sentence-sized rule.
 */
export function takeSpeechChunks(
  buffer: string,
  flush = false,
  first = false,
): { chunks: string[]; rest: string } {
  const chunks: string[] = [];
  let rest = buffer;
  let isFirst = first;

  while (rest.trim()) {
    // Prefer complete sentence boundaries whenever they are available.
    const sentence = /[.!?।\n]+(?:\s+|$)/u.exec(rest);
    if (sentence && sentence.index + sentence[0].length >= (isFirst ? 5 : 12)) {
      const end = sentence.index + sentence[0].length;
      chunks.push(rest.slice(0, end).trim());
      rest = rest.slice(end);
      isFirst = false;
      continue;
    }

    if (isFirst) {
      const clause = /[,;:—–]\s+/u.exec(rest);
      if (clause && clause.index + clause[0].length >= 12) {
        const end = clause.index + clause[0].length;
        chunks.push(rest.slice(0, end).trim());
        rest = rest.slice(end);
        isFirst = false;
        continue;
      }
      // First words must reach the speaker fast: do not wait for punctuation.
      if (rest.length >= 34) {
        const cut = rest.lastIndexOf(' ', 34);
        if (cut >= 18) {
          chunks.push(rest.slice(0, cut).trim());
          rest = rest.slice(cut);
          isFirst = false;
          continue;
        }
      }
    }

    // Some providers stream long text without punctuation. Release a
    // word-aligned chunk at 160 chars instead of waiting for 260 chars.
    if (rest.length >= 160) {
      let cut = rest.lastIndexOf(' ', 160);
      // Avoid tiny fragments when the text contains a long unbroken token.
      if (cut < 80) cut = Math.min(160, rest.length);
      chunks.push(rest.slice(0, cut).trim());
      rest = rest.slice(cut);
      isFirst = false;
      continue;
    }
    break;
  }

  if (flush && rest.trim()) {
    chunks.push(rest.trim());
    rest = '';
  }
  return { chunks: chunks.filter(Boolean), rest };
}
