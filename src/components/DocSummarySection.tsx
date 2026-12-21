import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, TextInput, TouchableOpacity, StyleSheet, Alert, Modal, ScrollView, Share } from 'react-native';
import { Settings } from '../types';
import { useTheme, ThemeColors, space, radius } from '../theme';
import { Markdown } from './Markdown';
import {
  deleteJob,
  docStore,
  docSumToolsEnabled,
  listJobs,
  loadResult,
  onDocProgress,
  pickDocument,
  resumeSummary,
  startSummary,
  stopJob,
  type JobMeta,
  type PickedDoc,
  type Progress,
} from '../lib/docsum/runtime';
import type { Detail, DocMode } from '../lib/docsum/prompts';
import { lectureNotesFromYouTube, publishLine, publishNotes } from '../lib/lectureNotes';

const MODES: { id: DocMode; label: string }[] = [
  { id: 'general', label: 'General' },
  { id: 'upsc', label: 'UPSC notes' },
  { id: 'technical', label: 'Technical' },
];
const DETAILS: { id: Detail; label: string }[] = [
  { id: 'brief', label: 'Brief' },
  { id: 'standard', label: 'Standard' },
  { id: 'detailed', label: 'Detailed' },
];
const LANGS: { id: string; label: string }[] = [
  { id: 'same as the document', label: 'Same as file' },
  { id: 'Hindi (Devanagari)', label: 'हिन्दी' },
  { id: 'English', label: 'English' },
  { id: 'Hinglish', label: 'Hinglish' },
];

