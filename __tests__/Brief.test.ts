import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  BRIEF_FEEDS,
  BRIEF_SYSTEM,
  appendSources,
  buildBriefPrompt,
  cleanText,
  dateLabel,
  fallbackBrief,
  parseRss,
  pickFresh,
  splitForTelegram,
  trimSeen,
  BriefItem,
} from '../src/lib/briefCore';
import { __resetScheduleCache, loadSchedules, nextRun } from '../src/lib/schedules';
import { disableBriefSchedule, enableBriefSchedule, findBriefSchedule } from '../src/lib/morningBrief';

const NOW = new Date(2026, 11, 14, 5, 0, 0, 0).getTime(); // 14 Dec 2026, 05:00 local

const RSS = `<?xml version="1.0"?><rss><channel>
<item><title><![CDATA[RBI keeps repo rate &amp; stance unchanged]]></title>
<link>https://www.thehindu.com/a1.ece</link>
<pubDate>Sun, 13 Dec 2026 20:00:00 +0530</pubDate>
<description><![CDATA[<p>The MPC <b>kept</b> the rate at 5.25%.</p>]]></description></item>
<item><title>Old story</title><link>https://www.thehindu.com/old.ece</link>
<pubDate>Mon, 01 Jun 2026 10:00:00 +0530</pubDate><description>x</description></item>
<item><title>No link here</title><description>broken</description></item>
</channel></rss>`;

describe('parseRss', () => {
  it('reads items, cleans CDATA / entities / tags, skips broken ones', () => {
    const items = parseRss(RSS, 'द हिंदू');
    expect(items).toHaveLength(2);
    expect(items[0].title).toBe('RBI keeps repo rate & stance unchanged');
    expect(items[0].summary).toBe('The MPC kept the rate at 5.25%.');
    expect(items[0].link).toBe('https://www.thehindu.com/a1.ece');
    expect(items[0].at).toBeGreaterThan(0);
  });

  it('reads Atom entries and survives garbage', () => {
    const atom = `<feed><entry><title>T</title><link href="https://x.in/1"/><updated>2026-12-13T10:00:00Z</updated><summary>S</summary></entry></feed>`;
    expect(parseRss(atom, 's')[0].link).toBe('https://x.in/1');
    expect(parseRss('', 's')).toEqual([]);
    expect(parseRss('<html>nope</html>', 's')).toEqual([]);
    expect(parseRss(undefined as any, 's')).toEqual([]);
  });

  it('cleanText decodes double-escaped markup', () => {
    expect(cleanText('&lt;p&gt;a &amp;amp; b&lt;/p&gt;')).toBe('a & b');
  });
});

describe('pickFresh', () => {
  const mk = (title: string, link: string, hoursAgo: number, source = 's'): BriefItem => ({
    source,
    title,
    link,
    at: NOW - hoursAgo * 3_600_000,
    summary: '',
  });

  it('drops stale, already-seen and duplicate-title items, newest first', () => {
    const out = pickFresh(
      [
        mk('Old', 'https://a/old', 72),
        mk('Seen', 'https://a/seen', 2),
        mk('Same title!', 'https://a/1', 3),
        mk('same   title', 'https://a/2', 4),
        mk('Fresh', 'https://a/fresh', 1),
      ],
      NOW,
      { seen: ['https://a/seen'] },
    );
    expect(out.map(i => i.link)).toEqual(['https://a/fresh', 'https://a/1']);
  });

  it('keeps undated items and caps per source', () => {
    const many = Array.from({ length: 30 }, (_, i) => mk(`t${i}`, `https://a/${i}`, 1));
    expect(pickFresh(many, NOW, { perSource: 5 })).toHaveLength(5);
    expect(pickFresh([{ source: 's', title: 'u', link: 'https://u', at: 0, summary: '' }], NOW)).toHaveLength(1);
  });
});

