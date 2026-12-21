import {
  TGF,
  chunk,
  clampLimits,
  dedupeFiles,
  fileFromMessage,
  forwardInBatches,
  isPdfDocument,
  parseFloodWait,
  safeFileName,
  scanForPdfs,
  TgFile,
} from '../src/lib/telegramCore';
import { TELEGRAM_TOOL_DEFS, telegramToolDefs } from '../src/lib/telegramTools';
import { startFindJob, waitForJob, getJob, _resetJobsForTests, formatJob } from '../src/lib/telegramJobs';

const pdfDoc = (name: string, size = 1048576, id = name) => ({
  id, size, mimeType: 'application/pdf', attributes: [{ className: 'DocumentAttributeFilename', fileName: name }],
});
const msg = (id: number, date: number, doc?: any, text = '') => ({ id, date, message: text, media: doc ? { document: doc } : undefined });

describe('pure helpers', () => {
  test('isPdfDocument: mime or extension', () => {
    expect(isPdfDocument({ mimeType: 'application/pdf' })).toBe(true);
    expect(isPdfDocument({ mimeType: 'application/octet-stream', attributes: [{ fileName: 'Notes.PDF' }] })).toBe(true);
    expect(isPdfDocument({ mimeType: 'application/zip', attributes: [{ fileName: 'a.zip' }] })).toBe(false);
    expect(isPdfDocument({ mimeType: 'text/plain', attributes: [{ fileName: 'pdf.txt' }] })).toBe(false);
    expect(isPdfDocument(null)).toBe(false);
  });
  test('clampLimits keeps files in 1..50 and parses dates', () => {
    expect(clampLimits({}).maxFiles).toBe(50);
    expect(clampLimits({ max_files: 999 }).maxFiles).toBe(50);
    expect(clampLimits({ max_files: 0 }).maxFiles).toBe(1);
    expect(clampLimits({ max_files: -5 }).maxFiles).toBe(1);
    expect(clampLimits({ max_files: '12' }).maxFiles).toBe(12);
    const l = clampLimits({ since: '2024-01-01', until: '2024-01-31' });
    expect(l.sinceTs).toBe(Date.parse('2024-01-01T00:00:00Z') / 1000);
    expect(l.untilTs).toBe(Date.parse('2024-01-31T23:59:59Z') / 1000);
    expect(() => clampLimits({ since: '2025-01-01', until: '2024-01-01' })).toThrow();
  });
  test('parseFloodWait', () => {
    expect(parseFloodWait(new Error('FLOOD_WAIT_45'))).toBe(45);
    expect(parseFloodWait({ errorMessage: 'FLOOD_WAIT_300' })).toBe(300);
    expect(parseFloodWait({ className: 'FloodWaitError', seconds: 12, message: 'A wait of 12 seconds is required' })).toBe(12);
    expect(parseFloodWait(new Error('CHANNEL_PRIVATE'))).toBeNull();
  });
  test('dedupeFiles by id or name+size', () => {
    const f = (n: string, s: number, id?: string) => ({ file_name: n, size_bytes: s, file_id: id });
    const out = dedupeFiles([f('a.pdf', 1, '1'), f('b.pdf', 2, '1'), f('A.pdf', 1, '9'), f('c.pdf', 3)]);
    expect(out.map(x => x.file_name)).toEqual(['a.pdf', 'c.pdf']);
  });
  test('safeFileName', () => {
    expect(safeFileName('../../etc/passwd')).toBe('_.._etc_passwd');
    expect(safeFileName('a\u202Eb\u0000c?.pdf')).toBe('abc_.pdf');
    expect(safeFileName('   ')).toBe('file.pdf');
    expect(safeFileName('x'.repeat(300) + '.pdf').length).toBeLessThanOrEqual(120);
    expect(safeFileName('x'.repeat(300) + '.pdf').endsWith('.pdf')).toBe(true);
  });
  test('fileFromMessage cuts caption and ignores non-PDF', () => {
    const f = fileFromMessage(msg(5, 1700000000, pdfDoc('Book.pdf', 2097152), 'x'.repeat(500)))!;
    expect(f.size_mb).toBe(2);
    expect(f.caption.length).toBeLessThanOrEqual(TGF.CAPTION_MAX + 1);
    expect(fileFromMessage(msg(6, 1, { mimeType: 'image/png' }))).toBeNull();
    expect(fileFromMessage(msg(7, 1))).toBeNull();
  });
  test('chunk', () => expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]));
});

