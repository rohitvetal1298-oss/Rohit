jest.mock('../src/lib/memory', () => ({
  loadNotes: jest.fn(),
}));
jest.mock('../src/storage/store', () => ({
  loadConversations: jest.fn(),
}));

import { loadNotes } from '../src/lib/memory';
import { loadConversations } from '../src/storage/store';
import {
  buildGeminiLiveMemoryContext,
  buildGeminiLiveSystemInstruction,
} from '../src/lib/geminiLiveContext';

describe('Gemini Live memory context', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('injects every saved note without changing note contents', async () => {
    const notes = [
      { id: '1', text: 'User studies UPSC in Hindi medium.', createdAt: 1000, updatedAt: 2000 },
      { id: '2', text: 'Keep existing AmitAI local notes intact.', createdAt: 3000, updatedAt: 4000 },
    ];
    (loadNotes as jest.Mock).mockResolvedValue(notes);
    (loadConversations as jest.Mock).mockResolvedValue([]);

    const context = await buildGeminiLiveMemoryContext();

    expect(context).toContain(notes[0].text);
    expect(context).toContain(notes[1].text);
    expect(loadNotes).toHaveBeenCalledTimes(1);
    expect(notes[0].text).toBe('User studies UPSC in Hindi medium.');
  });

  test('includes recent user and assistant messages for continuity', async () => {
    (loadNotes as jest.Mock).mockResolvedValue([]);
    (loadConversations as jest.Mock).mockResolvedValue([
      {
        id: 'chat-1',
        title: 'Voice conversation',
        createdAt: 100,
        updatedAt: 300,
        messages: [
          { id: 'm1', role: 'user', content: 'Please continue my previous voice setup.', createdAt: 100 },
          { id: 'm2', role: 'assistant', content: 'We were checking Gemini Live.', createdAt: 200 },
        ],
      },
    ]);

    const context = await buildGeminiLiveMemoryContext();
    expect(context).toContain('Please continue my previous voice setup.');
    expect(context).toContain('We were checking Gemini Live.');
  });

  test('combines the configured system instruction and memory snapshot', async () => {
    (loadNotes as jest.Mock).mockResolvedValue([
      { id: 'n1', text: 'Answer in simple Hindi.', createdAt: 1, updatedAt: 1 },
    ]);
    (loadConversations as jest.Mock).mockResolvedValue([]);

    const result = await buildGeminiLiveSystemInstruction('You are AmitAI.');
    expect(result.startsWith('You are AmitAI.')).toBe(true);
    expect(result).toContain('Answer in simple Hindi.');
  });

  test('does not fail when local stores are empty', async () => {
    (loadNotes as jest.Mock).mockResolvedValue([]);
    (loadConversations as jest.Mock).mockResolvedValue([]);
    const result = await buildGeminiLiveMemoryContext();
    expect(result).toContain('No saved notes are currently present.');
    expect(result).toContain('CONTINUITY RULES');
  });
});
