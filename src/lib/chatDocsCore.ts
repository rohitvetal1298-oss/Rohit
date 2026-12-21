/** Pure helpers for PDF attachments (no native modules, safe in tests). */
import type { ChatDoc } from '../types';

/** The block of text a model sees for the attached documents. */
export function docsToPrompt(docs: ChatDoc[] | undefined): string {
  if (!docs?.length) return '';
  return docs
    .map(
      d =>
        `\n\n[Attached PDF: ${d.name}${d.truncated ? ' — only the first part is included' : ''}]\n` +
        `${d.text}\n[End of ${d.name}]`,
    )
    .join('');
}
