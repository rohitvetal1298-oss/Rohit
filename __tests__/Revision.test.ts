import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  NOTEBOOK_TITLE,
  addDays,
  buildMistake,
  buildTopic,
  cardFor,
  dueOn,
  dueSummary,
  entryText,
  entryTitle,
  eventTimes,
  filterMistakes,
  findMistake,
  labelOptions,
  planSteps,
  renderNotebook,
  restartMistake,
  upcoming,
} from '../src/lib/revisionCore';
import { buildWeeklyReport } from '../src/lib/reportCore';
import { __resetScheduleCache, loadSchedules, nextRun } from '../src/lib/schedules';
import { REVISION_TOOL_NAMES, executeRevisionTool } from '../src/lib/revisionTools';
import { countRevisions, disableRevisionJob, enableRevisionJob, loadRevisions, saveMistake, saveTopic } from '../src/lib/revisionStore';
import { buildUpscPrompt } from '../src/lib/upscCore';
import { DEFAULT_SETTINGS } from '../src/types';

const NOW = new Date(2026, 11, 14, 9, 0).getTime();
const TODAY = '2026-12-14';
const settings: any = { ...DEFAULT_SETTINGS, toolsTasks: false, toolsCalendar: false, toolsDrive: false };

const mcq = {
  question: 'अनुच्छेद 21 किससे संबंधित है?',
  options: ['जीवन और दैहिक स्वतंत्रता', 'समानता', 'शोषण के विरुद्ध', 'संवैधानिक उपचार'],
  yours: 'समानता',
  correct: 'जीवन और दैहिक स्वतंत्रता',
  why: 'अनुच्छेद 21 जीवन और दैहिक स्वतंत्रता की रक्षा करता है।',
  paper: 'सामान्य अध्ययन दो',
};

describe('plan', () => {
  it('adds days across month and year ends', () => {
    expect(addDays('2026-12-14', 1)).toBe('2026-12-15');
    expect(addDays('2026-12-14', 30)).toBe('2027-01-13');
    expect(addDays('2026-02-27', 7)).toBe('2026-03-06');
    expect(planSteps(TODAY).map(s => [s.day, s.due])).toEqual([[1, '2026-12-15'], [7, '2026-12-21'], [30, '2027-01-13']]);
  });
});

describe('topic item', () => {
  it('needs a title and a real card, keeps at most three', () => {
    expect(() => buildTopic({ title: ' ', cards: [{ q: 'a', a: 'b' }], now: NOW, created: TODAY })).toThrow();
    expect(() => buildTopic({ title: 'x', cards: [{ q: 'a', a: '' }], now: NOW, created: TODAY })).toThrow();
    const t = buildTopic({ title: 'संघवाद', cards: [1, 2, 3, 4].map(i => ({ q: `q${i}`, a: `a${i}` })), now: NOW, created: TODAY });
    expect(t.cards).toHaveLength(3);
    expect(t.steps).toHaveLength(3);
  });

  it('uses card 1, 2, 3 on day 1, 7, 30 and repeats the last when fewer exist', () => {
    const t3 = buildTopic({ title: 't', cards: [{ q: 'q1', a: 'a1' }, { q: 'q2', a: 'a2' }, { q: 'q3', a: 'a3' }], now: NOW, created: TODAY });
    expect([0, 1, 2].map(i => cardFor(t3, i).q)).toEqual(['q1', 'q2', 'q3']);
    const t1 = buildTopic({ title: 't', cards: [{ q: 'only', a: 'a' }], now: NOW, created: TODAY });
    expect([0, 1, 2].map(i => cardFor(t1, i).q)).toEqual(['only', 'only', 'only']);
  });

  it('entry shows the question first and the answer lower, with the day in the title', () => {
    const t = buildTopic({ title: 'संघवाद', paper: 'सामान्य अध्ययन दो', cards: [{ q: 'संघवाद क्या है?', a: 'शक्तियों का बँटवारा' }], now: NOW, created: TODAY });
    expect(entryTitle(t, t.steps[1])).toBe('🔁 7 दिन बाद दोहराओ: संघवाद');
    const text = entryText(t, 1);
    expect(text.indexOf('संघवाद क्या है?')).toBeLessThan(text.indexOf('उत्तर: शक्तियों का बँटवारा'));
    expect(text).toContain('पेपर: सामान्य अध्ययन दो');
  });
});

