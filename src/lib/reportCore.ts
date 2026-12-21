/**
 * Saptahik report: shuddh hissa. Model ki zaroorat nahi; sab ankde seedhe jodkar
 * Devanagari me likhe jaate hain, isliye har baar bharosemand aur muft.
 *
 * Hisse: 1 padhai ke ghante, 2 sylabus ki pragati, 3 screen time (top 5 app),
 * 4 subah ke ब्रीफ. Naye feature jodne par yahin naya hissa badhega.
 */

import { fmtDur, topApps, type DayUsage } from './usageCore';
import { progress, remainingTopics, shortTopic, syllabusTopics, type DoneMap, type StudyLog } from './studyCore';

const DAY = ['रवि', 'सोम', 'मंगल', 'बुध', 'गुरु', 'शुक्र', 'शनि'];

const dow = (date: string) => {
  const [y, m, d] = date.split('-').map(Number);
  return DAY[new Date(y, m - 1, d).getDay()];
};

const bar = (minutes: number, maxMinutes: number, width = 12): string => {
  if (minutes <= 0 || maxMinutes <= 0) return '';
  return '█'.repeat(Math.max(1, Math.round((minutes / maxMinutes) * width)));
};

export interface ReportInput {
  /** hafte ke 7 din, purane se naye */
  dates: string[];
  study: StudyLog;
  done: DoneMap;
  /** is hafte ke din-wise screen time; jo din na mila use chhod do */
  usage: DayUsage[];
  /** screen time padhne ki anumati hai? */
  usageAllowed: boolean;
  /** subah ke brief jin dinon bane */
  briefDays: string[];
  /** dohrav aur galti ki copy ke ankde (na ho to ye hissa nahi aata) */
  revision?: { topicsAdded: number; mistakesAdded: number; mistakesTotal: number; dueToday: number };
}

export function buildWeeklyReport(r: ReportInput): string {
  const first = r.dates[0];
  const last = r.dates[r.dates.length - 1];
  const out: string[] = [`साप्ताहिक रिपोर्ट ${first} से ${last}`, ''];

  /* 1. padhai */
  const mins = r.dates.map(d => r.study[d]?.minutes ?? 0);
  const total = mins.reduce((a, b) => a + b, 0);
  const studied = mins.filter(m => m > 0).length;
  const max = Math.max(0, ...mins);
  out.push('1. पढ़ाई');
  if (!total) {
    out.push('- इस हफ़्ते पढ़ाई दर्ज नहीं हुई। चैट में बोलें "आज 3 घंटे पढ़ा" ताकि यहाँ दिखे।');
  } else {
    out.push(`- कुल ${fmtDur(total * 60_000)}, औसत रोज़ ${fmtDur((total / r.dates.length) * 60_000)}, ${studied} दिन पढ़ाई हुई।`);
    r.dates.forEach((d, i) => out.push(`  ${dow(d)} ${d.slice(5)}  ${fmtDur(mins[i] * 60_000).padEnd(14)} ${bar(mins[i], max)}`.trimEnd()));
    const bestI = mins.indexOf(max);
    out.push(`- सबसे अच्छा दिन: ${dow(r.dates[bestI])} (${fmtDur(max * 60_000)})।`);
    const skipped = r.dates.filter((_, i) => mins[i] === 0).map(d => dow(d));
    if (skipped.length) out.push(`- बिना पढ़ाई के दिन: ${skipped.join(', ')}।`);
  }
  out.push('');

  /* 2. sylabus */
  const topics = syllabusTopics();
  const prog = progress(r.done, topics);
  const doneThisWeek = topics.filter(t => r.done[t.id] && r.done[t.id] >= first && r.done[t.id] <= last);
  out.push('2. सिलेबस (सामान्य अध्ययन एक से चार)');
  out.push(`- ${prog.total} में से ${prog.done} विषय पूरे, यानी ${prog.pct} प्रतिशत।`);
  for (const p of prog.papers) out.push(`  ${p.name}: ${p.done}/${p.total} (${p.pct} प्रतिशत)`);
  if (doneThisWeek.length) {
    out.push('- इस हफ़्ते पूरे हुए:');
    for (const t of doneThisWeek) out.push(`  • ${shortTopic(t.text)} (${t.paperShort})`);
  } else {
    out.push('- इस हफ़्ते कोई विषय पूरा नहीं चिह्नित हुआ।');
  }
  const left = remainingTopics(r.done, 2, topics);
  if (left.length) {
    out.push('- आगे के बाक़ी विषय:');
    for (const t of left) out.push(`  • ${shortTopic(t.text)} (${t.paperShort})`);
  }
  out.push('');

  /* 3. screen time */
  out.push('3. स्क्रीन टाइम (सबसे ज़्यादा चलने वाले 5 ऐप)');
  if (!r.usageAllowed) {
    out.push('- फ़ोन की "यूसेज एक्सेस" अनुमति बंद है, इसलिए स्क्रीन टाइम नहीं मिला। ऐप के शेड्यूल पन्ने से चालू करें।');
  } else if (!r.usage.length) {
    out.push('- इस हफ़्ते का स्क्रीन टाइम दर्ज नहीं मिला।');
  } else {
    const all = r.usage.reduce((n, d) => n + d.totalMs, 0);
    topApps(r.usage, 5).forEach((a, i) => out.push(`  ${i + 1}. ${a.label}: ${fmtDur(a.ms)}`));
    out.push(`- सभी ऐप मिलाकर ${fmtDur(all)}, औसत रोज़ ${fmtDur(all / r.dates.length)}। ${r.usage.length} दिन का आँकड़ा मिला।`);
    out.push('- ध्यान दें: टीवी पर कास्ट करके की गई पढ़ाई फ़ोन के स्क्रीन टाइम में नहीं गिनी जाती, इसलिए पढ़ाई के घंटे ऊपर हाथ से दर्ज वाले हैं।');
  }
  out.push('');

  /* 4. subah ka brief */
  const brief = r.dates.filter(d => r.briefDays.includes(d)).length;
  out.push('4. सुबह का करेंट अफेयर्स ब्रीफ');
  out.push(`- ${r.dates.length} में से ${brief} दिन ब्रीफ बना।`);

  /* 5. dohrav aur galti ki copy */
  if (r.revision) {
    const v = r.revision;
    out.push('', '5. दोहराव और गलती की कॉपी');
    out.push(`- इस हफ़्ते दोहराव में ${v.topicsAdded} विषय जुड़े, कॉपी में ${v.mistakesAdded} नए गलत प्रश्न आए।`);
    out.push(`- कॉपी में कुल ${v.mistakesTotal} प्रश्न जमा हैं। आज दोहराने के लिए ${v.dueToday} बाक़ी।`);
  }
  return out.join('\n');
}