/** Fake history: ids 1000..1, one PDF every 3rd id, newest first. */
const history = (n: number, every = 3) =>
  Array.from({ length: n }, (_, i) => {
    const id = n - i;
    return msg(id, 1_700_000_000 + id * 100, id % every === 0 ? pdfDoc(`doc-${id}.pdf`) : undefined);
  });

function fakeFetch(all: any[], opts: { filterWorks?: boolean; failWith?: any[]; perPage?: number } = {}) {
  const calls: any[] = [];
  const fails = [...(opts.failWith ?? [])];
  const fn = async (a: { offsetId: number; limit: number; filtered: boolean }) => {
    calls.push(a);
    if (fails.length) throw fails.shift();
    if (a.filtered && opts.filterWorks === false) throw new Error('FILTER_INVALID');
    let rows = all.filter(m => (a.offsetId ? m.id < a.offsetId : true));
    if (a.filtered) rows = rows.filter(m => m.media?.document);
    return rows.slice(0, opts.perPage ?? a.limit);
  };
  return { fn, calls };
}

describe('scanForPdfs (fake client)', () => {
  const sleeps: number[] = [];
  const sleep = async (ms: number) => { sleeps.push(ms); };
  beforeEach(() => { sleeps.length = 0; });

  test('pages 100 at a time, newest first, stops at max_files', async () => {
    const { fn, calls } = fakeFetch(history(3000));
    const r = await scanForPdfs({ limits: clampLimits({ max_files: 50 }) }, { fetchPage: fn, sleep });
    expect(r.files).toHaveLength(50);
    expect(r.stopped_reason).toBe('max_files');
    expect(r.files[0].message_id).toBeGreaterThan(r.files[49].message_id);
    expect(calls.every(c => c.limit === 100)).toBe(true);
    expect(r.next_offset).not.toBeNull();
    // 1 s between pages, never before the first one.
    expect(sleeps.every(ms => ms === 1000)).toBe(true);
    expect(sleeps.length).toBe(calls.length - 1);
  });

  test('reaches the end of a short history', async () => {
    const { fn } = fakeFetch(history(30));
    const r = await scanForPdfs({ limits: clampLimits({}) }, { fetchPage: fn, sleep });
    expect(r.files).toHaveLength(10);
    expect(r.stopped_reason).toBe('complete');
    expect(r.next_offset).toBeNull();
  });

  test('dedupes the same file posted twice', async () => {
    const all = [msg(3, 300, pdfDoc('same.pdf', 5, 'X')), msg(2, 200, pdfDoc('same.pdf', 5, 'X')), msg(1, 100, pdfDoc('other.pdf', 7, 'Y'))];
    const r = await scanForPdfs({ limits: clampLimits({}) }, { fetchPage: fakeFetch(all).fn, sleep });
    expect(r.files.map(f => f.file_name)).toEqual(['same.pdf', 'other.pdf']);
  });

  test('since stops the scan; until skips newer files', async () => {
    const all = history(60); // dates 1_700_000_100 .. 1_700_006_000
    const sinceTs = 1_700_000_000 + 30 * 100;
    const r = await scanForPdfs({ limits: { maxFiles: 50, sinceTs } }, { fetchPage: fakeFetch(all).fn, sleep });
    expect(r.stopped_reason).toBe('date_range');
    expect(Math.min(...r.files.map(f => f.message_id))).toBeGreaterThanOrEqual(30);
    const untilTs = 1_700_000_000 + 30 * 100;
    const r2 = await scanForPdfs({ limits: { maxFiles: 50, untilTs } }, { fetchPage: fakeFetch(all).fn, sleep });
    expect(Math.max(...r2.files.map(f => f.message_id))).toBeLessThanOrEqual(30);
  });

  test('FLOOD_WAIT <= 60 s is waited out, then the scan continues', async () => {
    const { fn } = fakeFetch(history(30), { failWith: [new Error('FLOOD_WAIT_20')] });
    const r = await scanForPdfs({ limits: clampLimits({}) }, { fetchPage: fn, sleep });
    expect(r.stopped_reason).toBe('complete');
    expect(sleeps).toContain(21_000);
  });

  test('FLOOD_WAIT > 60 s stops the scan and says how long', async () => {
    const { fn } = fakeFetch(history(30), { failWith: [new Error('FLOOD_WAIT_900')] });
    const r = await scanForPdfs({ limits: clampLimits({}) }, { fetchPage: fn, sleep });
    expect(r.stopped_reason).toBe('flood_wait');
    expect(r.detail).toContain('900');
    expect(sleeps).not.toContain(901_000);
  });

  test('filter not working: falls back to plain history, capped', async () => {
    const { fn, calls } = fakeFetch(history(2000, 20), { filterWorks: false });
    const r = await scanForPdfs({ limits: clampLimits({ max_files: 50 }) }, { fetchPage: fn, sleep });
    expect(r.used_fallback).toBe(true);
    expect(calls.some(c => !c.filtered)).toBe(true);
    expect(r.scanned_messages).toBeLessThanOrEqual(TGF.FALLBACK_MAX_MESSAGES);
    expect(r.stopped_reason).toBe('page_limit');
  });

  test('protected chat: files are skipped and counted, never returned', async () => {
    const r = await scanForPdfs({ limits: clampLimits({}) }, { fetchPage: fakeFetch(history(30)).fn, sleep, chatProtected: true });
    expect(r.files).toHaveLength(0);
    expect(r.skipped_protected).toBe(10);
  });

  test('cancel and resume from next_offset', async () => {
    const all = history(2000, 10);
    let n = 0;
    const r1 = await scanForPdfs({ limits: clampLimits({}) }, { fetchPage: fakeFetch(all, { perPage: 10 }).fn, sleep, isCancelled: () => ++n > 2 });
    expect(r1.stopped_reason).toBe('cancelled');
    const r2 = await scanForPdfs({ limits: clampLimits({}), startOffset: r1.next_offset!, seed: r1.files }, { fetchPage: fakeFetch(all, { perPage: 10 }).fn, sleep });
    expect(r2.files.length).toBe(50);
    expect(new Set(r2.files.map(f => f.message_id)).size).toBe(50);
  });

  test('query filters by name/caption in fallback mode', async () => {
    const all = [msg(3, 300, pdfDoc('physics.pdf')), msg(2, 200, pdfDoc('maths.pdf')), msg(1, 100, pdfDoc('x.pdf'), 'maths notes')];
    const r = await scanForPdfs({ limits: clampLimits({}), query: 'maths' }, { fetchPage: fakeFetch(all, { filterWorks: false }).fn, sleep });
    expect(r.files.map(f => f.file_name).sort()).toEqual(['maths.pdf', 'x.pdf']);
  });
});

