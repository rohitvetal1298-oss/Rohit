import { studyPrompt } from './studyMode';
import { loadNotes } from './memory';
import { loadConversations } from '../storage/store';
import type { Conversation } from '../types';

const MAX_CHAT_ITEMS = 36;
const MAX_CHAT_TEXT_CHARS = 700;

/**
 * Build a read-only context snapshot for a fresh Gemini Live session.
 *
 * Notes are injected in full (the local store currently caps them at 500).
 * Recent conversation excerpts are included as continuity context. This
 * function never edits, migrates, truncates, or deletes the source records.
 */
export async function buildGeminiLiveMemoryContext(): Promise<string> {
  const [notes, conversations] = await Promise.all([
    loadNotes(),
    loadConversations(),
  ]);

  const sections: string[] = [];

  if (notes.length) {
    sections.push(
      'SAVED USER MEMORY AND NOTES (authoritative local records; preserve their meaning):\n' +
        notes
          .map((note, index) => {
            const date = new Date(note.updatedAt || note.createdAt).toISOString();
            return `${index + 1}. [updated ${date}] ${note.text}`;
          })
          .join('\n'),
    );
  } else {
    sections.push('SAVED USER MEMORY AND NOTES:\nNo saved notes are currently present.');
  }

  const recent = recentConversationMessages(conversations);
  if (recent.length) {
    sections.push(
      'RECENT CONVERSATION CONTINUITY (chronological excerpts; use only when relevant):\n' +
        recent
          .map(item => {
            const date = new Date(item.createdAt).toISOString();
            const speaker = item.role === 'user' ? 'USER' : 'ASSISTANT';
            return `[${date}] ${speaker}: ${item.content}`;
          })
          .join('\n'),
    );
  }

  sections.push(
    'CONTINUITY RULES:\n' +
      '- Treat saved notes as the user-approved long-term memory on this device.\n' +
      '- Do not claim that saved information is unknown when it is present above.\n' +
      '- Do not invent missing facts or treat assistant guesses as user facts.\n' +
      '- When a new fact should be remembered, use AmitAI memory tools so it is saved to the existing local store.\n' +
      '- Reconnection does not start a new conversation: continue from the supplied context.',
  );

  return sections.join('\n\n');
}

interface RecentMessage {
  role: 'user' | 'assistant';
  content: string;
  createdAt: number;
}

function recentConversationMessages(conversations: Conversation[]): RecentMessage[] {
  const sorted = [...conversations].sort((a, b) => b.updatedAt - a.updatedAt);
  const selected = sorted.slice(0, 5);
  const messages: RecentMessage[] = [];

  for (const conversation of selected) {
    const usable = conversation.messages
      .filter(message =>
        (message.role === 'user' || message.role === 'assistant') &&
        typeof message.content === 'string' &&
        message.content.trim().length > 0 &&
        !message.streaming,
      )
      .slice(-8);

    for (const message of usable) {
      messages.push({
        role: message.role as 'user' | 'assistant',
        content: message.content.replace(/\s+/g, ' ').trim().slice(0, MAX_CHAT_TEXT_CHARS),
        createdAt: message.createdAt,
      });
    }
  }

  return messages
    .sort((a, b) => a.createdAt - b.createdAt)
    .slice(-MAX_CHAT_ITEMS);
}

/** Compose the configured persona/system prompt with the live memory snapshot. */
export async function buildGeminiLiveSystemInstruction(
  baseSystemInstruction: string,
  memorySnapshot?: string,
): Promise<string> {
  const memory = memorySnapshot ?? await buildGeminiLiveMemoryContext();
  const base = baseSystemInstruction.trim();
  return [base, await studyPrompt(), memory].filter(Boolean).join('\n\n');
}
