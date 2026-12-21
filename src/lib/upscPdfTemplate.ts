/**
 * UPSC Hindi-medium notes: structured JSON -> print-ready A4 HTML (pure, no native modules).
 *
 * Layer 1 (data):   UpscNotes schema + normalizeUpscNotes() — forgiving about what the model sends.
 * Layer 2 (design): renderUpscHtml() — one master template, 2 brand colours:
 *   Navy #1B365D (headings/borders), Amber #FFF8E7 + #D97706 (Prelims fact boxes), Slate #F1F5F9 (Mains boxes, table heads).
 *
 * The same HTML works in Android WebView print AND `weasyprint notes.html notes.pdf`:
 * running header/footer and "Page X of Y" use @page margin boxes + counter(page)/counter(pages)
 * (WeasyPrint). WebView ignores margin boxes, so a `.print-only-fallback` footer is not needed:
 * the native side stamps the page numbers itself (see Part 2).
 */

/* --------------------------------- schema --------------------------------- */

export interface UpscTable {
  caption?: string;
  headers: string[];
  rows: string[][];
}

export interface UpscSection {
  heading: string;
  /** Plain paragraphs; **bold** allowed. */
  paragraphs?: string[];
  bullets?: string[];
  /** Two-column key-fact grid. */
  keyFacts?: { label: string; value: string }[];
  table?: UpscTable;
  /** Inline <svg> markup (sanitised before use). */
  flowchartSvg?: string;
  flowchartCaption?: string;
  /** Optional amber callout / slate callout inside the section. */
  prelimsBox?: string;
  mainsBox?: string;
}

export interface UpscMcq {
  question: string;
  options: string[];
  /** 0-based index of the right option, or a letter A–D. */
  answer: number | string;
  explanation?: string;
}

export interface UpscMainsQuestion {
  question: string;
  marks?: number;
  words?: number;
  /** Model-answer outline lines. */
  answerPoints?: string[];
}

export interface UpscNotes {
  title: string;
  gsPaper: string;
  syllabusTopic: string;
  summary: string;
  prelimsFacts: string[];
  mainsAngles: string[];
  importantArticlesOrFacts: string[];
  sections: UpscSection[];
  practiceQuestions: { prelimsMcqs: UpscMcq[]; mainsQuestions: UpscMainsQuestion[] };
  /** Short text printed in the right-hand margin ("revision notes"). */
  revisionNotesMargin: string[];
}

/** JSON-schema (for tool definitions / prompts). */
export const UPSC_NOTES_JSON_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string' },
    gsPaper: { type: 'string', description: 'e.g. "GS Paper 2" / "प्रीलिम्स GS-1"' },
    syllabusTopic: { type: 'string' },
    summary: { type: 'string' },
    prelimsFacts: { type: 'array', items: { type: 'string' } },
    mainsAngles: { type: 'array', items: { type: 'string' } },
    importantArticlesOrFacts: { type: 'array', items: { type: 'string' } },
    sections: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          heading: { type: 'string' },
          paragraphs: { type: 'array', items: { type: 'string' } },
          bullets: { type: 'array', items: { type: 'string' } },
          keyFacts: {
            type: 'array',
            items: { type: 'object', properties: { label: { type: 'string' }, value: { type: 'string' } }, required: ['label', 'value'] },
          },
          table: {
            type: 'object',
            properties: {
              caption: { type: 'string' },
              headers: { type: 'array', items: { type: 'string' } },
              rows: { type: 'array', items: { type: 'array', items: { type: 'string' } } },
            },
            required: ['headers', 'rows'],
          },
          flowchartSvg: { type: 'string', description: 'inline <svg> with viewBox, no scripts' },
          flowchartCaption: { type: 'string' },
          prelimsBox: { type: 'string' },
          mainsBox: { type: 'string' },
        },
        required: ['heading'],
      },
    },
    practiceQuestions: {
      type: 'object',
      properties: {
        prelimsMcqs: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              question: { type: 'string' },
              options: { type: 'array', items: { type: 'string' } },
              answer: { type: 'string', description: 'correct option letter: A, B, C or D' },
              explanation: { type: 'string' },
            },
            required: ['question', 'options', 'answer'],
          },
        },
        mainsQuestions: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              question: { type: 'string' },
              marks: { type: 'integer' },
              words: { type: 'integer' },
              answerPoints: { type: 'array', items: { type: 'string' } },
            },
            required: ['question'],
          },
        },
      },
    },
    revisionNotesMargin: { type: 'array', items: { type: 'string' } },
  },
  required: ['title', 'gsPaper', 'syllabusTopic', 'sections'],
} as const;

