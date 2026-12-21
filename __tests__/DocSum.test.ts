import { PDFDocument } from 'pdf-lib';
import { strToU8, zipSync } from 'fflate';
import { KeyScheduler, AllKeysBusyError, classifyError, parseRetryMs } from '../src/lib/docsum/keyScheduler';
import { openDocument, splitText } from '../src/lib/docsum/chunker';
import { summarizeDocument, loadJob, notesForRange, planGroups, type Store } from '../src/lib/docsum/pipeline';
import { estimateSeconds, planChunks, tierFor } from '../src/lib/docsum/tiers';

/* ------------------------------- test helpers ------------------------------ */

function virtualClock(start = Date.UTC(2026, 11, 13, 12, 0, 0)) {
  const c = { t: start };
  return {
    c,
    now: () => c.t,
    sleep: async (ms: number) => {
      c.t += ms;
      await new Promise<void>(r => setImmediate(r));
    },
  };
}

function memoryStore(): Store & { size: () => number } {
  const m = new Map<string, string>();
  return {
    get: async k => (m.has(k) ? (m.get(k) as string) : null),
    set: async (k, v) => void m.set(k, v),
    remove: async k => void m.delete(k),
    size: () => m.size,
  };
}

interface MockOpts {
  /** real per-key requests per minute (Google's side) */
  rpm?: number;
  /** real per-key requests per day */
  rpd?: number;
  /** keys that Google rejects as invalid */
  bad?: string[];
  /** per-key override of rpm */
  rpmByKey?: Record<string, number>;
}

/** A fake generativelanguage endpoint that enforces its own per-key limits on the virtual clock. */
function mockGemini(clock: ReturnType<typeof virtualClock>, o: MockOpts = {}) {
  const stats = {
    calls: 0,
    ok: 0,
    r429: 0,
    byKey: {} as Record<string, number>,
    byStage: { map: 0, reduce: 0, final: 0, verify: 0 },
    mapRanges: [] as string[],
  };
  const win: Record<string, number[]> = {};
  const day: Record<string, number> = {};

  const fetchImpl = (async (_url: any, init: any) => {
    const key = init.headers['x-goog-api-key'] as string;
    const body = JSON.parse(init.body);
    stats.calls++;
    stats.byKey[key] = (stats.byKey[key] ?? 0) + 1;
    const reply = (status: number, json: any) =>
      ({ ok: status < 400, status, text: async () => JSON.stringify(json) }) as any;

    if (o.bad?.includes(key)) {
      return reply(400, { error: { message: 'API key not valid. Please pass a valid API key.' } });
    }
    const now = clock.now();
    const w = (win[key] = (win[key] ?? []).filter(t => t > now - 60_000));
    const rpm = o.rpmByKey?.[key] ?? o.rpm ?? 10;
    if (w.length >= rpm) {
      stats.r429++;
      return reply(429, { error: { message: 'Quota exceeded. Please retry in 21.5s.' } });
    }
    day[key] = (day[key] ?? 0) + 1;
    if (o.rpd !== undefined && day[key] > o.rpd) {
      stats.r429++;
      return reply(429, {
        error: { message: 'Quota exceeded for GenerateRequestsPerDayPerProjectPerModel-FreeTier, limit: 250. Please retry in 5h2m.' },
      });
    }
    w.push(now);

    const system: string = body.systemInstruction?.parts?.[0]?.text ?? '';
    const parts: any[] = body.contents[0].parts;
    const last: string = parts[parts.length - 1].text ?? '';
    let text = '';
    if (system.startsWith('You are a meticulous document analyst')) {
      stats.byStage.map++;
      const m = last.match(/\(pages (\d+)-(\d+) of/);
      stats.mapRanges.push(`${m?.[1]}-${m?.[2]}`);
      const lines = [`### Pages ${m?.[1]}-${m?.[2]}: Topic`, '**Gist:** about topic'];
      for (let i = 0; i < 45; i++) lines.push(`- Fact ${i} about the topic with figure ${i * 7} [p.${m?.[1]}]`);
      text = lines.join('\n');
    } else if (system.startsWith('You merge several')) {
      stats.byStage.reduce++;
      const body = last.split('\n').slice(3).join('\n');
      text = body.slice(0, Math.floor(body.length * 0.45));
    } else if (system.startsWith('You write the final summary')) {
      stats.byStage.final++;
      text = '# Title\n## At a glance\nFINAL SUMMARY\n## Executive summary\n' + 'x '.repeat(300);
    } else if (system.startsWith('You are a strict editor')) {
      stats.byStage.verify++;
      const s = last.match(/<summary>\n([\s\S]*?)\n<\/summary>/)?.[1] ?? '';
      text = s + '\n(verified)';
    }
    stats.ok++;
    return reply(200, {
      candidates: [{ content: { parts: [{ text }] }, finishReason: 'STOP' }],
      usageMetadata: { promptTokenCount: 5000, candidatesTokenCount: 800 },
    });
  }) as unknown as typeof fetch;

  return { fetchImpl, stats };
}

async function bigPdf(pages: number): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let i = 1; i <= pages; i++) {
    const p = doc.addPage([300, 200]);
    p.drawText(`Page ${i} of the test book`, { x: 20, y: 100, size: 12 });
  }
  return doc.save();
}

