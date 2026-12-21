import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, FlatList, Alert } from 'react-native';
import Ionicons from '@react-native-vector-icons/ionicons';
import { useTheme, ThemeColors, radius, space } from '../theme';
import { useToast } from '../components/Toast';
import { copyText } from '../lib/native';
import {
  KIND_LABEL, Mission, clearMissions, formatDuration, hostOf, loadMissions, missionCounts, missionToText, statusInfo,
} from '../lib/missionLog';

interface Props { onBack: () => void }

/** Every background web task: steps, redirects, (key, model) switches, verification and the final result. */
export function MissionLogScreen({ onBack }: Props) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const toast = useToast();
  const [missions, setMissions] = useState<Mission[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try { setMissions(await loadMissions()); } catch { setMissions([]); }
  }, []);
  useEffect(() => { refresh(); }, [refresh]);

  const toneColor = (tone: string) => (tone === 'ok' ? colors.ok : tone === 'bad' ? colors.danger : tone === 'run' ? colors.accent : colors.textDim);
  const kindColor = (k: string) =>
    k === 'verify' ? colors.ok : k === 'model' || k === 'handoff' || k === 'apk' ? colors.accent : k === 'popup' || k === 'duplicate' ? colors.textDim : colors.textFaint;

  const clear = () => Alert.alert('Clear mission log?', 'All saved web task logs will be deleted.', [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Clear', style: 'destructive', onPress: async () => { await clearMissions(); await refresh(); toast('Mission log cleared', 'info'); } },
  ]);

  return (
    <View style={styles.root}>
      <View style={styles.head}>
        <TouchableOpacity onPress={onBack} style={styles.back} hitSlop={8}>
          <Ionicons name="chevron-back" size={22} color={colors.text} />
        </TouchableOpacity>
        <View style={styles.grow}>
          <Text style={styles.title}>Mission log</Text>
          <Text style={styles.sub}>Background web tasks · last 30</Text>
        </View>
        <TouchableOpacity onPress={refresh} hitSlop={8} style={styles.icon}><Ionicons name="refresh" size={20} color={colors.textDim} /></TouchableOpacity>
        <TouchableOpacity onPress={clear} hitSlop={8} style={styles.icon}><Ionicons name="trash-outline" size={20} color={colors.textDim} /></TouchableOpacity>
      </View>
      <FlatList
        data={missions ?? []}
        keyExtractor={m => m.id}
        contentContainerStyle={{ padding: space(4), gap: space(3) }}
        ListEmptyComponent={<Text style={styles.empty}>{missions ? 'No web tasks yet. Ask Jarvis to fetch something from a website.' : ' '}</Text>}
        renderItem={({ item: m }) => {
          const info = statusInfo(m.status);
          const c = missionCounts(m);
          const isOpen = open === m.id;
          return (
            <View style={styles.card}>
              <TouchableOpacity onPress={() => setOpen(isOpen ? null : m.id)} activeOpacity={0.8}>
                <View style={styles.rowTop}>
                  <Text style={[styles.status, { color: toneColor(info.tone) }]}>{info.label}</Text>
                  <Text style={styles.meta}>{hostOf(m.startUrl)} · {new Date(m.startedAt).toLocaleString()}{formatDuration(m) ? ` · ${formatDuration(m)}` : ''}</Text>
                </View>
                <Text style={styles.goal} numberOfLines={isOpen ? undefined : 2}>{m.goal}</Text>
                <Text style={styles.meta}>
                  {c.steps} steps · {c.redirects} redirects · {c.switches} key/model switches{c.handoffs ? ` · ${c.handoffs} handoff` : ''} · verify: {m.verification}
                </Text>
              </TouchableOpacity>
              {isOpen && (
                <View style={styles.detail}>
                  {!!m.finalText && <Text style={styles.final} selectable>{m.finalText}</Text>}
                  {m.events.map((e, i) => (
                    <Text key={i} style={styles.event} selectable>
                      <Text style={[styles.kind, { color: kindColor(e.kind) }]}>{KIND_LABEL[e.kind] ?? e.kind}  </Text>
                      {e.text}
                    </Text>
                  ))}
                  <TouchableOpacity
                    style={styles.copy}
                    onPress={async () => toast((await copyText(missionToText(m))) ? 'Log copied' : 'Could not copy', 'info')}
                  >
                    <Text style={styles.copyText}>Copy full log</Text>
                  </TouchableOpacity>
                </View>
              )}
            </View>
          );
        }}
      />
    </View>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    root: { flex: 1, backgroundColor: colors.bg },
    head: { flexDirection: 'row', alignItems: 'center', gap: space(2), paddingHorizontal: space(3), paddingBottom: space(3), borderBottomWidth: 1, borderBottomColor: colors.border },
    back: { width: 32, height: 32, justifyContent: 'center' },
    icon: { padding: space(1) },
    grow: { flex: 1 },
    title: { color: colors.text, fontSize: 17, fontWeight: '600' },
    sub: { color: colors.textDim, fontSize: 12, marginTop: 2 },
    empty: { color: colors.textDim, textAlign: 'center', marginTop: space(10), fontSize: 14 },
    card: { backgroundColor: colors.bgRaised, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, padding: space(3), gap: space(1) },
    rowTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: space(2) },
    status: { fontSize: 13, fontWeight: '700' },
    meta: { color: colors.textFaint, fontSize: 11, flexShrink: 1 },
    goal: { color: colors.text, fontSize: 14, marginVertical: space(1) },
    detail: { marginTop: space(2), paddingTop: space(2), borderTopWidth: 1, borderTopColor: colors.border, gap: space(1) },
    final: { color: colors.text, fontSize: 13, backgroundColor: colors.bgInput, borderRadius: radius.sm, padding: space(2), marginBottom: space(1) },
    event: { color: colors.textDim, fontSize: 11.5, lineHeight: 16, fontFamily: 'monospace' },
    kind: { fontWeight: '700' },
    copy: { alignSelf: 'flex-start', marginTop: space(2), paddingVertical: space(1), paddingHorizontal: space(3), borderRadius: radius.pill, borderWidth: 1, borderColor: colors.border },
    copyText: { color: colors.accent, fontSize: 12 },
  });
