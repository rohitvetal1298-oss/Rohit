import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  datesBefore,
  dayBounds,
  fmtDur,
  localDate,
  parseNativeUsage,
  pruneDays,
  sumApps,
  topApps,
  usageSummary,
  type DayUsage,
} from '../src/lib/usageCore';
import { addStudy, matchTopics, progress, remainingTopics, syllabusTopics, toMinutes } from '../src/lib/studyCore';
import { buildWeeklyReport } from '../src/lib/reportCore';
import { __resetScheduleCache, loadSchedules, nextRun } from '../src/lib/schedules';
import { disableTracker, enableTracker, trackerEnabled } from '../src/lib/trackerSchedules';
import { loadDone, loadStudy, logStudy, markTopicDone, studyStatusText, unmarkTopic } from '../src/lib/studyStore';
import { STUDY_TOOL_NAMES, executeStudyTool } from '../src/lib/studyTools';

const day = (date: string, apps: [string, string, number][], final = true): DayUsage => ({
  date,
  final,
  totalMs: apps.reduce((n, a) => n + a[2], 0),
  apps: apps.map(([pkg, label, ms]) => ({ pkg, label, ms })),
});
const H = 3_600_000;

describe('usageCore', () => {
  it('dates: local day bounds and the 7 days before a date', () => {
    expect(localDate(new Date(2026, 11, 14, 23, 59).getTime())).toBe('2026-12-14');
    const { start, end } = dayBounds('2026-12-14');
    expect(new Date(start).getHours()).toBe(0);
    expect(end - start).toBe(24 * H);
    expect(datesBefore('2026-12-20', 7)).toEqual(['2026-12-13', '2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19']);
    expect(datesBefore('2026-01-03', 3)).toEqual(['2025-12-31', '2026-01-01', '2026-01-02']);
  });

  it('reads the native JSON and survives garbage', () => {
    const r = parseNativeUsage('{"totalMs":5000,"apps":[{"pkg":"a","label":"A","ms":3000},{"pkg":"","ms":9},{"pkg":"b","ms":0}]}');
    expect(r.apps).toEqual([{ pkg: 'a', label: 'A', ms: 3000 }]);
    expect(parseNativeUsage('nope')).toEqual({ totalMs: 0, apps: [] });
  });

  it('sums an app across days and returns the top 5, biggest first', () => {
    const days = [
      day('2026-12-13', [['ig', 'Instagram', 2 * H], ['yt', 'YouTube', 1 * H], ['wa', 'WhatsApp', 0.5 * H]]),
      day('2026-12-14', [['yt', 'YouTube', 3 * H], ['ig', 'Instagram', 1 * H], ['a', 'A', 1], ['b', 'B', 2], ['c', 'C', 3], ['d', 'D', 4]]),
    ];
    const sum = sumApps(days);
    expect(sum[0]).toMatchObject({ pkg: 'yt', ms: 4 * H });
    expect(sum[1]).toMatchObject({ pkg: 'ig', ms: 3 * H });
    expect(topApps(days)).toHaveLength(5);
  });

  it('writes durations in Hindi', () => {
    expect(fmtDur(2 * H + 15 * 60_000)).toBe('2 घंटे 15 मिनट');
    expect(fmtDur(3 * H)).toBe('3 घंटे');
    expect(fmtDur(45 * 60_000)).toBe('45 मिनट');
    expect(fmtDur(20_000)).toBe('1 मिनट से कम');
    expect(fmtDur(0)).toBe('0 मिनट');
  });

  it('keeps only the newest days and summarises for the notification', () => {
    const m: Record<string, DayUsage> = {};
    for (let i = 1; i <= 70; i++) m[`2026-${String(Math.ceil(i / 28)).padStart(2, '0')}-${String(((i - 1) % 28) + 1).padStart(2, '0')}`] = day('x', []);
    expect(Object.keys(pruneDays(m, 60))).toHaveLength(60);
    expect(usageSummary(day('2026-12-14', [['ig', 'Instagram', 90 * 60_000]], false))).toContain('1. Instagram 1 घंटे 30 मिनट');
    expect(usageSummary(day('2026-12-14', []))).toContain('कोई ऐप');
  });
});

