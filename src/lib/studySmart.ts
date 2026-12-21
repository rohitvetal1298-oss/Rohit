import AsyncStorage from '@react-native-async-storage/async-storage';

/* ---- embeddings ---- */
const MODEL = 'models/gemini-embedding-001';
export async function embed(texts: string[], key: string, base: string, query = false, ms = 30000): Promise<number[][]> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(`${base.replace(/\/+$/, '')}/v1beta/${MODEL}:batchEmbedContents`, {
      method: 'POST', signal: ctl.signal,
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({ requests: texts.map(text => ({ model: MODEL, content: { parts: [{ text }] }, outputDimensionality: 256, taskType: query ? 'RETRIEVAL_QUERY' : 'RETRIEVAL_DOCUMENT' })) }),
    });
    if (!r.ok) throw new Error(`Embedding ${r.status}`);
    const j: any = await r.json();
    // unit length, rounded: small to store and a dot product is the cosine
    return j.embeddings.map((e: any) => {
      const n = Math.hypot(...(e.values as number[])) || 1;
      return e.values.map((v: number) => Math.round((v / n) * 1000) / 1000);
    });
  } finally { clearTimeout(t); }
}
export const cosine = (a: number[], b: number[]) => a.reduce((s, v, i) => s + v * b[i], 0);
/** Cut on paragraphs/headings; every piece carries its page marker and heading. */
export function pieces(t: string): string[] {
  const out: string[] = [];
  let buf = '', page = '', head = '';
  const flush = () => { if (buf.trim()) out.push(buf.trim()); buf = ''; };
  for (const line of t.split('\n')) {
    const p = line.match(/^\s*\[p (\d+)\]/);
    if (p) page = `[p ${p[1]}]`;
    const isHead = /^\s*#{1,4}\s/.test(line);
    for (let s = 0; s === 0 || s < line.length; s += 1000) {
      const bit = line.slice(s, s + 1000);
      if (buf.length + bit.length > 1200 || (isHead && buf.length > 300)) { flush(); buf = `${page} ${head}\n`; }
      if (!buf) buf = `${page} ${head}\n`;
      buf += bit + '\n';
    }
    if (isHead) head = line.trim();
  }
  flush();
  return out;
}

/* ---- galti notebook: 1, 7, 30 din baad dobara ---- */
interface Gap { id: string; topic: string; wrong: string; correct: string; step: number; due: number }
const KEY = 'study.gaps', DAY = 86400000, GAPS = [1, 7, 30];
let gaps: Gap[] = [];
export const gapsReady = AsyncStorage.getItem(KEY).then(v => { gaps = v ? JSON.parse(v) : []; }).catch(() => {});
const persist = () => AsyncStorage.setItem(KEY, JSON.stringify(gaps));

export async function saveGap(topic: string, wrong: string, correct: string): Promise<string> {
  await gapsReady;
  const old = gaps.find(g => g.wrong === wrong);
  if (old) Object.assign(old, { step: 0, due: Date.now() + DAY });
  else gaps.push({ id: String(Date.now()), topic, wrong, correct, step: 0, due: Date.now() + DAY });
  await persist();
  return 'Saved.';
}
export async function reviewGap(id: string, right: boolean): Promise<string> {
  await gapsReady;
  const g = gaps.find(x => x.id === id);
  if (!g) return 'Not found.';
  g.step = right ? g.step + 1 : 0;
  if (g.step >= GAPS.length) gaps = gaps.filter(x => x !== g);
  else g.due = Date.now() + GAPS[g.step] * DAY;
  await persist();
  return 'Updated.';
}
export const dueText = () => gaps.filter(g => g.due <= Date.now()).slice(0, 3)
  .map(g => `[id ${g.id}] ${g.topic}: user said "${g.wrong}"; correct: ${g.correct}`).join('\n');

export async function gapSummary() {
  await gapsReady;
  const count: Record<string, number> = {};
  for (const g of gaps) count[g.topic] = (count[g.topic] ?? 0) + 1;
  return {
    weak: Object.entries(count).sort((a, b) => b[1] - a[1]).slice(0, 5),
    // sirf topic: sahi jawab yahan dikhaya to revision sawal bekaar ho jaayega
    due: gaps.filter(g => g.due <= Date.now()).map(g => g.topic).slice(0, 10),
  };
}
