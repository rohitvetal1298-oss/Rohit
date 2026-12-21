import AsyncStorage from '@react-native-async-storage/async-storage';
import { embed, cosine, pieces, saveGap, reviewGap, dueText, gapsReady } from './studySmart';
import type { ExecuteResult, ToolDef } from '../api/openai';
import type { Settings } from '../types';
import { UPSC_MAINS } from './upscCore';
import { UPSC_PRELIMS } from './upscPrelims';
import { openDocument } from './docsum/chunker';
import { generate, nativeBaseFrom } from './docsum/geminiNative';
import { MAX_STUDY_FILE_BYTES, pickDocuments, readFileBytes, summaryKeys, type PickedDoc } from './docsum/runtime';
import { PYQ_STAGES, SUBJECTS, SUBJECT_FILTERS, sameFile, subjectMatches } from './studySubjects';

export { SUBJECTS, PYQ_STAGES };
/**
 * parts = how many pieces the file was cut into. have = which pieces are already saved
 * (missing on older saves: then every piece is there). Uploading the same file again
 * carries on from the missing pieces instead of starting over.
 */
export interface Material { id: string; subject: string; kind: 'book' | 'notes' | 'pyq'; name: string; parts: number; partial?: boolean; size?: number; have?: number[] }

const ON = 'study.on', LIST = 'study.materials', part = (id: string, i: number) => `study.m.${id}.${i}`;
let on = false;
const ready = AsyncStorage.getItem(ON).then(v => { on = v === '1'; }).catch(() => {});
export const studyModeOn = () => on;
export async function setStudyMode(v: boolean) { await ready; on = v; await AsyncStorage.setItem(ON, v ? '1' : '0'); }

const RULES = `STUDY MODE (UPSC) is ON. You are the user's warm study buddy; talk in their Hindi/Hinglish.
- Teach like a story: a hook, characters or cause-and-effect, a real example, then 2-3 exam points and one check question. Keep spoken turns short (4-6 sentences), then continue if they want.
- Use search_study_material first (their own books and notes). Use web_search for current facts or when the material has nothing. Say which source you used (book name/page or website). Never invent a citation.
- When the user explains or claims something, check EVERY point. If any point is wrong, say first and plainly "यह गलत है", quote that point, give the correct fact and why, then say which points were right. Never agree just to be nice. If unsure, say so and check before judging.
- Use upsc_syllabus to link the topic to its paper.
- Whenever a new topic comes up, call search_pyq and tell whether it was asked before (Prelims/Mains, year), then ask one of those questions. If none is uploaded, web_search for it and name the site. Never invent a question or a year.
- Cite books with the page from the [p N] marker (PDF page number).
- Every time you correct a wrong point, also call save_study_gap (no need to announce it).
- Due revision items listed below: at a natural moment ask one as a fresh question without revealing the answer, then call review_study_gap.`;
const rules = () => { const d = dueText(); return d ? `${RULES}\nDUE REVISION:\n${d}` : RULES; };
export async function studyPrompt(): Promise<string> { await ready; await gapsReady; return on ? rules() : ''; }

export async function listMaterials(): Promise<Material[]> {
  try { return JSON.parse((await AsyncStorage.getItem(LIST)) || '[]'); } catch { return []; }
}
const cache = new Map<string, string>();
export async function removeMaterial(id: string) {
  const all = await listMaterials();
  const m = all.find(x => x.id === id);
  await AsyncStorage.setItem(LIST, JSON.stringify(all.filter(x => x.id !== id)));
  for (let i = 0; m && i < m.parts; i++) { cache.delete(part(id, i)); vectors.delete(vec(id, i)); await AsyncStorage.removeItem(vec(id, i)); await AsyncStorage.removeItem(part(id, i)); }
}

export interface AddReport { added: string[]; resumed: string[]; skipped: string[]; failed: string[] }

let listLock: Promise<unknown> = Promise.resolve();
/** Material list is read-modify-write; run the writes one at a time so parallel pieces cannot overwrite each other. */
const saveMaterial = (m: Material) => (listLock = listLock.then(async () =>
  AsyncStorage.setItem(LIST, JSON.stringify([...(await listMaterials()).filter(x => x.id !== m.id), m])))).catch(() => {});

let idSeq = 0;
const newId = () => `${Date.now()}${(idSeq++ % 1000).toString().padStart(3, '0')}`;
const isDone = (m: Material) => !m.partial && (m.have ? m.have.length >= m.parts : true);

