/**
 * The web agent's editable free-tier Gemini model ladder (Settings → Web access). Top line = tried first.
 * Nothing here is a promise that a model is available: Google renames and retires free models, so the list is plain
 * text the user can edit, and a model that answers 404 is rested automatically and skipped.
 */
export const DEFAULT_MODEL_LADDER: string[] = ['gemini-3.5-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'];
export const DEFAULT_MODEL_LADDER_TEXT = DEFAULT_MODEL_LADDER.join('\n');

const MAX_MODELS = 6;

/** "gemini-2.5-flash\nmodels/gemini-2.0-flash, bad name!" → ordered, de-duplicated, valid model ids (max 6). Empty → defaults. */
export function parseModelLadder(text: string | undefined | null): string[] {
  const seen = new Set<string>();
  for (const part of String(text ?? '').split(/[\n,;]+/)) {
    const m = part.trim().replace(/^models\//i, '').toLowerCase();
    if (m && /^[a-z0-9._-]+$/.test(m)) seen.add(m);
    if (seen.size >= MAX_MODELS) break;
  }
  return seen.size ? [...seen] : [...DEFAULT_MODEL_LADDER];
}