describe('brief prompt and output', () => {
  const items: BriefItem[] = [
    { source: 'पीआईबी', title: 'Cabinet approves X', link: 'https://pib/1', at: NOW, summary: 'details' },
    { source: 'द हिंदू', title: 'Y report', link: 'https://hindu/2', at: NOW, summary: '' },
  ];

  it('prompt numbers the items, names all four GS papers and bans outside facts', () => {
    const p = buildBriefPrompt(items, '2026-12-14');
    expect(p).toContain('[1] पीआईबी | Cabinet approves X | details');
    expect(p).toContain('[2] द हिंदू | Y report');
    for (const gs of ['सामान्य अध्ययन एक', 'सामान्य अध्ययन दो', 'सामान्य अध्ययन तीन', 'सामान्य अध्ययन चार']) {
      expect(p).toContain(gs);
    }
    expect(p).toContain('सूची में नहीं है वह अपनी याद से न जोड़ें');
    expect(BRIEF_SYSTEM).toContain('275 अंक');
  });

  it('the instructions we write have no Latin letters (the app speaks Devanagari only)', () => {
    const instructions = buildBriefPrompt([], '2026-12-14').split('ख़बरें:')[0];
    expect(instructions.replace(/\d{4}-\d{2}-\d{2}/, '').match(/[A-Za-z]/g)).toBeNull();
  });

  it('appends sources only for cited, valid numbers', () => {
    const out = appendSources('सुर्ख़ी [2] और [1] और [9] और [2]', items);
    expect(out).toContain('स्रोत');
    expect(out).toContain('[1] पीआईबी: https://pib/1');
    expect(out).toContain('[2] द हिंदू: https://hindu/2');
    expect(out.split('स्रोत\n')[1]).not.toContain('[9]');
    expect(appendSources('कोई क्रमांक नहीं', items)).toBe('कोई क्रमांक नहीं');
  });

  it('fallback still lists headlines with links and says why', () => {
    const f = fallbackBrief(items, '2026-12-14', 'कुंजी नहीं');
    expect(f).toContain('कुंजी नहीं');
    expect(f).toContain('https://pib/1');
  });

  it('dateLabel uses the local date', () => {
    expect(dateLabel(new Date(2026, 0, 5, 0, 10))).toBe('2026-01-05');
  });

  it('has the sources the user asked for', () => {
    const urls = BRIEF_FEEDS.map(f => f.url).join(' ');
    expect(urls).toContain('thehindu.com');
    expect(urls).toContain('pib.gov.in');
  });
});

describe('splitForTelegram', () => {
  it('keeps short text whole', () => {
    expect(splitForTelegram('नमस्ते')).toEqual(['नमस्ते']);
    expect(splitForTelegram('   ')).toEqual([]);
  });

  it('splits long text on paragraph borders, every part within Telegram limit', () => {
    const para = 'क'.repeat(900);
    const text = Array.from({ length: 12 }, () => para).join('\n\n');
    const parts = splitForTelegram(text);
    expect(parts.length).toBeGreaterThan(2);
    for (const p of parts) expect(p.length).toBeLessThanOrEqual(4096);
    expect(parts[0].startsWith(`(1/${parts.length})`)).toBe(true);
    expect(parts.join('').split('क').length - 1).toBe(12 * 900);
  });

  it('cuts a single huge paragraph instead of failing', () => {
    const parts = splitForTelegram('ख'.repeat(9000));
    for (const p of parts) expect(p.length).toBeLessThanOrEqual(4096);
    expect(parts.join('').split('ख').length - 1).toBe(9000);
  });
});

describe('trimSeen', () => {
  it('appends new links, drops repeats and caps the list', () => {
    expect(trimSeen(['a', 'b'], ['b', 'c'])).toEqual(['a', 'b', 'c']);
    const big = Array.from({ length: 600 }, (_, i) => `l${i}`);
    expect(trimSeen(big, ['new'], 500)).toHaveLength(500);
    expect(trimSeen(big, ['new'], 500).pop()).toBe('new');
  });
});

describe('brief schedule', () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
    __resetScheduleCache();
  });

  it('creates one daily job of kind brief and replaces it on a new time', async () => {
    const a = await enableBriefSchedule('06:30', NOW);
    expect(a.kind).toBe('brief');
    expect(a.repeat).toBe('daily');
    expect([a.hour, a.minute]).toEqual([6, 30]);
    expect(nextRun(a, NOW)).toBe(new Date(2026, 11, 14, 6, 30).getTime());

    const b = await enableBriefSchedule('7:15', NOW);
    const list = await loadSchedules();
    expect(list.filter(s => s.kind === 'brief')).toHaveLength(1);
    expect([b.hour, b.minute]).toEqual([7, 15]);
    expect((await findBriefSchedule())?.id).toBe(b.id);
  });

  it('rejects a bad time and can be switched off', async () => {
    await expect(enableBriefSchedule('सुबह', NOW)).rejects.toThrow();
    await enableBriefSchedule('06:00', NOW);
    await disableBriefSchedule();
    expect(await findBriefSchedule()).toBeUndefined();
  });
});