/* ------------------------------- normalising ------------------------------ */

const str = (v: unknown): string => (v == null ? '' : String(v).trim());
const strList = (v: unknown): string[] =>
  (Array.isArray(v) ? v : typeof v === 'string' && v.trim() ? [v] : []).map(str).filter(Boolean);

function normTable(t: any): UpscTable | undefined {
  if (!t || typeof t !== 'object') return undefined;
  const headers = strList(t.headers);
  const rows = (Array.isArray(t.rows) ? t.rows : [])
    .filter(Array.isArray)
    .map((r: unknown[]) => r.map(str));
  if (!headers.length && !rows.length) return undefined;
  return { caption: str(t.caption) || undefined, headers, rows };
}

/** Accepts messy model output (strings instead of arrays, missing keys…) and returns a safe UpscNotes. Throws only if there is nothing to print. */
export function normalizeUpscNotes(input: unknown): UpscNotes {
  let raw: any = input;
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw.replace(/^```(?:json)?\s*|\s*```$/g, ''));
    } catch {
      throw new Error('notes must be a JSON object (valid JSON expected).');
    }
  }
  if (!raw || typeof raw !== 'object') throw new Error('notes must be a JSON object.');
  const sections: UpscSection[] = (Array.isArray(raw.sections) ? raw.sections : [])
    .filter((s: any) => s && typeof s === 'object' && str(s.heading))
    .map((s: any) => ({
      heading: str(s.heading),
      paragraphs: strList(s.paragraphs),
      bullets: strList(s.bullets),
      keyFacts: (Array.isArray(s.keyFacts) ? s.keyFacts : [])
        .filter((k: any) => k && (str(k.label) || str(k.value)))
        .map((k: any) => ({ label: str(k.label), value: str(k.value) })),
      table: normTable(s.table),
      flowchartSvg: str(s.flowchartSvg) || undefined,
      flowchartCaption: str(s.flowchartCaption) || undefined,
      prelimsBox: str(s.prelimsBox) || undefined,
      mainsBox: str(s.mainsBox) || undefined,
    }));
  const pq = raw.practiceQuestions && typeof raw.practiceQuestions === 'object' ? raw.practiceQuestions : {};
  const prelimsMcqs: UpscMcq[] = (Array.isArray(pq.prelimsMcqs) ? pq.prelimsMcqs : [])
    .filter((q: any) => q && str(q.question) && Array.isArray(q.options) && q.options.length >= 2)
    .map((q: any) => ({
      question: str(q.question),
      options: strList(q.options).slice(0, 6),
      answer: typeof q.answer === 'number' ? q.answer : str(q.answer),
      explanation: str(q.explanation) || undefined,
    }));
  const mainsQuestions: UpscMainsQuestion[] = (Array.isArray(pq.mainsQuestions) ? pq.mainsQuestions : [])
    .filter((q: any) => q && str(q.question))
    .map((q: any) => ({
      question: str(q.question),
      marks: Number(q.marks) > 0 ? Number(q.marks) : undefined,
      words: Number(q.words) > 0 ? Number(q.words) : undefined,
      answerPoints: strList(q.answerPoints),
    }));
  const notes: UpscNotes = {
    title: str(raw.title),
    gsPaper: str(raw.gsPaper),
    syllabusTopic: str(raw.syllabusTopic),
    summary: str(raw.summary),
    prelimsFacts: strList(raw.prelimsFacts),
    mainsAngles: strList(raw.mainsAngles),
    importantArticlesOrFacts: strList(raw.importantArticlesOrFacts),
    sections,
    practiceQuestions: { prelimsMcqs, mainsQuestions },
    revisionNotesMargin: strList(raw.revisionNotesMargin),
  };
  if (!notes.title) throw new Error('notes.title is required.');
  if (!sections.length && !notes.summary) throw new Error('notes need at least one section (with heading) or a summary.');
  return notes;
}