const KEYS = Array.from({ length: 10 }, (_, i) => `AIzaTESTKEY-0000000${i}-abcdef`);

/* ---------------------------------- tests --------------------------------- */

describe('error helpers', () => {
  it('classifies Google errors', () => {
    expect(classifyError(429, 'RESOURCE_EXHAUSTED retry in 20s')).toBe('rate');
    expect(classifyError(429, 'GenerateRequestsPerDayPerProjectPerModel')).toBe('daily');
    expect(classifyError(400, 'API key not valid. Please pass a valid API key.')).toBe('bad');
    expect(classifyError(403, 'x')).toBe('bad');
    expect(classifyError(503, 'overloaded')).toBe('retry');
    expect(classifyError(0, 'Network error')).toBe('retry');
    expect(classifyError(400, 'Invalid argument')).toBe('fatal');
    expect(classifyError(-1, '')).toBe('abort');
  });
  it('reads the retry delay', () => {
    expect(parseRetryMs('Please retry in 30m48s.')).toBe(30 * 60_000 + 48_000);
    expect(parseRetryMs('retry in 5h2m')).toBe(5 * 3_600_000 + 2 * 60_000);
    expect(parseRetryMs('{"retryDelay": "34s"}')).toBe(34_000);
    expect(parseRetryMs('nothing')).toBeNull();
  });
});

describe('splitText', () => {
  it('keeps all content, respects the limit, cuts at paragraphs first', () => {
    const para = (n: number) => `Paragraph ${n}. ` + 'word '.repeat(80);
    const text = Array.from({ length: 60 }, (_, i) => para(i)).join('\n\n');
    const parts = splitText(text, 3000);
    expect(parts.every(p => p.length <= 3000)).toBe(true);
    expect(parts.join('\n\n').replace(/\s+/g, ' ').trim()).toBe(text.replace(/\s+/g, ' ').trim());
    expect(parts.length).toBeGreaterThan(5);
  });
  it('cuts one giant paragraph without losing text', () => {
    const text = 'Sentence number one is here. '.repeat(500);
    const parts = splitText(text, 1000);
    expect(parts.every(p => p.length <= 1000)).toBe(true);
    expect(parts.join(' ').replace(/\s+/g, '')).toBe(text.replace(/\s+/g, ''));
  });
});