const sizeText = (b?: number) => (b ? (b > 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.round(b / 1024)} KB`) : '');

/** Settings › Document summary: pick a file, start, watch progress, read or share the result. */
export function DocSummarySection({ settings }: { settings: Settings }) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const [file, setFile] = useState<PickedDoc | null>(null);
  const [mode, setMode] = useState<DocMode>('general');
  const [detail, setDetail] = useState<Detail>('standard');
  const [lang, setLang] = useState(LANGS[0].id);
  const [busy, setBusy] = useState(false);
  const [jobs, setJobs] = useState<JobMeta[]>([]);
  const [prog, setProg] = useState<Record<string, Progress>>({});
  const [viewing, setViewing] = useState<{ title: string; text: string; source?: string } | null>(null);
  const [ytUrl, setYtUrl] = useState('');
  const [ytBusy, setYtBusy] = useState(false);
  const [pubBusy, setPubBusy] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const refresh = useCallback(() => {
    listJobs(docStore)
      .then(setJobs)
      .catch(() => {});
  }, []);

  useEffect(() => {
    refresh();
    const off = onDocProgress((id, p) => {
      setProg(prev => ({ ...prev, [id]: p }));
      // the job list is re-read at most twice a second
      if (!timer.current) {
        timer.current = setTimeout(() => {
          timer.current = null;
          refresh();
        }, 500);
      }
    });
    return () => {
      off();
      if (timer.current) clearTimeout(timer.current);
    };
  }, [refresh]);

  if (!docSumToolsEnabled(settings)) {
    return (
      <>
        <Text style={styles.section}>Document summary</Text>
        <Text style={styles.hint}>
          Needs the Gemini provider with at least one API key. Add more keys (one per line) and a 1000-page file is
          shared across all of them.
        </Text>
      </>
    );
  }

  const choose = async () => {
    try {
      const f = await pickDocument();
      if (f) setFile(f);
    } catch (e: any) {
      Alert.alert('Document summary', e?.message ?? 'Could not open the file chooser');
    }
  };

  const start = async () => {
    if (!file) return;
    setBusy(true);
    try {
      const s = await startSummary(settings, file, { mode, detail, language: lang });
      setFile(null);
      Alert.alert(
        'Started',
        `${s.units} ${s.unit}s · ${{ fast: 'Fast', medium: 'Medium', deep: 'Deep' }[s.tier]} mode · ${s.parts} part${s.parts === 1 ? '' : 's'}, ${s.keys} key${s.keys === 1 ? '' : 's'}. About ${s.etaSec < 90 ? `${Math.max(10, Math.round(s.etaSec / 10) * 10)} sec` : `${s.etaMin} min`}. Keep the app open.`,
      );
      refresh();
    } catch (e: any) {
      Alert.alert('Document summary', e?.message ?? 'Could not start');
    } finally {
      setBusy(false);
    }
  };

  const lecture = async () => {
    if (!ytUrl.trim()) return;
    setYtBusy(true);
    try {
      const r = await lectureNotesFromYouTube(settings, ytUrl, { detail, language: lang });
      setViewing({ title: r.title, text: r.text, source: r.url });
      setYtUrl('');
    } catch (e: any) {
      Alert.alert('Lecture notes', e?.message ?? 'Could not make the notes');
    } finally {
      setYtBusy(false);
    }
  };

  const publish = async (drive: boolean, telegram: boolean) => {
    if (!viewing) return;
    setPubBusy(true);
    try {
      const r = await publishNotes({ title: viewing.title, text: viewing.text, source: viewing.source, drive, telegram });
      Alert.alert('नोट्स', publishLine(r) || 'कुछ नहीं हुआ');
    } finally {
      setPubBusy(false);
    }
  };

  const view = async (j: JobMeta) => {
    const text = await loadResult(docStore, j.id);
    if (text) setViewing({ title: j.name, text });
  };

  const cont = async (j: JobMeta) => {
    try {
      await resumeSummary(settings, j.id);
      refresh();
    } catch (e: any) {
      Alert.alert('Document summary', e?.message ?? 'Could not continue');
    }
  };

  const remove = (j: JobMeta) =>
    Alert.alert('Delete this summary?', j.name, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          stopJob(j.id);
          await deleteJob(docStore, j.id);
          refresh();
        },
      },
    ]);

  const chip = <T extends string>(items: { id: T; label: string }[], value: T, set: (v: T) => void) => (
    <View style={styles.chips}>
      {items.map(it => (
        <TouchableOpacity
          key={it.id}
          onPress={() => set(it.id)}
          style={[styles.chip, value === it.id && styles.chipOn]}
          activeOpacity={0.8}
        >
          <Text style={[styles.chipText, value === it.id && styles.chipTextOn]}>{it.label}</Text>
        </TouchableOpacity>
      ))}
    </View>
  );

  return (
    <>
      <Text style={styles.section}>Document summary</Text>
      <Text style={styles.hint}>
        PDF (even 1000+ pages), Word, PowerPoint, Excel, EPUB, text, image or audio. The file is cut into parts, every
        part goes to a different free key, and the notes are merged into one summary with page numbers. Progress is
        saved: if the keys run out or the app closes, Continue picks up where it stopped.
      </Text>

      <TouchableOpacity style={styles.btnGhost} onPress={choose} disabled={busy}>
        <Text style={styles.btnGhostText}>{file ? `${file.name} ${sizeText(file.size)}` : 'Choose a file'}</Text>
      </TouchableOpacity>

      <Text style={styles.label}>Style</Text>
      {chip(MODES, mode, setMode)}
      <Text style={styles.label}>Detail</Text>
      {chip(DETAILS, detail, setDetail)}
      <Text style={styles.label}>Language</Text>
      {chip(LANGS, lang, setLang)}

      <TouchableOpacity style={[styles.btn, (!file || busy) && { opacity: 0.5 }]} onPress={start} disabled={!file || busy}>
        <Text style={styles.btnText}>{busy ? 'Reading the file…' : 'Summarise'}</Text>
      </TouchableOpacity>

      <Text style={styles.section}>YouTube lecture notes</Text>
      <Text style={styles.hint}>
        Lecture ka link daalo. Gemini video ko khud dekhta aur sunta hai, isliye notes me sirf bola hua nahi, slide aur
        board par dikhi baatein, Prelims tathya, Mains bindu aur dohrane ke sawal bhi aate hain, har bindu par
        samay ke saath. Style ka Detail aur Language upar se lagta hai. Lambe (1-2 ghante) lecture me kuch minute lagte hain.
      </Text>
      <TextInput
        style={styles.input}
        value={ytUrl}
        onChangeText={setYtUrl}
        placeholder="https://www.youtube.com/watch?v=..."
        placeholderTextColor={colors.textFaint}
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="url"
      />
      <TouchableOpacity style={[styles.btn, (!ytUrl.trim() || ytBusy) && { opacity: 0.5 }]} onPress={lecture} disabled={!ytUrl.trim() || ytBusy}>
        <Text style={styles.btnText}>{ytBusy ? 'Lecture dekh raha hoon… (app khula rakho)' : 'Lecture notes banao'}</Text>
      </TouchableOpacity>

      {jobs.map(j => {
        const p = prog[j.id];
        const running = j.status === 'running' && !!p && p.stage !== 'done' && p.stage !== 'paused' && p.stage !== 'error';
        const pct = p && p.total ? Math.min(100, Math.round((p.done / p.total) * 100)) : 0;
        return (
          <View key={j.id} style={styles.job}>
            <Text style={styles.jobName} numberOfLines={1}>
              {j.name}
            </Text>
            <Text style={styles.jobMsg} numberOfLines={3}>
              {running ? p!.message : j.status === 'done' ? `Done · ${j.totalUnits} ${j.unit}s` : j.message}
              {running && p!.keys.total ? `  ·  keys ready ${p!.keys.ready}/${p!.keys.total}` : ''}
            </Text>
            {running && (
              <View style={styles.bar}>
                <View style={[styles.barFill, { width: `${pct}%` }]} />
              </View>
            )}
            <View style={styles.jobBtns}>
              {j.status === 'done' && (
                <TouchableOpacity onPress={() => view(j)}>
                  <Text style={styles.link}>Read</Text>
                </TouchableOpacity>
              )}
              {running && (
                <TouchableOpacity onPress={() => stopJob(j.id)}>
                  <Text style={styles.link}>Stop</Text>
                </TouchableOpacity>
              )}
              {!running && (j.status === 'paused' || j.status === 'error' || j.status === 'running') && (
                <TouchableOpacity onPress={() => cont(j)}>
                  <Text style={styles.link}>Continue</Text>
                </TouchableOpacity>
              )}
              <TouchableOpacity onPress={() => remove(j)}>
                <Text style={[styles.link, { color: colors.danger }]}>Delete</Text>
              </TouchableOpacity>
            </View>
          </View>
        );
      })}

      <Modal visible={!!viewing} animationType="slide" onRequestClose={() => setViewing(null)}>
        <View style={styles.modal}>
          <View style={styles.modalHead}>
            <Text style={styles.modalTitle} numberOfLines={1}>
              {viewing?.title}
            </Text>
            <TouchableOpacity onPress={() => viewing && Share.share({ message: viewing.text })}>
              <Text style={styles.link}>Share</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={() => publish(true, false)} disabled={pubBusy}>
              <Text style={styles.link}>Drive</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={() => publish(false, true)} disabled={pubBusy}>
              <Text style={styles.link}>Telegram</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={() => setViewing(null)} style={{ marginLeft: space(4) }}>
              <Text style={styles.link}>Close</Text>
            </TouchableOpacity>
          </View>
          <ScrollView contentContainerStyle={{ padding: space(4) }}>
            {viewing ? <Markdown source={viewing.text} /> : null}
          </ScrollView>
        </View>
      </Modal>
    </>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    section: {
      color: colors.textDim,
      fontSize: 12,
      fontWeight: '700',
      textTransform: 'uppercase',
      letterSpacing: 0.8,
      marginTop: space(6),
      marginBottom: space(2),
    },
    label: { color: colors.text, fontSize: 13, marginTop: space(3) },
    hint: { color: colors.textFaint, fontSize: 11, marginTop: space(1), marginBottom: space(2) },
    chips: { flexDirection: 'row', flexWrap: 'wrap', marginTop: space(1) },
    chip: {
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: radius.pill,
      paddingVertical: space(1.5),
      paddingHorizontal: space(3),
      marginRight: space(2),
      marginBottom: space(2),
    },
    chipOn: { backgroundColor: colors.accentDim, borderColor: colors.accent },
    chipText: { color: colors.textDim, fontSize: 12 },
    chipTextOn: { color: colors.text },
    btn: {
      backgroundColor: colors.accent,
      borderRadius: radius.md,
      paddingVertical: space(3),
      alignItems: 'center',
      marginTop: space(3),
    },
    btnText: { color: '#fff', fontWeight: '600', fontSize: 14 },
    btnGhost: {
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: colors.border,
      paddingVertical: space(3),
      paddingHorizontal: space(3),
      alignItems: 'center',
      marginTop: space(2),
    },
    btnGhostText: { color: colors.text, fontSize: 14 },
    input: {
      color: colors.text,
      fontSize: 14,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: colors.border,
      paddingVertical: space(2.5),
      paddingHorizontal: space(3),
      marginTop: space(2),
    },
    job: {
      backgroundColor: colors.bgRaised,
      borderRadius: radius.md,
      padding: space(3),
      marginTop: space(3),
      borderWidth: 1,
      borderColor: colors.border,
    },
    jobName: { color: colors.text, fontSize: 14, fontWeight: '600' },
    jobMsg: { color: colors.textDim, fontSize: 12, marginTop: space(1) },
    bar: { height: 4, borderRadius: 2, backgroundColor: colors.border, marginTop: space(2), overflow: 'hidden' },
    barFill: { height: 4, backgroundColor: colors.accent },
    jobBtns: { flexDirection: 'row', marginTop: space(2) },
    link: { color: colors.accent, fontSize: 13, fontWeight: '600', marginRight: space(4) },
    modal: { flex: 1, backgroundColor: colors.bg },
    modalHead: {
      flexDirection: 'row',
      alignItems: 'center',
      padding: space(4),
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
    },
    modalTitle: { color: colors.text, fontSize: 15, fontWeight: '700', flex: 1 },
  });
