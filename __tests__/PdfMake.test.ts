import { NativeModules } from 'react-native';
import { safePdfName, titleFromText, stripLeadingTitle } from '../src/lib/pdfCore';

describe('pdfCore', () => {
  it('makes safe file names and keeps Hindi', () => {
    expect(safePdfName('Polity: Notes/Ch*1?')).toBe('Polity Notes Ch 1.pdf');
    expect(safePdfName('भारतीय संविधान के नोट्स')).toBe('भारतीय संविधान के नोट्स.pdf');
    expect(safePdfName('  ')).toBe('document.pdf');
    expect(safePdfName('a'.repeat(200)).length).toBeLessThanOrEqual(64);
  });

  it('takes the title from the first heading or line', () => {
    expect(titleFromText('\n## **Weekly plan**\n- a')).toBe('Weekly plan');
    expect(titleFromText('Plain first line\nsecond')).toBe('Plain first line');
    expect(titleFromText('')).toBe('Document');
    expect(titleFromText('x'.repeat(100)).endsWith('…')).toBe(true);
  });

  it('does not print the title twice', () => {
    expect(stripLeadingTitle('# Plan\nline 1', 'Plan')).toBe('line 1');
    expect(stripLeadingTitle('line 1', 'Plan')).toBe('line 1');
  });
});

describe('create_pdf tool', () => {
  const load = () => {
    let mods: any;
    jest.isolateModules(() => {
      mods = { tool: require('../src/lib/pdfTools'), make: require('../src/lib/pdfMake') };
    });
    return mods;
  };

  afterEach(() => {
    delete (NativeModules as any).AmitPdf;
  });

  it('is hidden when the native module is missing', () => {
    const { tool } = load();
    expect(tool.pdfToolsEnabled()).toBe(false);
  });

  it('creates a file and returns it as a chat file', async () => {
    const createPdf = jest.fn(async (_t: string, _b: string, name: string) => ({
      uri: 'file:///data/pdfs/' + name,
      name,
      pages: 2,
      size: 2048,
    }));
    (NativeModules as any).AmitPdf = { createPdf };
    const { tool } = load();
    expect(tool.pdfToolsEnabled()).toBe(true);
    const out = await tool.executePdfTool({ title: 'नोट्स', content: '# नोट्स\n- एक\n- दो' });
    expect(createPdf).toHaveBeenCalledWith('नोट्स', '- एक\n- दो', 'नोट्स.pdf');
    expect(out.files?.[0]).toMatchObject({ name: 'नोट्स.pdf', mime: 'application/pdf', pages: 2 });
    expect(out.content).toContain('PDF created');
  });

  it('refuses empty content', async () => {
    (NativeModules as any).AmitPdf = { createPdf: jest.fn() };
    const { tool } = load();
    await expect(tool.executePdfTool({ title: 'x', content: '  ' })).rejects.toThrow('empty');
  });
});

describe('UPSC notes PDF (v109)', () => {
  const notes = {
    title: 'मौलिक अधिकार',
    gsPaper: 'GS Paper 2',
    syllabusTopic: 'संविधान',
    sections: [{ heading: 'समानता', bullets: ['अनुच्छेद 14'] }],
  };
  const load = () => {
    let m: any;
    jest.isolateModules(() => {
      m = require('../src/lib/pdfMake');
    });
    return m;
  };
  afterEach(() => {
    delete (NativeModules as any).AmitPdf;
  });

  it('sends the rendered HTML to the native HTML maker', async () => {
    const createHtmlPdf = jest.fn(async (_h: string, name: string) => ({ uri: 'file:///p/' + name, name, pages: 3, size: 9 }));
    (NativeModules as any).AmitPdf = { createPdf: jest.fn(), createHtmlPdf };
    const m = load();
    expect(m.hasHtmlPdfMaker).toBe(true);
    const r = await m.createUpscNotesPdf(notes);
    expect(r.designed).toBe(true);
    const [html, name] = createHtmlPdf.mock.calls[0];
    expect(name).toBe('मौलिक अधिकार.pdf');
    expect(html).toContain('@page');
    expect(html).toContain('file:///android_asset/fonts/NotoSansDevanagari-VF.ttf');
    expect(html).toContain('अनुच्छेद 14');
    expect(r.file).toMatchObject({ mime: 'application/pdf', pages: 3 });
  });

  it('falls back to the plain text PDF when the HTML maker fails or is missing', async () => {
    const createPdf = jest.fn(async (_t: string, _b: string, name: string) => ({ uri: 'file:///p/' + name, name, pages: 1, size: 1 }));
    (NativeModules as any).AmitPdf = { createPdf, createHtmlPdf: jest.fn().mockRejectedValue(new Error('webview')) };
    let m = load();
    let r = await m.createUpscNotesPdf(notes);
    expect(r.designed).toBe(false);
    expect(createPdf.mock.calls[0][1]).toContain('## समानता');
    (NativeModules as any).AmitPdf = { createPdf };
    m = load();
    r = await m.createUpscNotesPdf(notes);
    expect(r.designed).toBe(false);
  });

  it('rejects notes without a title before touching native code', async () => {
    const createHtmlPdf = jest.fn();
    (NativeModules as any).AmitPdf = { createPdf: jest.fn(), createHtmlPdf };
    const m = load();
    await expect(m.createUpscNotesPdf({ sections: [] })).rejects.toThrow('title');
    expect(createHtmlPdf).not.toHaveBeenCalled();
  });
});

