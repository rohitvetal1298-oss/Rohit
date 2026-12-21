/**
 * Study Mode ke subjects, UPSC paper ke hisaab se.
 *
 * Har subject ka naam "Parent: Hissa" hota hai (jaise "History: Ancient"), taaki
 * search me sirf "History" likhne par History ke saare hisse milen, aur purani
 * save ki hui "History" file bhi wahi mile.
 */
export interface StudyPaper { id: string; name: string; subjects: string[] }

export const STUDY_PAPERS: StudyPaper[] = [
  {
    id: 'GS1', name: 'GS-1: Itihas, Bhugol, Samaj',
    subjects: [
      'History: Ancient', 'History: Medieval', 'History: Modern',
      'History: Post-Independence India', 'History: World',
      'Art & Culture',
      'Geography: Physical', 'Geography: India', 'Geography: World & Human',
      'Society',
    ],
  },
  {
    id: 'GS2', name: 'GS-2: Polity, Governance, IR',
    subjects: [
      'Polity: Constitution', 'Polity: Parliament & Judiciary',
      'Governance: Schemes & Policies', 'Governance: Institutions & Transparency',
      'Social Justice', 'IR: India & World',
    ],
  },
  {
    id: 'GS3', name: 'GS-3: Economy, Environment, Sci-Tech, Security',
    subjects: [
      'Economy: Basics & Macro', 'Economy: Agriculture', 'Economy: Industry & Infrastructure',
      'Environment & Ecology', 'Science & Tech', 'Internal Security', 'Disaster Management',
    ],
  },
  { id: 'GS4', name: 'GS-4: Ethics, Integrity, Aptitude', subjects: ['Ethics: Theory & Thinkers', 'Ethics: Case Studies'] },
  { id: 'ESSAY', name: 'Essay', subjects: ['Essay'] },
  { id: 'PRE', name: 'Prelims (GS-1 + CSAT)', subjects: ['CSAT: Maths & Reasoning', 'CSAT: Comprehension'] },
  { id: 'CA', name: 'Current Affairs', subjects: ['Current Affairs: Monthly', 'Current Affairs: Yearly'] },
  { id: 'OPT', name: 'Optional Subject', subjects: ['Optional: Paper 1', 'Optional: Paper 2'] },
];

export const PYQ_STAGES = [
  'PYQ Prelims: GS Paper 1', 'PYQ Prelims: CSAT Paper 2',
  'PYQ Mains: GS-1', 'PYQ Mains: GS-2', 'PYQ Mains: GS-3', 'PYQ Mains: GS-4',
  'PYQ Mains: Essay', 'PYQ Mains: Optional',
];

export const SUBJECTS = STUDY_PAPERS.flatMap(p => p.subjects);
/** Model ke tool ke liye: poora naam ya sirf parent ("History", "Polity") dono chalte hain. */
export const SUBJECT_FILTERS = [...new Set([...SUBJECTS, ...SUBJECTS.map(s => s.split(':')[0])])];

const norm = (s: string) => s.trim().toLowerCase();
/** "History" ya "history: ancient" -> material ke subject se milana. Khaali filter = sab. */
export function subjectMatches(materialSubject: string, filter?: string): boolean {
  if (!filter?.trim()) return true;
  const m = norm(materialSubject), f = norm(filter);
  return m === f || m.startsWith(`${f}:`) || m.startsWith(`${f} `) || f.startsWith(`${m}:`);
}

/** Ek hi file dobara na judey: naam + size se pehchaan. */
export const sameFile = (a: { name: string; size?: number }, b: { name: string; size?: number }) =>
  a.name === b.name && (a.size == null || b.size == null || a.size === b.size);
