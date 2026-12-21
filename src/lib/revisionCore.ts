/**
 * Spaced revision (1, 7, 30 din) aur "गलती की कॉपी": shuddh hissa, bina network ke.
 *
 * Do tarah ke item:
 *  - topic: jo vishay aapne padha; model usse 1 se 3 flashcard/sawal banata hai
 *  - mistake: jo MCQ galat hua; wahi sawal dohraya jata hai aur copy me jama hota hai
 * Har item ke teen padav hain (1, 7, 30 din baad). Har padav Google Tasks (ya Calendar) me
 * us din ki entry banta hai, jisme sawal hota hai aur jawab neeche alag.
 */

export const REVISION_DAYS = [1, 7, 30] as const;
export const NOTEBOOK_TITLE = 'गलती की कॉपी';

export interface Card {
  q: string;
  a: string;
}

export interface Step {
  day: number;
  /** YYYY-MM-DD */
  due: string;
  /** Google Tasks / Calendar ki entry ki id, banne ke baad */
  task?: string;
  event?: string;
}

export interface Mistake {
  question: string;
  options: string[];
  yours?: string;
  correct: string;
  why?: string;
  /** kitni baar galat hua */
  times: number;
  last: string;
}

export interface RevItem {
  id: string;
  kind: 'topic' | 'mistake';
  title: string;
  paper?: string;
  created: string;
  cards: Card[];
  mistake?: Mistake;
  steps: Step[];
}

const pad = (n: number) => String(n).padStart(2, '0');

export function addDays(date: string, n: number): string {
  const [y, m, d] = date.split('-').map(Number);
  const t = new Date(y, m - 1, d + n);
  return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`;
}

export const planSteps = (created: string): Step[] => REVISION_DAYS.map(day => ({ day, due: addDays(created, day) }));

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const clean = (s: unknown) => String(s ?? '').replace(/\s+/g, ' ').trim();

export const normQ = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export function newId(now: number, rnd: number = Math.random()): string {
  return `r${now.toString(36)}${Math.floor(rnd * 1e6).toString(36)}`;
}

/* --------------------------------- banana --------------------------------- */

export function buildTopic(a: { title: string; paper?: string; cards: Card[]; now: number; created: string; rnd?: number }): RevItem {
  const title = clean(a.title);
  if (!title) throw new Error('विषय का नाम चाहिए');
  const cards = (a.cards ?? [])
    .map(c => ({ q: clean(c?.q), a: clean(c?.a) }))
    .filter(c => c.q && c.a)
    .slice(0, 3);
  if (!cards.length) throw new Error('कम से कम एक सवाल और उसका जवाब चाहिए');
  return { id: newId(a.now, a.rnd), kind: 'topic', title, paper: clean(a.paper) || undefined, created: a.created, cards, steps: planSteps(a.created) };
}

const LABELS = ['(a)', '(b)', '(c)', '(d)', '(e)', '(f)'];

/** Vikalp me pehle se (a)/(अ)/1. jaisa label ho to wahi rahe, warna (a) (b) lagao. */
export function labelOptions(options: string[]): string[] {
  const has = options.every(o => /^\s*(\(?[a-dA-D1-4अआइई]\)|[a-dA-D1-4][.)])\s*/.test(o));
  return has ? options.map(o => o.trim()) : options.map((o, i) => `${LABELS[i]} ${o.trim()}`);
}

export function mcqText(m: Pick<Mistake, 'question' | 'options'>): string {
  return [m.question, ...labelOptions(m.options)].join('\n');
}

export function buildMistake(a: {
  question: string;
  options: string[];
  yours?: string;
  correct: string;
  why?: string;
  paper?: string;
  topic?: string;
  now: number;
  created: string;
  rnd?: number;
}): RevItem {
  const question = clean(a.question);
  const options = (a.options ?? []).map(clean).filter(Boolean).slice(0, 6);
  const correct = clean(a.correct);
  if (!question) throw new Error('सवाल चाहिए');
  if (options.length < 2) throw new Error('कम से कम दो विकल्प चाहिए');
  if (!correct) throw new Error('सही उत्तर चाहिए');
  const why = clean(a.why) || undefined;
  const m: Mistake = { question, options, yours: clean(a.yours) || undefined, correct, why, times: 1, last: a.created };
  return {
    id: newId(a.now, a.rnd),
    kind: 'mistake',
    title: clean(a.topic) || clip(question, 50),
    paper: clean(a.paper) || undefined,
    created: a.created,
    cards: [{ q: mcqText(m), a: why ? `${correct}\n${why}` : correct }],
    mistake: m,
    steps: planSteps(a.created),
  };
}

/** Wahi sawal pehle se copy me ho to uska index. */
export function findMistake(items: RevItem[], question: string): number {
  const k = normQ(question);
  return k ? items.findIndex(i => i.kind === 'mistake' && normQ(i.mistake!.question) === k) : -1;
}

/** Wahi sawal phir galat hua: ginti badhao aur 1/7/30 ka chakra aaj se dobara. */
export function restartMistake(old: RevItem, fresh: RevItem): RevItem {
  return {
    ...old,
    mistake: { ...fresh.mistake!, times: (old.mistake?.times ?? 1) + 1 },
    paper: fresh.paper ?? old.paper,
    cards: fresh.cards,
    steps: fresh.steps,
    created: fresh.created,
  };
}

/* ----------------------------- Tasks / Calendar ---------------------------- */

const when = (day: number) => `${day} दिन बाद`;

export function cardFor(item: RevItem, stepIndex: number): Card {
  return item.cards[Math.min(stepIndex, item.cards.length - 1)];
}

export function entryTitle(item: RevItem, step: Step): string {
  return `🔁 ${when(step.day)} दोहराओ: ${clip(item.title, 60)}`;
}

/** Entry ka paath: pehle sawal, phir alag line ke baad jawab, taaki pehle khud soche. */
export function entryText(item: RevItem, stepIndex: number): string {
  const c = cardFor(item, stepIndex);
  const step = item.steps[stepIndex];
  const head = [
    item.kind === 'mistake' ? 'पहले गलत हुआ सवाल, फिर से हल करो:' : 'फ्लैशकार्ड, पहले खुद बोलकर बताओ:',
    '',
    c.q,
  ];
  const tail = ['', '· · · जवाब नीचे, पहले सोचो · · ·', '', `उत्तर: ${c.a}`];
  const meta = [item.paper ? `पेपर: ${item.paper}` : '', `दोहराव ${step.day} दिन वाला, बनाया ${item.created}`].filter(Boolean).join(' · ');
  return [...head, ...tail, '', meta].join('\n');
}

/** Calendar ke liye subah 7:30 se 15 minute, local utc-offset ke saath. */
export function eventTimes(due: string, tzOffsetMin: number): { start: string; end: string } {
  const sign = tzOffsetMin <= 0 ? '+' : '-';
  const abs = Math.abs(tzOffsetMin);
  const off = `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
  return { start: `${due}T07:30:00${off}`, end: `${due}T07:45:00${off}` };
}