/** Pick one or many files and turn each into searchable text once; later searches are local and fast. */
export async function addMaterial(settings: Settings, subject: string, kind: Material['kind'], progress: (s: string) => void): Promise<AddReport> {
  const report: AddReport = { added: [], resumed: [], skipped: [], failed: [] };
  const key = summaryKeys(settings);
  if (!key.length) throw new Error('Gemini API key chahiye (Settings › Provider).');
  const files = await pickDocuments(true, false);
  for (const file of files) {
    try {
      const old = (await listMaterials()).find(x => x.subject === subject && x.kind === kind && sameFile(x, { name: file.name, size: file.size }));
      if (old && isDone(old)) { report.skipped.push(file.name); continue; }
      await ingest(settings, key, subject, kind, file, old, progress);
      (old ? report.resumed : report.added).push(file.name);
    } catch (e: any) {
      report.failed.push(`${file.name}: ${String(e?.message ?? e)}`);
    }
  }
  return report;
}

export async function ingest(settings: Settings, key: string[], subject: string, kind: Material['kind'], file: PickedDoc, old: Material | undefined, progress: (s: string) => void) {
  progress(`${file.name}: file padh raha hoon…`);
  const doc = await openDocument(await readFileBytes(file.uri, MAX_STUDY_FILE_BYTES), file.name, { mime: file.mime, pagesPerChunk: 10 });
  const total = doc.chunks.length;
  const m: Material = old && old.parts === total
    ? { ...old, partial: true }
    : { id: newId(), subject, kind, name: file.name, size: file.size, parts: total, partial: true, have: [] };
  if (old && old.parts !== total) await removeMaterial(old.id); // same name but a different cut: start clean
  const have = new Set<number>(m.have ?? (old ? Array.from({ length: old.parts }, (_, i) => i) : []));
  m.have = [...have];
  await saveMaterial(m);

  const todo = doc.chunks.filter(c => !have.has(c.index));
  let next = 0, doneNow = have.size, failure: unknown = null;
  const worker = async (w: number) => {
    while (!failure) {
      const c = todo[next++];
      if (!c) return;
      try {
        const text = await transcribe(settings, key, w, doc, c, kind);
        const labelled = `[${c.label}]\n${text}`;
        await AsyncStorage.setItem(part(m.id, c.index), labelled);
        await indexPart(settings, m.id, c.index, labelled);
        have.add(c.index); m.have = [...have]; m.partial = have.size < total;
        await saveMaterial(m);
        progress(`${file.name}: ${++doneNow}/${total}`);
      } catch (e) { failure = failure ?? e; }
    }
  };
  // a few pieces at once, one key each, so a big book does not take hours
  await Promise.all(Array.from({ length: Math.max(1, Math.min(key.length, 3)) }, (_, w) => worker(w)));
  if (failure) throw failure; // what is saved so far stays; uploading the same file again continues
}

async function transcribe(settings: Settings, key: string[], w: number, doc: Awaited<ReturnType<typeof openDocument>>, c: any, kind: Material['kind']): Promise<string> {
  const parts = await doc.payload(c);
  const direct = parts.every((p: any) => typeof p.text === 'string') ? parts.map((p: any) => p.text).join('\n') : '';
  if (direct) return direct;
  let last: unknown;
  // overnight runs hit per-minute limits: wait and try again instead of giving up
  const WAIT = [0, 15, 45, 90, 180, 300];
  for (let a = 0; a < WAIT.length; a++) {
    if (WAIT[a]) await new Promise(r => setTimeout(r, WAIT[a] * 1000));
    try {
      const r = await generate({ key: key[(w + a) % key.length], model: settings.model, baseUrl: nativeBaseFrom(settings.baseUrl), maxOutputTokens: 16000, parts: [...parts, { text: `Transcribe all text faithfully, no commentary. Begin each page with its own line [p N]; the first page here is N=${c.start}. Mark headings with #.` + (kind === 'pyq' ? ' These are past exam questions: start each question with its exam year in brackets, taken only from the document (write [year ?] if not shown), and keep options with their question.' : '') }] });
      if (!r.text) throw new Error(r.blocked || 'Khali jawab');
      return r.text;
    } catch (e) { last = e; }
  }
  throw last;
}

const vec = (id: string, i: number) => `study.v2.${id}.${i}`;
const vectors = new Map<string, number[][]>();
async function loadVectors(k: string) {
  const v = vectors.get(k) ?? JSON.parse((await AsyncStorage.getItem(k)) || '[]');
  vectors.set(k, v);
  return v as number[][];
}
/** A failure only leaves this part on keyword search; it is retried when the drawer opens. */
async function indexPart(settings: Settings, id: string, i: number, text: string) {
  try {
    const all = pieces(text), out: number[][] = [], keys = summaryKeys(settings);
    for (let s = 0; s < all.length; s += 50) out.push(...await embed(all.slice(s, s + 50), keys[(i + s / 50) % keys.length], nativeBaseFrom(settings.baseUrl)));
    await AsyncStorage.setItem(vec(id, i), JSON.stringify(out));
    vectors.set(vec(id, i), out);
  } catch {}
}
export async function indexMissing(settings: Settings) {
  for (const m of await listMaterials())
    for (let i = 0; i < m.parts; i++)
      if (!(await loadVectors(vec(m.id, i))).length) await indexPart(settings, m.id, i, (await AsyncStorage.getItem(part(m.id, i))) ?? '');
}