describe('openDocument', () => {
  it('cuts a 1000-page PDF into 20-page chunks, built on demand', async () => {
    const bytes = await bigPdf(1000);
    const doc = await openDocument(bytes, 'book.pdf');
    expect(doc.kind).toBe('pdf');
    expect(doc.totalUnits).toBe(1000);
    expect(doc.chunks).toHaveLength(50);
    expect(doc.chunks[2].label).toBe('pages 41-60');
    const parts = await doc.payload(doc.chunks[2]);
    const inline = (parts[0] as any).inline_data;
    expect(inline.mime_type).toBe('application/pdf');
    const sub = await PDFDocument.load(Buffer.from(inline.data, 'base64'));
    expect(sub.getPageCount()).toBe(20);
  }, 60_000);

  it('reads docx, pptx and xlsx text', async () => {
    const docx = zipSync({
      'word/document.xml': strToU8(
        '<w:document><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Chapter &amp; One</w:t></w:r></w:p>' +
          '<w:p><w:r><w:t>Hello </w:t></w:r><w:r><w:t>world</w:t></w:r></w:p></w:body></w:document>',
      ),
    });
    const d = await openDocument(docx, 'a.docx');
    const t = ((await d.payload(d.chunks[0]))[0] as any).text as string;
    expect(t).toContain('# Chapter & One');
    expect(t).toContain('Hello world');

    const pptx = zipSync({
      'ppt/slides/slide2.xml': strToU8('<p:sld><a:p><a:r><a:t>Second</a:t></a:r></a:p></p:sld>'),
      'ppt/slides/slide1.xml': strToU8('<p:sld><a:p><a:r><a:t>First</a:t></a:r></a:p></p:sld>'),
      'ppt/notesSlides/notesSlide1.xml': strToU8('<p:notes><a:p><a:r><a:t>say hi</a:t></a:r></a:p></p:notes>'),
    });
    const p = await openDocument(pptx, 'a.pptx');
    expect(p.totalUnits).toBe(2);
    const pt = ((await p.payload(p.chunks[0]))[0] as any).text as string;
    expect(pt.indexOf('First')).toBeLessThan(pt.indexOf('Second'));
    expect(pt).toContain('[Speaker notes] say hi');

    const xlsx = zipSync({
      'xl/workbook.xml': strToU8('<workbook><sheets><sheet name="Budget" sheetId="1" r:id="rId1"/></sheets></workbook>'),
      'xl/_rels/workbook.xml.rels': strToU8('<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>'),
      'xl/sharedStrings.xml': strToU8('<sst><si><t>Item</t></si><si><t>Cost</t></si><si><t>Rent</t></si></sst>'),
      'xl/worksheets/sheet1.xml': strToU8(
        '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row>' +
          '<row r="2"><c r="A2" t="s"><v>2</v></c><c r="C2"><v>1200</v></c></row></sheetData></worksheet>',
      ),
    });
    const x = await openDocument(xlsx, 'b.xlsx');
    const xt = ((await x.payload(x.chunks[0]))[0] as any).text as string;
    expect(xt).toContain('## Sheet: Budget');
    expect(xt).toContain('Item\t\tCost');
    expect(xt).toContain('Rent\t\t1200');
  });

  it('rejects old binary Office formats with a clear message', async () => {
    await expect(openDocument(new Uint8Array([1, 2, 3, 4, 5, 6]), 'old.doc')).rejects.toThrow(/not supported/);
  });
});

