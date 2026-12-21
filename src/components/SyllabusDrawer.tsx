import React, { useEffect, useState } from 'react';
import { Modal, Pressable, ScrollView, Switch, Text, View } from 'react-native';
import { UPSC_PRELIMS } from '../lib/upscPrelims';
import { StudyProgress } from './StudyProgress';
import { useTheme } from '../theme';
import type { Settings } from '../types';
import { UPSC_MAINS } from '../lib/upscCore';
import { PYQ_STAGES, Material, indexMissing, listMaterials, removeMaterial, setStudyMode, studyModeOn } from '../lib/studyMode';
import { STUDY_PAPERS } from '../lib/studySubjects';
import { QState, clearFinished, enqueueFiles, onQueue, removeQueued, retryFailed, runQueue, stopQueue } from '../lib/studyQueue';
import { requestBatteryExemption } from '../lib/assistant';

export function SyllabusDrawer({ settings }: { settings: Settings }) {
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const [on, setOn] = useState(studyModeOn());
  const [list, setList] = useState<Material[]>([]);
  const [paper, setPaper] = useState('');
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [group, setGroup] = useState('GS1');
  const [q, setQ] = useState<QState>({ items: [], running: false, line: '' });
  useEffect(() => onQueue(st => { setQ(st); if (!st.running) refresh(); }), []);
  useEffect(() => { if (q.running) refresh(); }, [q.line]);
  const refresh = () => listMaterials().then(setList);
  useEffect(() => { if (open) { setOn(studyModeOn()); refresh(); indexMissing(settings); } }, [open]);
  const c = colors as any;
  const text = { color: c.text, paddingVertical: 6 };
  const head = { ...text, fontWeight: '700' as const, fontSize: 16 };
  const link = { color: c.accent ?? c.primary ?? c.text, paddingVertical: 6 };
  // Files go into the queue; nothing is read until "Shuru karo", so many subjects can be filled first.
  const add = async (s: string, k: Material['kind']) => {
    setError(''); setNote('');
    try {
      const r = await enqueueFiles(s, k);
      setNote([r.added.length && `➕ Queue me judi (${s}): ${r.added.join(', ')}`, r.skipped.length && `↩️ Pehle se hai: ${r.skipped.join(', ')}`].filter(Boolean).join('\n'));
    } catch (e: any) { setError(String(e?.message ?? e)); }
  };
  const start = () => { setError(''); runQueue(settings).catch(e => setError(String(e?.message ?? e))); };
  const count = (st: string) => q.items.filter(i => i.status === st).length;
  const size = (b?: number) => (b ? ` · ${b >= 1048576 ? `${(b / 1048576).toFixed(0)} MB` : `${Math.round(b / 1024)} KB`}` : '');
  const files = (subject: string, icon?: string) => list.filter(m => m.subject === subject).map(m => (
    <Text key={m.id} style={text} onLongPress={() => { if (!q.running) removeMaterial(m.id).then(refresh); }}>
      {icon ?? (m.kind === 'book' ? '📕' : m.kind === 'pyq' ? '📄' : '📝')} {m.name}{size(m.size)}
      {m.partial ? ` (adhoora ${m.have?.length ?? 0}/${m.parts} — wahi file phir chunein)` : ''}
    </Text>
  ));
  return (
    <>
      <Pressable onPress={() => setOpen(true)} accessibilityLabel="Syllabus"><Text style={head}>📚 Syllabus & Study Mode ›</Text></Pressable>
      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <View style={{ flex: 1, flexDirection: 'row', backgroundColor: '#0008' }}>
          <ScrollView style={{ width: '86%', flexGrow: 0, backgroundColor: c.background ?? c.bg }} contentContainerStyle={{ padding: 16, paddingTop: 48 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
              <Text style={head}>Study Mode</Text>
              <Switch value={on} onValueChange={v => { setOn(v); setStudyMode(v); }} />
            </View>
            {open && <StudyProgress />}
                        {!!note && <Text style={text}>{note}</Text>}
            {!!error && <Text style={text}>⚠️ {error}</Text>}
            <Text style={head}>📤 Upload queue (raat ko chalane ke liye)</Text>
            <Text style={text}>1) Neeche har subject me ＋ se kitni bhi files chunein. 2) "Shuru karo" dabayein. 3) Phone charging par rakh kar screen off kar dein; notification me "Study material upload" dikhega. Subah tak sab ban jaata hai.</Text>
            <Text style={text}>Intezaar: {count('pending')} · Chal rahi: {count('running')} · Ho gayi: {count('done')} · Fail: {count('failed')}</Text>
            {!!q.line && <Text style={link}>⏳ {q.line}</Text>}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 16 }}>
              {!q.running && (count('pending') > 0) && <Text style={link} onPress={start}>▶ Shuru karo</Text>}
              {q.running && <Text style={link} onPress={stopQueue}>⏹ Is file ke baad roko</Text>}
              {count('failed') > 0 && !q.running && <Text style={link} onPress={() => retryFailed()}>🔁 Fail wali dobara</Text>}
              {count('done') > 0 && !q.running && <Text style={link} onPress={() => clearFinished()}>🧹 Ho chuki hatao</Text>}
              <Text style={link} onPress={() => requestBatteryExemption().catch(() => {})}>🔋 Battery restriction hatao</Text>
            </View>
            {q.items.filter(i => i.status !== 'done').map(i => (
              <Text key={i.id} style={text} onLongPress={() => removeQueued(i.id)}>
                {i.status === 'running' ? '⏳' : i.status === 'failed' ? '⚠️' : '🕓'} {i.subject} · {i.name}{size(i.size)}{i.error ? `\n   ${i.error}` : ''}
              </Text>
            ))}
            <Text style={head}>UPSC Syllabus (Prelims + Mains)</Text>
            {[...UPSC_PRELIMS, ...UPSC_MAINS].map(p => (
              <View key={p.id}>
                <Text style={link} onPress={() => setPaper(paper === p.id ? '' : p.id)}>{paper === p.id ? '▾' : '▸'} {p.name}</Text>
                {paper === p.id && p.topics.map(t => <Text key={t} style={text}>• {t}</Text>)}
              </View>
            ))}
            <Text style={head}>Previous Year Questions (paper ke hisaab se)</Text>
            {PYQ_STAGES.map(s => (
              <View key={s}>
                <Text style={link} onPress={() => add(s, 'pyq')}>＋ {s.replace('PYQ ', '')}</Text>
                {files(s, '📄')}
              </View>
            ))}
            <Text style={head}>Books & Notes (paper → subject)</Text>
            <Text style={text}>Ek subject me jitni chahe PDF/book/notes jod sakte hain; ek saath kai file bhi chun sakte hain (400 MB tak).</Text>
            {STUDY_PAPERS.map(p => (
              <View key={p.id}>
                <Text style={link} onPress={() => setGroup(group === p.id ? '' : p.id)}>{group === p.id ? '▾' : '▸'} {p.name}</Text>
                {group === p.id && p.subjects.map(s => (
                  <View key={s} style={{ paddingLeft: 12 }}>
                    <Text style={head}>{s}</Text>
                    <View style={{ flexDirection: 'row', gap: 20 }}>
                      <Text style={link} onPress={() => add(s, 'book')}>＋ Standard book</Text>
                      <Text style={link} onPress={() => add(s, 'notes')}>＋ Notes</Text>
                    </View>
                    {files(s)}
                  </View>
                ))}
              </View>
            ))}
            {(() => {
              const known = new Set(STUDY_PAPERS.flatMap(p => p.subjects).concat(PYQ_STAGES));
              const old = list.filter(m => !known.has(m.subject) && m.kind !== 'pyq');
              return old.length ? <View><Text style={head}>Purani files (pehle ke subject)</Text>{old.map(m => <Text key={m.id} style={text} onLongPress={() => { if (!q.running) removeMaterial(m.id).then(refresh); }}>{m.kind === 'book' ? '📕' : '📝'} {m.subject}: {m.name}{size(m.size)}</Text>)}</View> : null;
            })()}
            <Text style={text}>Hatane ke liye file ko der tak dabayein.</Text>
          </ScrollView>
          <Pressable style={{ flex: 1 }} onPress={() => setOpen(false)} />
        </View>
      </Modal>
    </>
  );
}