/* -------------------------------- escaping -------------------------------- */

export function escapeHtml(s: string): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Escape, then allow **bold** and `code` only. */
export function inline(s: string): string {
  return escapeHtml(s)
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code>$1</code>');
}

/**
 * Keeps a model-written SVG safe: only an <svg> element, no scripts, no event handlers,
 * no external references. Returns '' when nothing usable remains.
 */
export function sanitizeSvg(svg: string): string {
  let s = String(svg ?? '').trim();
  const m = s.match(/<svg[\s\S]*<\/svg>/i);
  if (!m) return '';
  s = m[0]
    .replace(/<\s*(script|foreignObject|iframe|object|embed|image|use|style)\b[\s\S]*?<\s*\/\s*\1\s*>/gi, '')
    .replace(/<\s*(script|foreignObject|iframe|object|embed|image|use|style)\b[^>]*\/?>/gi, '')
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\s(?:xlink:)?href\s*=\s*("[^"]*"|'[^']*')/gi, '')
    .replace(/javascript:/gi, '');
  if (!/viewBox\s*=/i.test(s)) s = s.replace(/<svg/i, '<svg viewBox="0 0 600 300"');
  // fluid width, keeps aspect via viewBox
  s = s.replace(/<svg([^>]*?)>/i, (_m, attrs: string) => {
    const clean = attrs.replace(/\s(width|height)\s*=\s*("[^"]*"|'[^']*')/gi, '');
    return `<svg${clean} class="flow-svg" preserveAspectRatio="xMidYMid meet">`;
  });
  return s;
}

/* ---------------------------------- CSS ----------------------------------- */

export const UPSC_COLORS = {
  navy: '#1B365D',
  amberBg: '#FFF8E7',
  amberBorder: '#D97706',
  slate: '#F1F5F9',
} as const;

/** Name of the bundled font family (see Part 2 for the .ttf files copied into android assets). */
export const UPSC_FONT_FAMILY = "'Noto Sans Devanagari', 'Hind', 'Noto Sans', sans-serif";

export interface FontFaceOpts {
  /** Base URL where the .ttf files live, e.g. 'file:///android_asset/fonts' or './fonts'. */
  fontBaseUrl?: string;
}

export function upscFontFaceCss(opts: FontFaceOpts = {}): string {
  const base = (opts.fontBaseUrl ?? '').replace(/\/+$/, '');
  const src = (family: string, file: string) =>
    `src:local('${family}')${base ? `,url('${base}/${file}')` : ''};`;
  return [
    // Noto Sans Devanagari is ONE variable font file, declared twice (400/700): WeasyPrint rejects `font-weight: 100 900` ranges
    `@font-face{font-family:'Noto Sans Devanagari';font-weight:400;font-style:normal;${src('Noto Sans Devanagari', 'NotoSansDevanagari-VF.ttf')}}`,
    `@font-face{font-family:'Noto Sans Devanagari';font-weight:700;font-style:normal;${src('Noto Sans Devanagari', 'NotoSansDevanagari-VF.ttf')}}`,
    `@font-face{font-family:'Hind';font-weight:400;font-style:normal;${src('Hind', 'Hind-Regular.ttf')}}`,
    `@font-face{font-family:'Hind';font-weight:700;font-style:normal;${src('Hind', 'Hind-Bold.ttf')}}`,
  ].join('\n');
}

/** Text inside a CSS string literal ("...") for @page margin boxes. */
export function cssString(s: string): string {
  return String(s ?? '')
    .replace(/[\u0000-\u001f]/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/</g, '\\3C ');
}

export interface CssOpts extends FontFaceOpts {
  /** Running header texts (top-left / top-right from page 2 on). */
  runTopic?: string;
  runPaper?: string;
}

export function upscCss(opts: CssOpts = {}): string {
  const { navy, amberBg, amberBorder, slate } = UPSC_COLORS;
  return `${upscFontFaceCss(opts)}
@page {
  size: A4;
  margin: 22mm 14mm 20mm 14mm;
  @top-left { content: "${cssString(opts.runTopic ?? '')}"; font: 700 8.5pt ${UPSC_FONT_FAMILY}; color: ${navy}; }
  @top-right { content: "${cssString(opts.runPaper ?? '')}"; font: 700 8.5pt ${UPSC_FONT_FAMILY}; color: ${navy}; }
  @bottom-center { content: "Page " counter(page) " of " counter(pages); font: 8.5pt ${UPSC_FONT_FAMILY}; color: ${navy}; }
}
@page :first { @top-left { content: none; } @top-right { content: none; } }
html { font-size: 10.5pt; }
body {
  margin: 0; color: #111827; font-family: ${UPSC_FONT_FAMILY};
  line-height: 1.65; letter-spacing: 0; word-spacing: 0.02em;
  -webkit-print-color-adjust: exact; print-color-adjust: exact;
  text-rendering: optimizeLegibility;
}
.notes { margin-right: 34mm; }              /* side margin area for handwritten notes */
.margin-rule { position: fixed; right: 0; top: 0; bottom: 0; width: 28mm; border-left: 1px dashed ${navy}; }
.margin-rule::before { content: "नोट्स"; position: absolute; left: 3mm; top: 0; font-size: 7.5pt; color: #94A3B8; }
.margin-col {
  position: absolute; top: 0; right: 0; width: 28mm; font-size: 8pt; line-height: 1.5; color: #475569;
  border-left: 1px dashed ${navy}; padding-left: 3mm;
}
.margin-col .mc-title { color: ${navy}; font-weight: 700; margin-bottom: 1mm; }
.margin-col ul { margin: 0; padding-left: 3.5mm; }
.title-block { border-bottom: 2.5pt solid ${navy}; padding-bottom: 3mm; margin-bottom: 4mm; }
.title-block h1 { margin: 0; color: ${navy}; font-size: 20pt; line-height: 1.35; page-break-after: avoid; }
.chips { margin-top: 2mm; font-size: 9pt; }
.chip { display: inline-block; border: 1pt solid ${navy}; color: ${navy}; border-radius: 3pt; padding: 0.5mm 2.5mm; margin-right: 2mm; font-weight: 700; }
.summary { background: ${slate}; border-left: 3pt solid ${navy}; padding: 3mm 4mm; margin: 0 0 4mm; page-break-inside: avoid; }
h2 { color: ${navy}; font-size: 14pt; line-height: 1.4; margin: 6mm 0 2mm; padding-bottom: 1mm; border-bottom: 1pt solid ${navy}; page-break-after: avoid; break-after: avoid; }
h3 { color: ${navy}; font-size: 11.5pt; margin: 4mm 0 1.5mm; page-break-after: avoid; break-after: avoid; }
p { margin: 0 0 2.2mm; orphans: 3; widows: 3; }
ul, ol { margin: 0 0 3mm; padding-left: 5mm; }
li { margin-bottom: 1.2mm; }
strong { color: ${navy}; }
code { font-family: monospace; font-size: 9.5pt; background: ${slate}; padding: 0 1mm; }
.callout { padding: 3mm 4mm; margin: 3mm 0; border-radius: 0 3pt 3pt 0; page-break-inside: avoid; break-inside: avoid; }
.callout .co-title { font-weight: 700; margin-bottom: 1mm; font-size: 10pt; page-break-after: avoid; }
.callout ul { margin-bottom: 0; }
.prelims { background: ${amberBg}; border-left: 3pt solid ${amberBorder}; }
.prelims .co-title { color: ${amberBorder}; }
.mains { background: ${slate}; border-left: 3pt solid ${navy}; }
.mains .co-title { color: ${navy}; }
.cards { display: block; margin: 2mm 0 3mm; }
.card { border: 1pt solid ${navy}; border-radius: 3pt; padding: 2mm 3mm; margin-bottom: 2mm; page-break-inside: avoid; break-inside: avoid; }
.facts { width: 100%; border-collapse: separate; border-spacing: 2mm; margin: 2mm -2mm 3mm; table-layout: fixed; }
.facts td { width: 50%; vertical-align: top; border: 1pt solid ${navy}; border-radius: 3pt; padding: 2mm 3mm; page-break-inside: avoid; break-inside: avoid; }
.facts .fl { color: ${navy}; font-weight: 700; font-size: 9pt; display: block; }
table.t { width: 100%; border-collapse: collapse; margin: 3mm 0; font-size: 9.5pt; page-break-inside: avoid; break-inside: avoid; }
table.t caption { caption-side: top; text-align: left; font-weight: 700; color: ${navy}; padding-bottom: 1mm; }
table.t th { background: ${slate}; color: ${navy}; border: 1pt solid ${navy}; padding: 1.8mm 2.2mm; text-align: left; }
table.t td { border: 1pt solid #94A3B8; padding: 1.8mm 2.2mm; vertical-align: top; }
table.t tr { page-break-inside: avoid; }
figure { margin: 3mm 0; text-align: center; page-break-inside: avoid; break-inside: avoid; }
figure svg.flow-svg { width: 100%; max-height: 95mm; }
figcaption { font-size: 9pt; color: ${navy}; font-weight: 700; margin-top: 1mm; }
.q { margin-bottom: 3mm; page-break-inside: avoid; break-inside: avoid; }
.q .opts { list-style: upper-alpha; margin: 1mm 0; }
.q .ans { font-size: 9.5pt; background: ${slate}; padding: 1.5mm 3mm; border-left: 3pt solid ${navy}; }
.footer-note { margin-top: 6mm; font-size: 8pt; color: #64748B; text-align: center; }
`;
}

/* -------------------------------- rendering -------------------------------- */

const OPT_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'];

function answerLetter(q: UpscMcq): string {
  if (typeof q.answer === 'number' && q.answer >= 0 && q.answer < q.options.length) return OPT_LETTERS[q.answer];
  const s = String(q.answer).trim().toUpperCase();
  const m = s.match(/^[A-F]/);
  if (m) return m[0];
  const n = parseInt(s, 10);
  if (!Number.isNaN(n) && n >= 1 && n <= q.options.length) return OPT_LETTERS[n - 1];
  return s || '?';
}

const ul = (items: string[]) => (items.length ? `<ul>${items.map(i => `<li>${inline(i)}</li>`).join('')}</ul>` : '');

function callout(kind: 'prelims' | 'mains', title: string, body: string): string {
  return `<div class="callout ${kind}"><div class="co-title">${escapeHtml(title)}</div>${body}</div>`;
}

function renderSection(s: UpscSection): string {
  const out: string[] = [`<h2>${inline(s.heading)}</h2>`];
  for (const p of s.paragraphs ?? []) out.push(`<p>${inline(p)}</p>`);
  if (s.bullets?.length) out.push(`<div class="cards">${s.bullets.map(b => `<div class="card">${inline(b)}</div>`).join('')}</div>`);
  if (s.keyFacts?.length) {
    const rows: string[] = [];
    for (let i = 0; i < s.keyFacts.length; i += 2) {
      const cell = (k?: { label: string; value: string }) =>
        k ? `<td><span class="fl">${inline(k.label)}</span>${inline(k.value)}</td>` : '<td style="border:none"></td>';
      rows.push(`<tr>${cell(s.keyFacts[i])}${cell(s.keyFacts[i + 1])}</tr>`);
    }
    out.push(`<table class="facts">${rows.join('')}</table>`);
  }
  if (s.table) {
    const t = s.table;
    out.push(
      `<table class="t">${t.caption ? `<caption>${inline(t.caption)}</caption>` : ''}` +
        (t.headers.length ? `<thead><tr>${t.headers.map(h => `<th>${inline(h)}</th>`).join('')}</tr></thead>` : '') +
        `<tbody>${t.rows.map(r => `<tr>${r.map(c => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`,
    );
  }
  if (s.flowchartSvg) {
    const svg = sanitizeSvg(s.flowchartSvg);
    if (svg) out.push(`<figure>${svg}${s.flowchartCaption ? `<figcaption>${inline(s.flowchartCaption)}</figcaption>` : ''}</figure>`);
  }
  if (s.prelimsBox) out.push(callout('prelims', 'प्रीलिम्स तथ्य', `<div>${inline(s.prelimsBox)}</div>`));
  if (s.mainsBox) out.push(callout('mains', 'मेन्स मूल्य-संवर्धन', `<div>${inline(s.mainsBox)}</div>`));
  return `<section>${out.join('')}</section>`;
}

export interface RenderOpts extends FontFaceOpts {
  lang?: string;
}

/** The full, standalone HTML document. */
export function renderUpscHtml(input: UpscNotes | unknown, opts: RenderOpts = {}): string {
  const n = normalizeUpscNotes(input);
  const body: string[] = [];

  body.push(
    `<div class="title-block"><h1>${inline(n.title)}</h1><div class="chips">` +
      (n.gsPaper ? `<span class="chip">${escapeHtml(n.gsPaper)}</span>` : '') +
      (n.syllabusTopic ? `<span class="chip">${escapeHtml(n.syllabusTopic)}</span>` : '') +
      `</div></div>`,
  );
  if (n.summary) body.push(`<div class="summary"><strong>सार:</strong> ${inline(n.summary)}</div>`);
  if (n.prelimsFacts.length) body.push(callout('prelims', 'प्रीलिम्स तथ्य (Prelims Facts)', ul(n.prelimsFacts)));
  if (n.importantArticlesOrFacts.length)
    body.push(callout('prelims', 'महत्वपूर्ण अनुच्छेद / तथ्य (Important Articles / Facts)', ul(n.importantArticlesOrFacts)));
  if (n.mainsAngles.length) body.push(callout('mains', 'मेन्स दृष्टिकोण (Mains Value Addition)', ul(n.mainsAngles)));

  for (const s of n.sections) body.push(renderSection(s));

  const { prelimsMcqs, mainsQuestions } = n.practiceQuestions;
  if (prelimsMcqs.length) {
    body.push('<h2>अभ्यास: प्रीलिम्स MCQ</h2>');
    prelimsMcqs.forEach((q, i) => {
      body.push(
        `<div class="q"><p><strong>${i + 1}.</strong> ${inline(q.question)}</p>` +
          `<ol class="opts">${q.options.map(o => `<li>${inline(o)}</li>`).join('')}</ol>` +
          `<div class="ans"><strong>उत्तर: ${escapeHtml(answerLetter(q))}</strong>${q.explanation ? ` — ${inline(q.explanation)}` : ''}</div></div>`,
      );
    });
  }
  if (mainsQuestions.length) {
    body.push('<h2>अभ्यास: मेन्स प्रश्न</h2>');
    mainsQuestions.forEach((q, i) => {
      const meta = [q.marks ? `${q.marks} अंक` : '', q.words ? `${q.words} शब्द` : ''].filter(Boolean).join(' · ');
      body.push(
        `<div class="q"><p><strong>${i + 1}.</strong> ${inline(q.question)}${meta ? ` <em>(${escapeHtml(meta)})</em>` : ''}</p>` +
          (q.answerPoints?.length ? callout('mains', 'उत्तर-रूपरेखा', ul(q.answerPoints)) : '') +
          '</div>',
      );
    });
  }

  const margin = n.revisionNotesMargin.length
    ? `<aside class="margin-col"><div class="mc-title">रिवीज़न नोट्स</div>${ul(n.revisionNotesMargin)}</aside>`
    : '';

  return (
    `<!DOCTYPE html>\n<html lang="${escapeHtml(opts.lang ?? 'hi')}"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<title>${escapeHtml(n.title)}</title><style>${upscCss({ ...opts, runTopic: n.syllabusTopic || n.title, runPaper: n.gsPaper })}</style></head><body>` +
    `<div class="margin-rule"></div>${margin}<main class="notes">${body.join('\n')}</main></body></html>`
  );
}

/** Markdown version of the notes — used only if the HTML/WebView renderer is unavailable or fails. */
export function upscNotesToMarkdown(input: UpscNotes | unknown): string {
  const n = normalizeUpscNotes(input);
  const o: string[] = [`# ${n.title}`, ''];
  if (n.gsPaper || n.syllabusTopic) o.push(`**${[n.gsPaper, n.syllabusTopic].filter(Boolean).join(' | ')}**`, '');
  if (n.summary) o.push(n.summary, '');
  const list = (h: string, a: string[]) => a.length && o.push(`## ${h}`, ...a.map(x => `- ${x}`), '');
  list('प्रीलिम्स तथ्य', n.prelimsFacts);
  list('महत्वपूर्ण अनुच्छेद / तथ्य', n.importantArticlesOrFacts);
  list('मेन्स दृष्टिकोण', n.mainsAngles);
  for (const s of n.sections) {
    o.push(`## ${s.heading}`, '');
    (s.paragraphs ?? []).forEach(p => o.push(p, ''));
    (s.bullets ?? []).forEach(b => o.push(`- ${b}`));
    (s.keyFacts ?? []).forEach(k => o.push(`- **${k.label}:** ${k.value}`));
    if (s.table) {
      o.push('', `| ${s.table.headers.join(' | ')} |`, `|${s.table.headers.map(() => '---').join('|')}|`);
      s.table.rows.forEach(r => o.push(`| ${r.join(' | ')} |`));
    }
    if (s.prelimsBox) o.push('', `> प्रीलिम्स: ${s.prelimsBox}`);
    if (s.mainsBox) o.push('', `> मेन्स: ${s.mainsBox}`);
    o.push('');
  }
  const { prelimsMcqs, mainsQuestions } = n.practiceQuestions;
  if (prelimsMcqs.length) {
    o.push('## अभ्यास: प्रीलिम्स MCQ', '');
    prelimsMcqs.forEach((q, i) => {
      o.push(`${i + 1}. ${q.question}`, ...q.options.map((x, j) => `   ${OPT_LETTERS[j]}. ${x}`), `**उत्तर: ${answerLetter(q)}**${q.explanation ? ` — ${q.explanation}` : ''}`, '');
    });
  }
  if (mainsQuestions.length) {
    o.push('## अभ्यास: मेन्स प्रश्न', '');
    mainsQuestions.forEach((q, i) => o.push(`${i + 1}. ${q.question}`, ...(q.answerPoints ?? []).map(a => `- ${a}`), ''));
  }
  if (n.revisionNotesMargin.length) o.push('## रिवीज़न नोट्स', ...n.revisionNotesMargin.map(x => `- ${x}`));
  return o.join('\n');
}