describe('KeyScheduler', () => {
  it('spreads work over all keys and never exceeds its own rpm', async () => {
    const clk = virtualClock();
    const sched = new KeyScheduler(KEYS, { limits: { rpm: 3, tpm: 1e9, rpd: 1e9 }, now: clk.now, sleep: clk.sleep });
    const stamps: Record<string, number[]> = {};
    const one = async () => {
      const l = await sched.acquire(1000);
      (stamps[l.key] ??= []).push(clk.now());
      await clk.sleep(10);
      await sched.release(l, { tokens: 900 });
    };
    await Promise.all(Array.from({ length: 150 }, one));
    expect(Object.keys(stamps)).toHaveLength(10);
    for (const ts of Object.values(stamps)) {
      for (let i = 3; i < ts.length; i++) expect(ts[i] - ts[i - 3]).toBeGreaterThanOrEqual(60_000 - 1);
    }
    const served = sched.served();
    expect(Math.max(...served) - Math.min(...served)).toBeLessThanOrEqual(2);
  });

  it('benches a key after 429 and does not use it until the delay is over', async () => {
    const clk = virtualClock();
    const sched = new KeyScheduler(['k1-aaaaaaaa', 'k2-bbbbbbbb'], { now: clk.now, sleep: clk.sleep });
    const a = await sched.acquire(100);
    const kind = await sched.release(a, { error: { status: 429, raw: 'Quota exceeded. Please retry in 40s' } });
    expect(kind).toBe('rate');
    const picks = new Set<string>();
    for (let i = 0; i < 4; i++) {
      const l = await sched.acquire(100);
      picks.add(l.key);
      await sched.release(l);
    }
    expect([...picks]).toEqual([a.key === 'k1-aaaaaaaa' ? 'k2-bbbbbbbb' : 'k1-aaaaaaaa']);
    clk.c.t += 41_000;
    const seen = new Set<string>();
    for (let i = 0; i < 6; i++) {
      const l = await sched.acquire(100);
      seen.add(l.key);
      await sched.release(l);
    }
    expect(seen.size).toBe(2);
  });

  it('gives up with AllKeysBusyError when every key is benched for long', async () => {
    const clk = virtualClock();
    const sched = new KeyScheduler(['k1-aaaaaaaa'], { now: clk.now, sleep: clk.sleep, maxWaitMs: 60_000 });
    const l = await sched.acquire(10);
    await sched.release(l, { error: { status: 429, raw: 'GenerateRequestsPerDay retry in 3h' } });
    await expect(sched.acquire(10)).rejects.toBeInstanceOf(AllKeysBusyError);
  });
});

describe('planGroups', () => {
  it('groups in order, no lone leftover note', () => {
    const g = planGroups(Array.from({ length: 13 }, () => 'x'.repeat(100)));
    expect(g.flat()).toEqual(Array.from({ length: 13 }, (_, i) => i));
    expect(g.every(x => x.length >= 2)).toBe(true);
  });
});