describe('mistake item and notebook', () => {
  it('validates, labels the options and keeps answer + reason on the card', () => {
    expect(() => buildMistake({ ...mcq, options: ['एक'], now: NOW, created: TODAY })).toThrow();
    expect(() => buildMistake({ ...mcq, correct: '', now: NOW, created: TODAY })).toThrow();
    expect(() => buildMistake({ ...mcq, question: '', now: NOW, created: TODAY })).toThrow();
    const m = buildMistake({ ...mcq, now: NOW, created: TODAY });
    expect(m.cards[0].q).toContain('(a) जीवन और दैहिक स्वतंत्रता');
    expect(m.cards[0].q).toContain('(d) संवैधानिक उपचार');
    expect(m.cards[0].a).toContain('जीवन और दैहिक स्वतंत्रता');
    expect(m.cards[0].a).toContain('अनुच्छेद 21');
    expect(labelOptions(['(a) x', '(b) y'])).toEqual(['(a) x', '(b) y']);
  });

  it('finds the same question again and restarts the cycle with a higher count', () => {
    const first = buildMistake({ ...mcq, now: NOW, created: TODAY });
    const idx = findMistake([first], `  ${mcq.question.toUpperCase()}!! `);
    expect(idx).toBe(0);
    const later = buildMistake({ ...mcq, now: NOW, created: '2026-12-20' });
    const re = restartMistake(first, later);
    expect(re.id).toBe(first.id);
    expect(re.mistake!.times).toBe(2);
    expect(re.steps[0].due).toBe('2026-12-21');
    expect(findMistake([first], 'बिल्कुल अलग सवाल')).toBe(-1);
  });

  it('renders the notebook grouped by paper, newest first', () => {
    const a = buildMistake({ ...mcq, now: NOW, created: '2026-12-10' });
    const b = buildMistake({ ...mcq, question: 'GST परिषद का अध्यक्ष कौन?', options: ['वित्त मंत्री', 'प्रधानमंत्री'], correct: 'वित्त मंत्री', paper: 'सामान्य अध्ययन तीन', now: NOW + 1, created: '2026-12-12' });
    const text = renderNotebook([a, b], TODAY);
    expect(text.startsWith(NOTEBOOK_TITLE)).toBe(true);
    expect(text).toContain('कुल 2 प्रश्न');
    expect(text).toContain('== सामान्य अध्ययन दो (1) ==');
    expect(text).toContain('== सामान्य अध्ययन तीन (1) ==');
    expect(text.indexOf('सामान्य अध्ययन तीन (1)')).toBeLessThan(text.indexOf('सामान्य अध्ययन दो (1)'));
    expect(text).toContain('आपका उत्तर: समानता');
    expect(text).toContain('दोहराव: 2026-12-11, 2026-12-17, 2027-01-09');
    expect(renderNotebook([], TODAY)).toContain('कोई गलत प्रश्न जमा नहीं');
  });

  it('filters by paper and words', () => {
    const a = buildMistake({ ...mcq, now: NOW, created: '2026-12-10' });
    const b = buildMistake({ ...mcq, question: 'GST परिषद?', options: ['x', 'y'], correct: 'x', paper: 'सामान्य अध्ययन तीन', now: NOW, created: '2026-12-12' });
    expect(filterMistakes([a, b], { paper: 'तीन' })).toHaveLength(1);
    expect(filterMistakes([a, b], { query: 'अनुच्छेद' })).toHaveLength(1);
    expect(filterMistakes([a, b])[0]).toBe(b);
  });
});

describe('due today and calendar times', () => {
  it('lists the steps due on a date and counts the next week', () => {
    const t = buildTopic({ title: 'संघवाद', cards: [{ q: 'q', a: 'a' }], now: NOW, created: TODAY });
    expect(dueOn([t], '2026-12-15')).toHaveLength(1);
    expect(dueOn([t], '2026-12-16')).toHaveLength(0);
    expect(upcoming([t], TODAY, 7)).toBe(2); // day 1 and day 7
    expect(dueSummary([])).toContain('कोई दोहराव बाक़ी नहीं');
    expect(dueSummary(dueOn([t], '2026-12-15'))).toContain('आज दोहराने हैं 1');
  });

  it('puts the Calendar event at 07:30 for 15 minutes with the local offset', () => {
    expect(eventTimes('2026-12-15', -330)).toEqual({ start: '2026-12-15T07:30:00+05:30', end: '2026-12-15T07:45:00+05:30' });
    expect(eventTimes('2026-12-15', 300).start).toBe('2026-12-15T07:30:00-05:00');
  });
});

