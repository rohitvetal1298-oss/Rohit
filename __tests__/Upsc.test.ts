import { buildUpscPrompt, upscNoteTitle, UPSC_MAINS, UPSC_PRELIMS } from '../src/lib/upscCore';

describe('UPSC persona', () => {
  const prompt = buildUpscPrompt();

  it('covers every stage and paper', () => {
    expect(UPSC_PRELIMS).toHaveLength(2);
    expect(UPSC_MAINS.map(p => p.id)).toEqual(['essay', 'gs1', 'gs2', 'gs3', 'gs4']);
    for (const p of [...UPSC_PRELIMS, ...UPSC_MAINS]) expect(prompt).toContain(p.name);
    expect(prompt).toContain('275 अंक');
    expect(prompt).toContain('2025 अंक');
  });

  it('has no Latin letters, so the permanent Devanagari-only rule is not broken', () => {
    expect(prompt.match(/[A-Za-z]/g)).toBeNull();
  });

  it('builds safe note titles', () => {
    expect(upscNoteTitle('2026-12-12T10:00:00Z', 'रेपो/दर: क्या?', 'सामान्य अध्ययन तीन')).toBe(
      '2026-12-12 रेपो दर क्या सामान्य अध्ययन तीन',
    );
  });
});