describe('summarizeDocument (1000 pages, 10 keys)', () => {
  it('finishes without a single 429 and uses every key', async () => {
    const clk = virtualClock();
    const mock = mockGemini(clk, { rpm: 10 });
    const store = memoryStore();
    const bytes = await bigPdf(1000);
    const seen: string[] = [];
    const r = await summarizeDocument({
      bytes,
      name: 'book.pdf',
      store,
      onProgress: p => seen.push(p.stage),
      options: {
        keys: KEYS,
        model: 'gemini-test',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
        fetchImpl: mock.fetchImpl,
        now: clk.now,
        sleep: clk.sleep,
        limits: { rpm: 8, tpm: 1e9, rpd: 1e9 },
      },
    });
    expect(r.meta.status).toBe('done');
    expect(r.text).toContain('FINAL SUMMARY');
    expect(r.text).toContain('(verified)');
    expect(r.text).toContain('Processed 1000 pages in 50 parts');
    expect(mock.stats.r429).toBe(0);
    expect(mock.stats.byStage.map).toBe(50);
    expect(mock.stats.byStage.final).toBe(1);
    expect(mock.stats.byStage.verify).toBe(1);
    expect(Object.keys(mock.stats.byKey)).toHaveLength(10);
    // every page range was sent exactly once, nothing skipped
    expect(new Set(mock.stats.mapRanges).size).toBe(50);
    expect(seen).toContain('merging');
    expect(seen[seen.length - 1]).toBe('done');
  }, 120_000);

  it('survives a key whose real limit is far lower than assumed (429 → rotate)', async () => {
    const clk = virtualClock();
    const mock = mockGemini(clk, { rpm: 10, rpmByKey: { [KEYS[3]]: 1, [KEYS[4]]: 0 } });
    const r = await summarizeDocument({
      bytes: await bigPdf(400),
      name: 'b.pdf',
      store: memoryStore(),
      options: { keys: KEYS, model: 'm', fetchImpl: mock.fetchImpl, now: clk.now, sleep: clk.sleep, limits: { rpm: 8, tpm: 1e9, rpd: 1e9 } },
    });
    expect(r.meta.status).toBe('done');
    expect(mock.stats.r429).toBeGreaterThan(0);
    expect(mock.stats.r429).toBeLessThan(10);
    expect(mock.stats.byStage.map).toBe(20);
  }, 120_000);

  it('ignores an invalid key', async () => {
    const clk = virtualClock();
    const mock = mockGemini(clk, { bad: [KEYS[0], KEYS[1]] });
    const r = await summarizeDocument({
      bytes: await bigPdf(200),
      name: 'b.pdf',
      store: memoryStore(),
      options: { keys: KEYS, model: 'm', fetchImpl: mock.fetchImpl, now: clk.now, sleep: clk.sleep },
    });
    expect(r.meta.status).toBe('done');
    expect(mock.stats.byKey[KEYS[0]]).toBe(1);
    expect(mock.stats.byKey[KEYS[1]]).toBe(1);
  }, 120_000);

  it('pauses when every key hits its daily limit, then resumes without repeating work', async () => {
    const clk = virtualClock();
    const store = memoryStore();
    const bytes = await bigPdf(1000);
    // each key may do 3 requests per day → 30 in total, but 50 are needed
    const m1 = mockGemini(clk, { rpd: 3 });
    const r1 = await summarizeDocument({
      bytes,
      name: 'book.pdf',
      store,
      options: { keys: KEYS, model: 'm', fetchImpl: m1.fetchImpl, now: clk.now, sleep: clk.sleep, maxWaitMs: 10 * 60_000 },
    });
    expect(r1.meta.status).toBe('paused');
    expect(r1.meta.pausedUntil).toBeGreaterThan(clk.now());
    expect(m1.stats.byStage.map).toBe(30);

    // next day: new quota. Same id → continues.
    clk.c.t += 24 * 3_600_000;
    const m2 = mockGemini(clk, { rpd: 5 });
    const r2 = await summarizeDocument({
      id: r1.meta.id,
      bytes,
      name: 'book.pdf',
      store,
      options: { keys: KEYS, model: 'm', fetchImpl: m2.fetchImpl, now: clk.now, sleep: clk.sleep, maxWaitMs: 10 * 60_000 },
    });
    expect(r2.meta.status).toBe('done');
    expect(m2.stats.byStage.map).toBe(20); // only the missing ones
    const first = new Set(m1.stats.mapRanges);
    expect(m2.stats.mapRanges.some(x => first.has(x))).toBe(false);
    expect((await loadJob(store, r1.meta.id))?.status).toBe('done');
    const notes = await notesForRange(store, r1.meta.id, 995, 1000);
    expect(notes).toContain('Pages 981-1000');
  }, 120_000);

  it('keeps going for a text file with one key', async () => {
    const clk = virtualClock();
    const mock = mockGemini(clk, { rpm: 10 });
    const text = Array.from({ length: 400 }, (_, i) => `Paragraph ${i}. ` + 'lorem ipsum '.repeat(60)).join('\n\n');
    const r = await summarizeDocument({
      bytes: new TextEncoder().encode(text),
      name: 'notes.txt',
      store: memoryStore(),
      options: { keys: [KEYS[0]], model: 'm', fetchImpl: mock.fetchImpl, now: clk.now, sleep: clk.sleep, limits: { rpm: 8, tpm: 1e9, rpd: 1e9 } },
    });
    expect(r.meta.status).toBe('done');
    expect(mock.stats.r429).toBe(0);
  }, 60_000);
});