describe('store and chat tools (no Google connected)', () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
    __resetScheduleCache();
  });

  it('still saves the item locally and says reminders will be retried', async () => {
    const { item, result } = await saveTopic(settings, { title: 'संघवाद', cards: [{ q: 'q', a: 'a' }] }, NOW);
    expect(result.created).toBe(0);
    expect(result.pending).toBe(3);
    expect((await loadRevisions())[0].id).toBe(item.id);
  });

  it('a repeated wrong MCQ restarts one item instead of adding a second', async () => {
    await saveMistake(settings, { question: mcq.question, options: mcq.options, correct: mcq.correct, why: mcq.why }, NOW);
    const r = await saveMistake(settings, { question: mcq.question, options: mcq.options, correct: mcq.correct }, NOW + 86_400_000 * 6);
    expect(r.repeat).toBe(true);
    const all = await loadRevisions();
    expect(all).toHaveLength(1);
    expect(all[0].mistake!.times).toBe(2);
    expect(r.notebook).toContain('ड्राइव'); // Drive not connected: reported, not hidden
  });

  it('tools: save, list, due', async () => {
    expect(['save_revision_topic', 'save_mistake', 'list_mistakes', 'revision_due'].every(n => REVISION_TOOL_NAMES.has(n))).toBe(true);
    const a = await executeRevisionTool('save_mistake', { question: mcq.question, options: mcq.options, correct_answer: mcq.correct, your_answer: mcq.yours, paper: mcq.paper }, settings);
    expect(a.content).toContain('Added to the mistake notebook');
    expect(a.content).toContain('not connected');
    const l = await executeRevisionTool('list_mistakes', {}, settings);
    expect(l.content).toContain(mcq.question);
    expect(l.content).toContain('user chose: समानता');
    const d = await executeRevisionTool('revision_due', {}, settings);
    expect(d.content).toContain('Next 7 days: 2');
    await expect(executeRevisionTool('save_mistake', { question: 'q', options: ['a'], correct_answer: 'a' }, settings)).rejects.toThrow();
    await expect(executeRevisionTool('save_revision_topic', { title: 't', cards: [] }, settings)).rejects.toThrow();
  });

  it('the 7 AM job is created once and removed', async () => {
    const s = await enableRevisionJob(NOW);
    expect(s.kind).toBe('revision');
    expect([s.hour, s.minute]).toEqual([7, 0]);
    expect(nextRun(s, NOW)).toBe(new Date(2026, 11, 15, 7, 0).getTime());
    await enableRevisionJob(NOW);
    expect((await loadSchedules()).filter(x => x.kind === 'revision')).toHaveLength(1);
    await disableRevisionJob();
    expect(await loadSchedules()).toHaveLength(0);
  });
});

describe('report and persona', () => {
  it('weekly report has a 5th section only when counts are given', () => {
    const base = { dates: ['2026-12-13', '2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19'], study: {}, done: {}, usage: [], usageAllowed: true, briefDays: [] };
    expect(buildWeeklyReport(base)).not.toContain('5. दोहराव');
    const items = [buildTopic({ title: 't', cards: [{ q: 'q', a: 'a' }], now: NOW, created: '2026-12-14' }), buildMistake({ ...mcq, now: NOW, created: '2026-12-15' })];
    const counts = countRevisions(items, base.dates, '2026-12-16');
    expect(counts).toEqual({ topicsAdded: 1, mistakesAdded: 1, mistakesTotal: 1, dueToday: 1 });
    const r = buildWeeklyReport({ ...base, revision: counts });
    expect(r).toContain('5. दोहराव और गलती की कॉपी');
    expect(r).toContain('1 विषय जुड़े, कॉपी में 1 नए गलत प्रश्न');
  });

  it('the UPSC persona knows when to save a revision or a mistake', () => {
    const p = buildUpscPrompt();
    expect(p).toContain('गलती की कॉपी');
    expect(p).toContain('दोहराव');
  });
});