describe('studyCore', () => {
  it('lists the GS1 to GS4 syllabus with stable ids', () => {
    const t = syllabusTopics();
    expect(t.length).toBeGreaterThan(20);
    expect(new Set(t.map(x => x.paper))).toEqual(new Set(['gs1', 'gs2', 'gs3', 'gs4']));
    expect(new Set(t.map(x => x.id)).size).toBe(t.length);
  });

  it('adds study time per day and validates it', () => {
    let log = addStudy({}, '2026-12-14', 90, 'संविधान');
    log = addStudy(log, '2026-12-14', 30, 'संविधान');
    expect(log['2026-12-14']).toEqual({ minutes: 120, topics: ['संविधान'] });
    expect(() => addStudy(log, '2026-12-14', 0)).toThrow();
    expect(() => addStudy(log, '2026-12-14', 2000)).toThrow();
    expect(toMinutes(2.5, 10)).toBe(160);
    expect(toMinutes(undefined, 45)).toBe(45);
    expect(toMinutes('abc', undefined)).toBe(0);
  });

  it('matches a spoken topic to one syllabus line, or lists the candidates', () => {
    const t = syllabusTopics();
    const first = t.find(x => x.paper === 'gs2')!;
    const word = first.text.split(/\s+/).find(w => w.length > 3)!;
    const hits = matchTopics(`GS2 ${word}`);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every(h => h.paper === 'gs2')).toBe(true);
    expect(matchTopics('zzzz qqqq')).toEqual([]);
    expect(matchTopics('')).toEqual([]);
  });

  it('progress and remaining follow the done map', () => {
    const t = syllabusTopics();
    const done = { [t[0].id]: '2026-12-14', [t[1].id]: '2026-12-15' };
    const p = progress(done);
    expect(p.done).toBe(2);
    expect(p.total).toBe(t.length);
    expect(p.papers).toHaveLength(4);
    const left = remainingTopics(done, 2);
    expect(left.some(x => done[x.id as keyof typeof done])).toBe(false);
    expect(left.length).toBeLessThanOrEqual(8);
  });
});

describe('buildWeeklyReport', () => {
  const dates = datesBefore('2026-12-20', 7);
  const t = syllabusTopics();
  const base = {
    dates,
    study: { [dates[0]]: { minutes: 150, topics: [] }, [dates[2]]: { minutes: 90, topics: [] }, [dates[4]]: { minutes: 240, topics: [] } },
    done: { [t[0].id]: dates[1], [t[5].id]: '2026-01-01' },
    usage: [
      day(dates[0], [['ig', 'Instagram', 2.5 * H], ['yt', 'YouTube', 1 * H]]),
      day(dates[1], [['yt', 'YouTube', 2 * H], ['ig', 'Instagram', 1 * H], ['wa', 'WhatsApp', 0.5 * H]]),
    ],
    usageAllowed: true,
    briefDays: [dates[0], dates[1], dates[3], '2026-01-01'],
  };

  it('has the four sections with real numbers', () => {
    const r = buildWeeklyReport(base);
    expect(r).toContain(`साप्ताहिक रिपोर्ट ${dates[0]} से ${dates[6]}`);
    expect(r).toContain('कुल 8 घंटे'); // 150+90+240 = 480 minutes
    expect(r).toContain('3 दिन पढ़ाई हुई');
    expect(r).toContain('सबसे अच्छा दिन');
    expect(r).toContain('बिना पढ़ाई के दिन');
    expect(r).toContain(`${t.length} में से 2 विषय पूरे`);
    expect(r).toContain('1. Instagram: 3 घंटे 30 मिनट'); // 2.5h + 1h
    expect(r).toContain('2. YouTube: 3 घंटे'); // 1h + 2h
    expect(r).toContain('7 में से 3 दिन ब्रीफ बना');
    expect(r).toContain('टीवी पर कास्ट');
  });

  it('only counts topics finished inside the week as "this week"', () => {
    const r = buildWeeklyReport(base);
    expect(r).toContain(t[0].text.slice(0, 20));
    expect(r.split('इस हफ़्ते पूरे हुए:')[1].split('आगे के बाक़ी')[0]).not.toContain(t[5].text.slice(0, 25));
  });

  it('says so when there is no data or no permission', () => {
    const r = buildWeeklyReport({ ...base, study: {}, done: {}, usage: [], usageAllowed: false, briefDays: [] });
    expect(r).toContain('पढ़ाई दर्ज नहीं हुई');
    expect(r).toContain('यूसेज एक्सेस');
    expect(r).toContain('कोई विषय पूरा नहीं');
    expect(r).toContain('7 में से 0 दिन');
    const none = buildWeeklyReport({ ...base, usage: [] });
    expect(none).toContain('दर्ज नहीं मिला');
  });
});

