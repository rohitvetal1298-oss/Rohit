import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { View, Text, TextInput, TouchableOpacity, StyleSheet } from 'react-native';
import { useTheme, ThemeColors, radius, space } from '../theme';
import { useToast } from './Toast';
import type { Settings } from '../types';
import {
  DEFAULT_INTERVAL_MIN, Watcher, addWatcher, dropWatcherScheduleIfEmpty, ensureWatcherSchedule, loadWatchers, removeWatcher, runDueWatchers,
} from '../lib/webWatchers';

/** Settings block: websites watched for new updates / PDFs, plus the list of URLs where auto-refresh of keys is allowed. */
export function WebWatchersSection({ settings, onChange }: { settings: Settings; onChange: (patch: Partial<Settings>) => void }) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const toast = useToast();
  const [list, setList] = useState<Watcher[]>([]);
  const [url, setUrl] = useState('');
  const [label, setLabel] = useState('');
  const [hours, setHours] = useState(String(DEFAULT_INTERVAL_MIN / 60));
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => setList(await loadWatchers()), []);
  useEffect(() => { refresh(); }, [refresh]);

  const add = async () => {
    setBusy(true);
    try {
      await addWatcher({ url, label, intervalMin: Math.round((parseFloat(hours) || 6) * 60) });
      await ensureWatcherSchedule();
      await runDueWatchers(settings, { force: true });          // saves the baseline now
      setUrl(''); setLabel(''); await refresh();
      toast('Watching. You will be alerted when it changes.', 'ok');
    } catch (e: any) { toast(e?.message ?? 'Could not add', 'error'); }
    setBusy(false);
  };
  const checkNow = async () => {
    setBusy(true);
    const r = await runDueWatchers(settings, { force: true });
    await refresh(); setBusy(false);
    toast(r.checked ? `${r.changed} changed, ${r.errors} failed` : 'Nothing to check', 'info');
  };

  return (
    <View style={styles.field}>
      <Text style={styles.label}>Website watchers</Text>
      <Text style={styles.hint}>
        Checked in the background (about hourly). A change in the page text or a new PDF sends a notification and, if enabled, Telegram.
      </Text>
      {list.map(w => (
        <View key={w.id} style={styles.row}>
          <View style={{ flex: 1 }}>
            <Text style={styles.name}>{w.label}</Text>
            <Text style={styles.sub} numberOfLines={1}>{w.url}</Text>
            <Text style={styles.sub}>
              every {w.intervalMin >= 60 ? `${Math.round(w.intervalMin / 60)} h` : `${w.intervalMin} min`}
              {w.lastCheckedAt ? ` · checked ${new Date(w.lastCheckedAt).toLocaleString()}` : ' · not checked yet'}
              {w.lastChangeAt ? ` · changed ${new Date(w.lastChangeAt).toLocaleString()}` : ''}{w.lastError ? ` · ${w.lastError}` : ''}
            </Text>
          </View>
          <TouchableOpacity onPress={async () => { await removeWatcher(w.id); await dropWatcherScheduleIfEmpty(); await refresh(); }} hitSlop={8}>
            <Text style={styles.remove}>Remove</Text>
          </TouchableOpacity>
        </View>
      ))}
      <TextInput style={styles.input} value={url} onChangeText={setUrl} placeholder="https://upsc.gov.in/..." placeholderTextColor={colors.textFaint} autoCapitalize="none" autoCorrect={false} />
      <View style={styles.inline}>
        <TextInput style={[styles.input, { flex: 1 }]} value={label} onChangeText={setLabel} placeholder="Label (optional)" placeholderTextColor={colors.textFaint} />
        <TextInput style={[styles.input, { width: 70 }]} value={hours} onChangeText={setHours} keyboardType="numeric" placeholder="hours" placeholderTextColor={colors.textFaint} />
      </View>
      <View style={styles.inline}>
        <TouchableOpacity style={[styles.btn, busy && { opacity: 0.5 }]} disabled={busy || !url.trim()} onPress={add}><Text style={styles.btnText}>Watch this page</Text></TouchableOpacity>
        {!!list.length && <TouchableOpacity style={[styles.btn, styles.btnAlt]} disabled={busy} onPress={checkNow}><Text style={styles.btnText}>Check now</Text></TouchableOpacity>}
      </View>

      <Text style={[styles.label, { marginTop: space(4) }]}>Approved auto-refresh URLs</Text>
      <TextInput
        style={[styles.input, { minHeight: 70 }]} multiline autoCapitalize="none" autoCorrect={false}
        value={settings.webAgentApprovedUrls ?? ''} onChangeText={t => onChange({ webAgentApprovedUrls: t })}
        placeholder={'One per line: a domain or a full URL'} placeholderTextColor={colors.textFaint}
      />
      <Text style={styles.hint}>
        Only websites listed here may be re-run automatically by a watcher to renew an expiring key. Empty = never.
      </Text>
    </View>
  );
}

const createStyles = (c: ThemeColors) => StyleSheet.create({
  field: { gap: space(2), marginTop: space(3) },
  label: { color: c.text, fontSize: 14, fontWeight: '600' },
  hint: { color: c.textDim, fontSize: 12 },
  row: { flexDirection: 'row', alignItems: 'center', gap: space(2), backgroundColor: c.bgRaised, borderRadius: radius.md, padding: space(3), borderWidth: 1, borderColor: c.border },
  name: { color: c.text, fontSize: 14 },
  sub: { color: c.textFaint, fontSize: 11 },
  remove: { color: c.danger, fontSize: 12 },
  input: { color: c.text, fontSize: 14, backgroundColor: c.bgInput, borderRadius: radius.md, borderWidth: 1, borderColor: c.border, paddingHorizontal: space(3), paddingVertical: space(2) },
  inline: { flexDirection: 'row', gap: space(2) },
  btn: { backgroundColor: c.accent, borderRadius: radius.md, paddingVertical: space(2), paddingHorizontal: space(4) },
  btnAlt: { backgroundColor: c.bgRaised, borderWidth: 1, borderColor: c.border },
  btnText: { color: '#fff', fontWeight: '600', fontSize: 13 },
});
