import { KeyScheduler } from '../src/lib/docsum/keyScheduler';
import { clampWords, sectionCount, parseOutline, writeReport, type Complete } from '../src/lib/longPdfCore';
import { pickKey, markGood, resetKeyPool } from '../src/lib/keyPool';

const KEYS = Array.from({ length: 10 }, (_, i) => `AIzaKey${String(i).padStart(10, '0')}`);
const nosleep = () => Promise.resolve();

const outlineJson = (n: number) =>
  JSON.stringify({
    title: 'भारतीय संविधान',
    sections: Array.from({ length: n }, (_, i) => ({ heading: `भाग ${i + 1}`, points: ['क', 'ख'] })),
  });

describe('long PDF writer', () => {
  it('sizes the document sensibly', () => {
    expect(clampWords(undefined)).toBe(3000);
    expect(clampWords(99999)).toBe(8000);
    expect(clampWords(10)).toBe(400);
    expect(sectionCount(3000)).toBe(7);
    expect(sectionCount(400)).toBe(3);
  });

  it('reads an outline wrapped in fences and chatter', () => {
    const o = parseOutline('Sure!\n```json\n' + outlineJson(4) + '\n```');
    expect(o?.sections).toHaveLength(4);
    expect(parseOutline('nope')).toBeNull();
    expect(parseOutline('{"sections":[{"heading":"only one"}]}')).toBeNull();
  });

  it('spreads the sections over many keys, all sections in order', async () => {
    const hits: Record<string, number> = {};
    const complete: Complete = async (key, req) => {
      hits[key] = (hits[key] ?? 0) + 1;
      await new Promise(r => setTimeout(r, 5));
      if (req.json) return { text: outlineJson(7), tokens: 100 };
      const m = req.prompt.match(/Write ONLY section (\d+)/);
      return { text: `## भाग ${m![1]}\nlorem ipsum dolor sit amet`, tokens: 500 };
    };
    const sched = new KeyScheduler(KEYS, { sleep: nosleep });
    const r = await writeReport({ topic: 'संविधान', words: 3000 }, sched, complete, { sleep: nosleep });
    expect(r.sections).toBe(7);
    expect(r.markdown.indexOf('## भाग 1')).toBeLessThan(r.markdown.indexOf('## भाग 7'));
    // 1 outline + 7 sections = 8 calls and no key took more than 1 (10 keys, least-loaded first)
    expect(Object.values(hits).reduce((a, b) => a + b, 0)).toBe(8);
    expect(Math.max(...Object.values(hits))).toBe(1);
    expect(r.keysUsed).toBe(8);
  });

  it('moves a section to another key when one key hits its quota', async () => {
    let first = true;
    const bad = KEYS[0];
    const seen = new Set<string>();
    const complete: Complete = async (key, req) => {
      seen.add(key);
      if (key === bad) {
        const e: any = new Error('quota');
        e.status = 429;
        e.raw = 'RESOURCE_EXHAUSTED retry in 30s';
        throw e;
      }
      if (req.json) return { text: outlineJson(4), tokens: 10 };
      first = false;
      return { text: '## s\nbody text here', tokens: 10 };
    };
    const sched = new KeyScheduler(KEYS.slice(0, 3), { sleep: nosleep });
    const r = await writeReport({ topic: 't', words: 1800 }, sched, complete, { sleep: nosleep });
    expect(r.sections).toBe(4);
    expect(first).toBe(false);
    expect(r.keysUsed).toBe(2); // the limited key served nothing
  });

  it('fails clearly when every key is bad', async () => {
    const complete: Complete = async () => {
      const e: any = new Error('bad');
      e.status = 403;
      e.raw = 'API_KEY_INVALID';
      throw e;
    };
    const sched = new KeyScheduler(KEYS.slice(0, 2), { sleep: nosleep });
    await expect(writeReport({ topic: 't' }, sched, complete, { sleep: nosleep })).rejects.toThrow();
  });
});

describe('chat key rotation is round-robin', () => {
  beforeEach(async () => {
    await resetKeyPool();
  });

  it('each request starts one key after the previous one', async () => {
    const order: string[] = [];
    for (let i = 0; i < 12; i++) {
      const k = (await pickKey(KEYS, 'm1', new Set()))!;
      markGood('m1', k);
      order.push(k);
    }
    expect(order.slice(0, 10)).toEqual(KEYS);
    expect(order[10]).toBe(KEYS[0]);
    expect(new Set(order).size).toBe(10);
  });
});