async function search(settings: Settings, query: string, subject?: string, pyq = false): Promise<string> {
  const key = summaryKeys(settings)[0];
  // short timeout so a slow network never stalls a live answer
  const q = key ? await embed([query], key, nativeBaseFrom(settings.baseUrl), true, 2500).then(r => r[0], () => null) : null;
  const words = query.toLowerCase().split(/[^\p{L}\p{M}\p{N}]+/u).filter(w => w.length > 2);
  const hits: { score: number; text: string }[] = [];
  for (const m of await listMaterials()) {
    if ((m.kind === 'pyq') !== pyq || !subjectMatches(m.subject, subject)) continue;
    for (let i = 0; i < m.parts; i++) {
      const k = part(m.id, i);
      const t = cache.get(k) ?? (await AsyncStorage.getItem(k)) ?? '';
      cache.set(k, t);
      const label = t.slice(0, t.indexOf('\n'));
      const vs = q ? await loadVectors(vec(m.id, i)) : [];
      for (const [p, text] of pieces(t).entries()) {
        const low = text.toLowerCase();
        const score = words.reduce((n, w) => n + (low.includes(w) ? 1 : 0), 0);
        const sim = q && vs[p] ? cosine(q, vs[p]) : 0;
        if (score || sim > 0.55) hits.push({ score: sim + (0.3 * score) / (words.length || 1) + (m.kind === 'book' ? 0.05 : 0), text: `${m.name} ${label} (${m.kind})\n${text}` });
      }
    }
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, pyq ? 5 : 3).map(h => h.text).join('\n---\n')
    || (pyq ? 'Uploaded PYQ me is topic ka sawal nahi mila.' : 'Uploaded material me nahi mila (books English me hon to English keywords se dobara dhoondo, warna web_search).');
}

const def = (name: string, description: string, properties: object, required: string[]): ToolDef =>
  ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } }) as ToolDef;
const str = { type: 'string' };
const GAP_DEFS = [
  def('search_pyq', 'Find previous years\' UPSC questions on a topic from the uploaded papers. Use keywords in the paper\'s language.', { query: str, stage: { type: 'string', enum: [...PYQ_STAGES, 'PYQ Prelims', 'PYQ Mains'] } }, ['query']),
  def('save_study_gap', 'Remember a point the user got wrong, for revision.', { topic: str, wrong: str, correct: str }, ['topic', 'wrong', 'correct']),
  def('review_study_gap', 'Record the answer to a due revision question.', { id: str, right: { type: 'boolean' } }, ['id', 'right']),
];
export const STUDY_MODE_TOOL_DEFS: ToolDef[] = [
  def('set_study_mode', 'Turn study mode on or off when the user asks ("study mode chalu karo").', { on: { type: 'boolean' } }, ['on']),
  def('search_study_material', "Search the user's uploaded UPSC books and notes. Use keywords in the book's language.", { query: str, subject: { type: 'string', enum: SUBJECT_FILTERS, description: 'Optional. Full name like "History: Ancient" or just the parent like "History" / "Polity" / "Governance".' } }, ['query']),
  def('upsc_syllabus', 'UPSC Prelims and Mains syllabus lines. Optional paper or keyword filter, e.g. "GS2".', { filter: str }, []),
  ...GAP_DEFS,
];
export const STUDY_MODE_NAMES = new Set(STUDY_MODE_TOOL_DEFS.map(t => t.function.name));
export async function executeStudyModeTool(name: string, args: any, settings: Settings): Promise<ExecuteResult> {
  if (name === 'set_study_mode') {
    await setStudyMode(!!args?.on);
    return { content: on ? rules() : 'Study mode OFF. Ignore the study mode rules.' };
  }
  if (name === 'search_study_material') return { content: await search(settings, String(args?.query ?? ''), args?.subject) };
  if (name === 'search_pyq') return { content: await search(settings, String(args?.query ?? ''), args?.stage, true) };
  if (name === 'save_study_gap') return { content: await saveGap(String(args?.topic ?? ''), String(args?.wrong ?? ''), String(args?.correct ?? '')) };
  if (name === 'review_study_gap') return { content: await reviewGap(String(args?.id ?? ''), !!args?.right) };
  const f = String(args?.filter ?? '').toLowerCase();
  const out = [...UPSC_PRELIMS, ...UPSC_MAINS].map(p => `${p.name}\n${p.topics.filter(t => !f || `${p.id} ${p.name} ${t}`.toLowerCase().includes(f)).map(t => `- ${t}`).join('\n')}`);
  return { content: out.filter(s => s.includes('\n- ')).join('\n\n') || 'Koi line match nahi hui.' };
}
export const studyRules = () => (on ? rules() : '');