/* ---------------------------------- roz ----------------------------------- */

export interface DueNow {
  item: RevItem;
  stepIndex: number;
  card: Card;
}

export function dueOn(items: RevItem[], date: string): DueNow[] {
  const out: DueNow[] = [];
  for (const item of items) {
    item.steps.forEach((s, i) => {
      if (s.due === date) out.push({ item, stepIndex: i, card: cardFor(item, i) });
    });
  }
  return out;
}

/** Aane wale `days` din me kitne padav (aaj shamil). */
export function upcoming(items: RevItem[], from: string, days: number): number {
  const end = addDays(from, days);
  let n = 0;
  for (const i of items) for (const s of i.steps) if (s.due >= from && s.due <= end) n++;
  return n;
}

export function dueSummary(due: DueNow[]): string {
  if (!due.length) return 'आज कोई दोहराव बाक़ी नहीं।';
  const lines = due.slice(0, 4).map(d => `• ${clip(d.item.title, 40)} (${when(d.item.steps[d.stepIndex].day)})`);
  return `आज दोहराने हैं ${due.length}: ${lines.join(' ')}${due.length > 4 ? ` और ${due.length - 4}` : ''}`;
}

/* ------------------------------ गलती की कॉपी ------------------------------ */

export function renderNotebook(items: RevItem[], today: string): string {
  const ms = items.filter(i => i.kind === 'mistake' && i.mistake);
  const out: string[] = [`${NOTEBOOK_TITLE}`, `अपडेट: ${today} · कुल ${ms.length} प्रश्न`, ''];
  if (!ms.length) {
    out.push('अभी कोई गलत प्रश्न जमा नहीं हुआ।');
    return out.join('\n');
  }
  const groups = new Map<string, RevItem[]>();
  for (const i of [...ms].sort((a, b) => (b.mistake!.last > a.mistake!.last ? 1 : -1))) {
    const k = i.paper || 'अन्य';
    groups.set(k, [...(groups.get(k) ?? []), i]);
  }
  for (const [paper, list] of groups) {
    out.push(`== ${paper} (${list.length}) ==`, '');
    list.forEach((i, n) => {
      const m = i.mistake!;
      out.push(`${n + 1}. ${m.question}`);
      for (const o of labelOptions(m.options)) out.push(`   ${o}`);
      if (m.yours) out.push(`   आपका उत्तर: ${m.yours}`);
      out.push(`   सही उत्तर: ${m.correct}`);
      if (m.why) out.push(`   क्यों: ${m.why}`);
      out.push(`   ${m.times > 1 ? `${m.times} बार गलत · ` : ''}आख़िरी बार ${m.last} · दोहराव: ${i.steps.map(s => s.due).join(', ')}`);
      out.push('');
    });
  }
  return out.join('\n').trimEnd();
}

/** Naye se purane, paper ya shabd se chhanta hua. */
export function filterMistakes(items: RevItem[], o: { paper?: string; query?: string; max?: number } = {}): RevItem[] {
  const q = normQ(o.query ?? '');
  const p = normQ(o.paper ?? '');
  return items
    .filter(i => i.kind === 'mistake')
    .filter(i => !p || normQ(i.paper ?? '').includes(p))
    .filter(i => !q || normQ(`${i.title} ${i.mistake!.question}`).includes(q))
    .sort((a, b) => (b.mistake!.last > a.mistake!.last ? 1 : -1))
    .slice(0, Math.min(Math.max(o.max ?? 10, 1), 50));
}
