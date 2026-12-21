import { toWire } from '../src/api/openai';
import { docsToPrompt } from '../src/lib/chatDocsCore';
import type { Message } from '../src/types';

const msg = (o: Partial<Message>): Message => ({ id: 'm', role: 'user', content: '', createdAt: 0, ...o });

describe('PDF attachments in chat', () => {
  it('adds the PDF text after what the user typed', () => {
    const wire = toWire([msg({ content: 'summary do', docs: [{ name: 'a.pdf', text: 'HELLO' }] })], '');
    expect(wire).toHaveLength(1);
    const c = wire[0].content as string;
    expect(c.startsWith('summary do')).toBe(true);
    expect(c).toContain('[Attached PDF: a.pdf]');
    expect(c).toContain('HELLO');
  });

  it('a PDF alone (no caption) is still sent', () => {
    const wire = toWire([msg({ docs: [{ name: 'a.pdf', text: 'X' }] })], '');
    expect(wire).toHaveLength(1);
    expect(String(wire[0].content)).toContain('X');
  });

  it('works together with images', () => {
    const wire = toWire(
      [msg({ content: 'dekho', imageDatas: ['data:image/png;base64,AA'], docs: [{ name: 'b.pdf', text: 'BODY' }] })],
      '',
    );
    const parts = wire[0].content as any[];
    expect(parts[0].text).toContain('BODY');
    expect(parts[1].type).toBe('image_url');
  });

  it('marks a cut-off document and leaves messages without docs untouched', () => {
    expect(docsToPrompt([{ name: 'big.pdf', text: 'T', truncated: true }])).toContain('only the first part');
    expect(docsToPrompt(undefined)).toBe('');
    expect(toWire([msg({ content: 'hi' })], '')[0].content).toBe('hi');
  });
});
