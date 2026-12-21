import {
  escapeHtml,
  inline,
  normalizeUpscNotes,
  renderUpscHtml,
  sanitizeSvg,
  upscCss,
  cssString,
  UPSC_COLORS,
} from '../src/lib/upscPdfTemplate';

const sample = {
  title: 'मौलिक अधिकार: अनुच्छेद 12–35',
  gsPaper: 'GS Paper 2',
  syllabusTopic: 'भारतीय संविधान',
  summary: 'भाग-3 **मौलिक अधिकार** देता है।',
  prelimsFacts: ['अनुच्छेद 21: जीवन का अधिकार'],
  mainsAngles: ['केशवानंद भारती और मूल ढाँचा'],
  importantArticlesOrFacts: ['अनुच्छेद 32: संवैधानिक उपचार'],
  sections: [
    {
      heading: 'समानता का अधिकार',
      paragraphs: ['अनुच्छेद 14–18 <b>समानता</b> से जुड़े हैं।'],
      bullets: ['अनुच्छेद 14: विधि के समक्ष समता'],
      keyFacts: [
        { label: 'भाग', value: 'III' },
        { label: 'अनुच्छेद', value: '12–35' },
        { label: 'स्रोत', value: 'अमेरिका' },
      ],
      table: { caption: 'रिट', headers: ['रिट', 'अर्थ'], rows: [['बंदी प्रत्यक्षीकरण', 'शरीर को पेश करो']] },
      flowchartSvg: '<svg width="10" height="10"><script>alert(1)</script><rect onclick="x()" width="5" height="5"/></svg>',
      prelimsBox: 'अनुच्छेद 15(4) पिछड़ों के लिए',
      mainsBox: 'सामाजिक न्याय का दृष्टिकोण',
    },
  ],
  practiceQuestions: {
    prelimsMcqs: [{ question: 'रिट कौन सी?', options: ['क', 'ख', 'ग', 'घ'], answer: 1, explanation: 'ख सही' }],
    mainsQuestions: [{ question: 'मौलिक अधिकार बनाम DPSP', marks: 15, words: 250, answerPoints: ['तुलना'] }],
  },
  revisionNotesMargin: ['अनु. 21 रटें'],
};

describe('upscPdfTemplate', () => {
  it('keeps Devanagari intact and renders the main blocks', () => {
    const html = renderUpscHtml(sample);
    expect(html).toContain('मौलिक अधिकार: अनुच्छेद 12–35');
    expect(html).toContain('समानता का अधिकार');
    expect(html).toContain('<strong>मौलिक अधिकार</strong>');
    expect(html).toContain('lang="hi"');
    expect(html).toContain('<table class="t">');
    expect(html).toContain('class="facts"');
    expect(html).toContain('उत्तर: B');
    expect(html).toContain('रिवीज़न नोट्स');
  });

  it('escapes HTML coming from the model', () => {
    const html = renderUpscHtml(sample);
    expect(html).toContain('&lt;b&gt;समानता&lt;/b&gt;');
    expect(html).not.toContain('<b>समानता</b>');
    expect(escapeHtml(`<a href="x">&'`)).toBe('&lt;a href=&quot;x&quot;&gt;&amp;&#39;');
    expect(inline('**a** `b` <i>')).toBe('<strong>a</strong> <code>b</code> &lt;i&gt;');
  });

  it('strips scripts and handlers from SVG but keeps the drawing', () => {
    const svg = sanitizeSvg(sample.sections[0].flowchartSvg);
    expect(svg).not.toMatch(/script|onclick|alert/i);
    expect(svg).toContain('<rect');
    expect(svg).toContain('viewBox=');
    expect(svg).not.toMatch(/\swidth="10"/);
    expect(sanitizeSvg('no svg here')).toBe('');
    expect(sanitizeSvg('<svg><use href="http://evil/x"/></svg>')).not.toContain('evil');
  });

  it('has amber Prelims and slate Mains callouts with the exact palette', () => {
    const html = renderUpscHtml(sample);
    expect(html).toContain('class="callout prelims"');
    expect(html).toContain('class="callout mains"');
    expect(html).toContain('प्रीलिम्स तथ्य');
    expect(html).toContain('मेन्स मूल्य-संवर्धन');
    const css = upscCss();
    expect(css).toContain(UPSC_COLORS.navy);
    expect(css).toContain('#FFF8E7');
    expect(css).toContain('#D97706');
    expect(css).toContain('#F1F5F9');
  });

  it('ships WeasyPrint-compatible @page rules and print-break rules', () => {
    const css = upscCss();
    expect(css).toMatch(/@page\s*\{[^}]*size:\s*A4/);
    expect(css).toContain('counter(page)');
    expect(css).toContain('counter(pages)');
    expect(css).toContain('@top-left');
    expect(upscCss({ runTopic: 'भारतीय संविधान', runPaper: 'GS Paper 2' })).toContain('@top-left { content: "भारतीय संविधान"');
    expect(css).toMatch(/\.callout\s*\{[^}]*page-break-inside:\s*avoid/);
    expect(css).toMatch(/table\.t\s*\{[^}]*page-break-inside:\s*avoid/);
    expect(css).toMatch(/figure\s*\{[^}]*page-break-inside:\s*avoid/);
    expect(css).toMatch(/h2\s*\{[^}]*page-break-after:\s*avoid/);
  });

  it('declares Devanagari fonts, optionally from a bundled folder', () => {
    expect(upscCss()).toContain("'Noto Sans Devanagari'");
    expect(upscCss()).toContain("'Hind'");
    const css = upscCss({ fontBaseUrl: 'file:///android_asset/fonts/' });
    expect(css).toContain("url('file:///android_asset/fonts/NotoSansDevanagari-VF.ttf')");
    expect(css).toContain("url('file:///android_asset/fonts/Hind-Bold.ttf')");
    expect(css.match(/NotoSansDevanagari-VF\.ttf/g)).toHaveLength(2);
    expect(css).not.toContain('font-weight:100 900');
  });

  it('puts the running header in @page as a safe CSS string', () => {
    expect(cssString('a"b\\c</style>')).toBe('a\\"b\\\\c\\3C /style>');
    const html = renderUpscHtml(sample);
    expect(html).toContain('@top-left { content: "भारतीय संविधान"');
    expect(html).toContain('@top-right { content: "GS Paper 2"');
    expect(html).toContain('class="margin-rule"');
    const evil = renderUpscHtml({ ...sample, syllabusTopic: '"}</style><script>x()</script>' });
    expect(evil).not.toContain('<script>x()');
  });

  it('normalises messy model output and rejects empty notes', () => {
    const n = normalizeUpscNotes({ title: ' T ', sections: [{ heading: 'H', bullets: 'one' }, { heading: '' }] });
    expect(n.title).toBe('T');
    expect(n.sections).toHaveLength(1);
    expect(n.sections[0].bullets).toEqual(['one']);
    expect(normalizeUpscNotes('```json\n{"title":"X","summary":"s"}\n```').title).toBe('X');
    expect(() => normalizeUpscNotes({ sections: [] })).toThrow('title');
    expect(() => normalizeUpscNotes({ title: 'x' })).toThrow('section');
    expect(() => normalizeUpscNotes('not json')).toThrow('JSON');
  });
});
