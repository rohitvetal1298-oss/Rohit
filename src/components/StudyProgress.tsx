import React, { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { useTheme } from '../theme';
import { progress } from '../lib/studyCore';
import { loadDone, loadStudy } from '../lib/studyStore';
import { gapSummary } from '../lib/studySmart';

/** Drawer ke andar ka progress: syllabus, padhai ka samay, galtiyan, aaj ka revision. */
export function StudyProgress() {
  const { colors } = useTheme();
  const [data, setData] = useState<any>(null);
  useEffect(() => {
    Promise.all([loadDone(), loadStudy(), gapSummary()]).then(([done, log, gaps]) => {
      const week = Object.keys(log).sort().filter(d => Date.now() - Date.parse(d) < 7 * 86400000);
      setData({ syllabus: progress(done), minutes: week.reduce((n, d) => n + (log[d]?.minutes ?? 0), 0), gaps });
    }).catch(() => {});
  }, []);
  if (!data) return null;
  const text = { color: colors.text, paddingVertical: 4 };
  const head = { ...text, fontWeight: '700' as const, fontSize: 16 };
  const bar = (label: string, pct: number) => (
    <View key={label}>
      <Text style={text}>{label}: {pct}%</Text>
      <View style={{ height: 6, borderRadius: 3, backgroundColor: colors.border }}>
        <View style={{ height: 6, borderRadius: 3, width: `${pct}%`, backgroundColor: colors.text }} />
      </View>
    </View>
  );
  const { syllabus, minutes, gaps } = data;
  return (
    <View>
      <Text style={head}>📊 Progress</Text>
      {bar('Mains GS kul', syllabus.pct)}
      {syllabus.papers.map((p: any) => bar(p.name, p.pct))}
      <Text style={text}>Pichhle 7 din: {Math.floor(minutes / 60)} ghante {minutes % 60} minute</Text>
      <Text style={head}>Kamzor topic</Text>
      {gaps.weak.length ? gaps.weak.map(([t, n]: [string, number]) => <Text key={t} style={text}>• {t}: {n} galti</Text>)
        : <Text style={text}>Abhi koi saved galti nahi.</Text>}
      <Text style={head}>Aaj revise karein ({gaps.due.length})</Text>
      {gaps.due.map((g: string, i: number) => <Text key={i} style={text}>• {g}</Text>)}
    </View>
  );
}