describe('tracker schedules', () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
    __resetScheduleCache();
  });
  const NOW = new Date(2026, 11, 14, 8, 0).getTime(); // Monday

  it('creates the 6 PM job and the Sunday 6 AM job, once, and removes them', async () => {
    const made = await enableTracker(NOW);
    expect(made.map(s => s.kind)).toEqual(['screentime', 'weekly']);
    const [evening, weekly] = made;
    expect([evening.hour, evening.minute]).toEqual([18, 0]);
    expect(nextRun(evening, NOW)).toBe(new Date(2026, 11, 14, 18, 0).getTime());
    expect([weekly.hour, weekly.minute]).toEqual([6, 0]);
    expect(new Date(nextRun(weekly, NOW)!).getDay()).toBe(0); // Sunday
    expect(new Date(nextRun(weekly, NOW)!).getDate()).toBe(20);

    await enableTracker(NOW);
    expect((await loadSchedules()).filter(s => s.kind === 'screentime' || s.kind === 'weekly')).toHaveLength(2);
    expect(await trackerEnabled()).toBe(true);
    await disableTracker();
    expect(await trackerEnabled()).toBe(false);
    expect(await loadSchedules()).toHaveLength(0);
  });
});

describe('study store and chat tools', () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
  });

  it('logs time, adds to the same day, rejects a bad date', async () => {
    expect(await logStudy(60, 'GS2', '2026-12-14')).toBe(60);
    expect(await logStudy(30, undefined, '2026-12-14')).toBe(90);
    expect((await loadStudy())['2026-12-14'].topics).toEqual(['GS2']);
    await expect(logStudy(10, undefined, '14-12-2026')).rejects.toThrow();
  });

  it('marks a topic done only when one line matches, and can undo', async () => {
    const t = syllabusTopics().find(x => x.paper === 'gs3')!;
    const phrase = `GS3 ${t.text.split(/\s+/).slice(0, 3).join(' ')}`;
    const r = await markTopicDone(phrase, '2026-12-14');
    if (r.kind === 'done') {
      expect((await loadDone())[r.topics[0].id]).toBe('2026-12-14');
      expect(await unmarkTopic(phrase)).toBe(true);
      expect(Object.keys(await loadDone())).toHaveLength(0);
    } else {
      expect(r.kind).toBe('ambiguous'); // never a silent guess
      expect(Object.keys(await loadDone())).toHaveLength(0);
    }
    expect((await markTopicDone('zzzz qqqq')).kind).toBe('none');
  });

  it('chat tools: log, status, and a clear error for no duration', async () => {
    expect(STUDY_TOOL_NAMES.has('log_study')).toBe(true);
    const a = await executeStudyTool('log_study', { hours: 2, minutes: 30 });
    expect(a.content).toContain('2 घंटे 30 मिनट');
    await expect(executeStudyTool('log_study', {})).rejects.toThrow();
    const s = await executeStudyTool('study_status', {});
    expect(s.content).toContain('आज: 2 घंटे 30 मिनट');
    expect(await studyStatusText()).toContain('सिलेबस:');
    const m = await executeStudyTool('mark_topic_done', { topic: 'zzzz qqqq' });
    expect(m.content).toContain('No syllabus line matched');
  });
});
