import { STUDY_PAPERS, SUBJECTS, SUBJECT_FILTERS, PYQ_STAGES, subjectMatches, sameFile } from '../src/lib/studySubjects';

describe('study subjects (UPSC paper wise)', () => {
  it('history is split into its own parts', () => {
    const h = SUBJECTS.filter(s => s.startsWith('History'));
    expect(h).toEqual(expect.arrayContaining(['History: Ancient', 'History: Medieval', 'History: Modern', 'History: World', 'History: Post-Independence India']));
  });
  it('governance is separate from polity', () => {
    expect(SUBJECTS.some(s => s.startsWith('Governance'))).toBe(true);
    expect(SUBJECTS.some(s => s.startsWith('Polity'))).toBe(true);
  });
  it('subjects are unique and every paper has some', () => {
    expect(new Set(SUBJECTS).size).toBe(SUBJECTS.length);
    STUDY_PAPERS.forEach(p => expect(p.subjects.length).toBeGreaterThan(0));
    expect(SUBJECT_FILTERS).toEqual(expect.arrayContaining(['History', 'Polity', 'Governance']));
  });
  it('parent filter matches all its parts and legacy saves', () => {
    expect(subjectMatches('History: Ancient', 'History')).toBe(true);
    expect(subjectMatches('History', 'History')).toBe(true); // old save
    expect(subjectMatches('History', 'History: Ancient')).toBe(true); // old save still found
    expect(subjectMatches('History: Modern', 'History: Ancient')).toBe(false);
    expect(subjectMatches('Polity: Constitution', 'History')).toBe(false);
    expect(subjectMatches('Economy: Agriculture', undefined)).toBe(true);
  });
  it('pyq stage filter works by parent too', () => {
    expect(PYQ_STAGES.length).toBeGreaterThan(4);
    expect(subjectMatches('PYQ Mains: GS-2', 'PYQ Mains')).toBe(true);
    expect(subjectMatches('PYQ Prelims: GS Paper 1', 'PYQ Mains')).toBe(false);
  });
  it('same file is recognised by name and size', () => {
    expect(sameFile({ name: 'a.pdf', size: 5 }, { name: 'a.pdf', size: 5 })).toBe(true);
    expect(sameFile({ name: 'a.pdf', size: 5 }, { name: 'a.pdf', size: 6 })).toBe(false);
    expect(sameFile({ name: 'a.pdf' }, { name: 'a.pdf', size: 6 })).toBe(true);
  });
});