describe('create_upsc_notes_pdf tool (v109)', () => {
  const load = () => {
    let m: any;
    jest.isolateModules(() => {
      m = { tool: require('../src/lib/pdfTools'), core: require('../src/lib/upscCore') };
    });
    return m;
  };
  afterEach(() => {
    delete (NativeModules as any).AmitPdf;
  });
  const notes = {
    title: 'मौलिक अधिकार',
    gsPaper: 'GS Paper 2',
    syllabusTopic: 'संविधान',
    summary: 'सार',
    sections: [{ heading: 'समानता', paragraphs: ['अनुच्छेद 14'] }],
    practiceQuestions: { prelimsMcqs: [{ question: 'प्र?', options: ['क', 'ख'], answer: 'B' }], mainsQuestions: [] },
  };

  it('is registered with a Gemini-safe flat schema (no union types)', () => {
    (NativeModules as any).AmitPdf = { createPdf: jest.fn() };
    const { tool } = load();
    const def = tool.PDF_TOOL_DEFS.find((d: any) => d.function.name === 'create_upsc_notes_pdf');
    expect(def).toBeTruthy();
    expect(tool.PDF_TOOL_NAMES.has('create_upsc_notes_pdf')).toBe(true);
    const props = def.function.parameters.properties;
    expect(Object.keys(props)).toEqual(expect.arrayContaining(['title', 'gsPaper', 'sections', 'practiceQuestions', 'revisionNotesMargin', 'file_name']));
    expect(JSON.stringify(def)).not.toMatch(/"type":\[/);
  });

  it('renders structured notes through the HTML maker and returns the saved file', async () => {
    const createHtmlPdf = jest.fn(async (_h: string, name: string) => ({ uri: 'file:///p/' + name, name, pages: 4, size: 10 }));
    (NativeModules as any).AmitPdf = { createPdf: jest.fn(), createHtmlPdf };
    const { tool } = load();
    const out = await tool.executePdfTool({ ...notes, file_name: 'GS2 Polity' }, undefined, 'create_upsc_notes_pdf');
    expect(createHtmlPdf.mock.calls[0][1]).toBe('GS2 Polity.pdf');
    expect(createHtmlPdf.mock.calls[0][0]).toContain('उत्तर: B');
    expect(out.files?.[0]).toMatchObject({ name: 'GS2 Polity.pdf', pages: 4 });
    expect(out.content).toContain('UPSC notes PDF created');
    expect(out.content).not.toContain('plain layout');
  });

  it('accepts notes wrapped in {notes} or sent as a JSON string, and says when it fell back to plain layout', async () => {
    const createPdf = jest.fn(async (_t: string, _b: string, name: string) => ({ uri: 'file:///p/' + name, name, pages: 1, size: 1 }));
    (NativeModules as any).AmitPdf = { createPdf };
    const { tool } = load();
    let out = await tool.executePdfTool({ notes }, undefined, 'create_upsc_notes_pdf');
    expect(out.content).toContain('plain layout');
    out = await tool.executePdfTool({ notes: JSON.stringify(notes) }, undefined, 'create_upsc_notes_pdf');
    expect(out.files?.[0].name).toBe('मौलिक अधिकार.pdf');
  });

  it('rejects notes without title or content', async () => {
    (NativeModules as any).AmitPdf = { createPdf: jest.fn(), createHtmlPdf: jest.fn() };
    const { tool } = load();
    await expect(tool.executePdfTool({ sections: [] }, undefined, 'create_upsc_notes_pdf')).rejects.toThrow('title');
  });

  it('tells the UPSC persona when to use the tool', () => {
    const { core } = load();
    const prompt = core.buildUpscPrompt();
    expect(prompt).toContain('पीडीएफ नोट्स');
    expect(prompt).toContain('यूपीएससी नोट्स की पीडीएफ बनाने वाला औज़ार');
  });
});