describe('speed tiers', () => {
  const baseOptions = (clk: ReturnType<typeof virtualClock>, mock: ReturnType<typeof mockGemini>, keys = KEYS) => ({
    keys,
    model: 'm',
    fetchImpl: mock.fetchImpl,
    now: clk.now,
    sleep: clk.sleep,
    limits: { rpm: 8, tpm: 1e9, rpd: 1e9 },
  });

  it('picks the tier from the page count', () => {
    expect(tierFor(1)).toBe('fast');
    expect(tierFor(100)).toBe('fast');
    expect(tierFor(101)).toBe('medium');
    expect(tierFor(500)).toBe('medium');
    expect(tierFor(501)).toBe('deep');
    expect(tierFor(1000)).toBe('deep');
  });

  it('fast: a 60-page file is read and summarised in ONE request', async () => {
    const clk = virtualClock();
    const mock = mockGemini(clk);
    const doc = await openDocument(await bigPdf(60), 'small.pdf', { plan: planChunks });
    expect(doc.tier).toBe('fast');
    expect(doc.chunks).toHaveLength(1);
    const r = await summarizeDocument({
      bytes: new Uint8Array(),
      doc,
      name: 'small.pdf',
      store: memoryStore(),
      options: { ...baseOptions(clk, mock), tier: doc.tier },
    });
    expect(r.meta.status).toBe('done');
    expect(r.text).toContain('FINAL SUMMARY');
    expect(r.text).toContain('Processed 60 pages in 1 part with 1 request');
    expect(mock.stats.calls).toBe(1);
    expect(mock.stats.byStage.map).toBe(0);
    expect(mock.stats.byStage.verify).toBe(0);
  });

  it('medium: 300 pages go out as 6 parts of 50, no checking pass', async () => {
    const clk = virtualClock();
    const mock = mockGemini(clk);
    const doc = await openDocument(await bigPdf(300), 'mid.pdf', { plan: planChunks });
    expect(doc.tier).toBe('medium');
    expect(doc.chunks).toHaveLength(6);
    const r = await summarizeDocument({
      bytes: new Uint8Array(),
      doc,
      name: 'mid.pdf',
      store: memoryStore(),
      options: { ...baseOptions(clk, mock), tier: doc.tier },
    });
    expect(r.meta.status).toBe('done');
    expect(mock.stats.byStage.map).toBe(6);
    expect(mock.stats.byStage.final).toBe(1);
    expect(mock.stats.byStage.verify).toBe(0);
    expect(r.text).not.toContain('(verified)');
  }, 60_000);

  it('deep: 800 pages go out as 10 parts of 80, still no slow checking pass', async () => {
    const clk = virtualClock();
    const mock = mockGemini(clk);
    const doc = await openDocument(await bigPdf(800), 'big.pdf', { plan: planChunks });
    expect(doc.tier).toBe('deep');
    expect(doc.chunks).toHaveLength(10);
    const r = await summarizeDocument({
      bytes: new Uint8Array(),
      doc,
      name: 'big.pdf',
      store: memoryStore(),
      options: { ...baseOptions(clk, mock), tier: doc.tier },
    });
    expect(r.meta.status).toBe('done');
    expect(mock.stats.byStage.map).toBe(10);
    expect(mock.stats.byStage.verify).toBe(0);
    expect(r.meta.tier).toBe('deep');
  }, 60_000);

  it('estimates stay close to the promised times when there are enough keys', () => {
    const fast = estimateSeconds({ tier: 'fast', parts: 1, totalTokens: 90_000, keys: 1 });
    expect(fast.seconds).toBeLessThanOrEqual(60);
    const medium = estimateSeconds({ tier: 'medium', parts: 10, totalTokens: 450_000, keys: 10 });
    expect(medium.seconds).toBeLessThanOrEqual(90);
    const deep = estimateSeconds({ tier: 'deep', parts: 13, totalTokens: 900_000, keys: 10 });
    expect(deep.seconds).toBeLessThanOrEqual(300);
    // one key cannot be as fast, and the estimate says so
    const lone = estimateSeconds({ tier: 'deep', parts: 13, totalTokens: 900_000, keys: 1 });
    expect(lone.seconds).toBeGreaterThan(deep.seconds);
    expect(lone.keyLimited).toBe(true);
  });
});