describe('forwardInBatches', () => {
  const files = Array.from({ length: 25 }, (_, i) => ({ message_id: i + 1, file_name: `f${i}.pdf` }));
  test('batches of 10, 2 s apart, per-file result', async () => {
    const sizes: number[] = []; const sleeps: number[] = [];
    const out = await forwardInBatches(files, { forwardBatch: async ids => { sizes.push(ids.length); }, sleep: async ms => { sleeps.push(ms); } });
    expect(sizes).toEqual([10, 10, 5]);
    expect(sleeps).toEqual([2000, 2000]);
    expect(out.every(o => o.status === 'sent')).toBe(true);
  });
  test('long FLOOD_WAIT stops the rest and reports reasons', async () => {
    let call = 0;
    const out = await forwardInBatches(files, {
      forwardBatch: async () => { if (++call === 2) throw new Error('FLOOD_WAIT_500'); },
      sleep: async () => {},
    });
    expect(out.filter(o => o.status === 'sent')).toHaveLength(10);
    expect(out.filter(o => o.status === 'failed')).toHaveLength(10);
    expect(out.filter(o => o.status === 'skipped')).toHaveLength(5);
    expect(call).toBe(2);
  });
  test('never forwards more than 50 per run', async () => {
    const many = Array.from({ length: 60 }, (_, i) => ({ message_id: i + 1, file_name: 'x.pdf' }));
    const out = await forwardInBatches(many, { forwardBatch: async () => {}, sleep: async () => {} });
    expect(out.filter(o => o.status === 'sent')).toHaveLength(50);
    expect(out.filter(o => o.status === 'skipped')).toHaveLength(10);
  });
});

describe('background jobs', () => {
  beforeEach(() => _resetJobsForTests());
  const done = (files: TgFile[]) => ({ label: 'Chat', result: { files, scanned_pages: 1, scanned_messages: 5, next_offset: null, stopped_reason: 'complete' as const, skipped_protected: 0 } });
  test('job runs, can be waited on and reported', async () => {
    const f: TgFile = { message_id: 1, file_name: 'a.pdf', size_bytes: 1, size_mb: 1, date: '2024-01-01T00:00:00.000Z', caption: '' };
    const j = await startFindJob(async () => done([f]), { chat: '@abcd' });
    const fin = await waitForJob(j.id, 1000);
    expect(fin?.state).toBe('done');
    expect(formatJob(fin!)).toContain('a.pdf');
  });
  test('only one scan at a time', async () => {
    let release!: () => void;
    const gate = new Promise<void>(r => { release = () => r(); });
    const j = await startFindJob(async () => { await gate; return done([]); }, { chat: '@abcd' });
    await expect(startFindJob(async () => done([]), { chat: '@efgh' })).rejects.toThrow(/already running/);
    release();
    await waitForJob(j.id, 1000);
    expect(getJob(j.id)?.state).toBe('done');
  });
  test('failed scan is reported, not retried', async () => {
    const j = await startFindJob(async () => { throw new Error('boom'); }, { chat: '@abcd' });
    const fin = await waitForJob(j.id, 1000);
    expect(fin?.state).toBe('failed');
    expect(fin?.error).toBe('boom');
  });
});

describe('tool schemas', () => {
  const names = TELEGRAM_TOOL_DEFS.map(t => t.function.name);
  test('four new tools exist with required fields', () => {
    for (const n of ['telegram_search_public', 'telegram_find_files', 'telegram_forward_files', 'telegram_job_status']) {
      expect(names).toContain(n);
    }
    const req = (n: string) => (TELEGRAM_TOOL_DEFS.find(t => t.function.name === n)!.function.parameters as any).required;
    expect(req('telegram_search_public')).toEqual(['query']);
    expect(req('telegram_find_files')).toEqual(['chat']);
    expect(req('telegram_forward_files')).toEqual(['chat', 'message_ids']);
    expect(req('telegram_job_status')).toEqual(['job_id']);
  });
  test('forwarding is hidden unless sending is allowed', () => {
    const off = telegramToolDefs({ telegramAllowSend: false } as any).map(t => t.function.name);
    expect(off).not.toContain('telegram_forward_files');
    expect(off).toContain('telegram_find_files');
  });
  test('existing tools are unchanged', () => {
    expect(names.slice(0, 3)).toEqual(['telegram_chats', 'telegram_read', 'telegram_send']);
  });
});
