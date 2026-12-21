import React, { useEffect, useMemo, useState } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, Alert } from 'react-native';
import { Settings } from '../types';
import { useTheme, ThemeColors, space, radius } from '../theme';
import {
  calendarStatus,
  hasCalendarStore,
  onCalendarChange,
  signOutCalendar,
  startCalendarSignIn,
} from '../lib/calendar';

/** Settings › Calendar: switch + connect / disconnect. Uses the same Client ID as Gmail, its own token. */
export function CalendarSection({
  settings,
  onChange,
}: {
  settings: Settings;
  onChange: (patch: Partial<Settings>) => void;
}) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const [status, setStatus] = useState<{ connected: boolean; email?: string }>({ connected: false });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    const refresh = () => calendarStatus().then(s => live && setStatus(s));
    refresh();
    const off = onCalendarChange(refresh);
    return () => {
      live = false;
      off();
    };
  }, []);

  const connect = async () => {
    setBusy(true);
    try {
      await startCalendarSignIn(settings.gmailClientId);
    } catch (e: any) {
      Alert.alert('Calendar', e?.message ?? 'Could not start sign-in');
    } finally {
      setBusy(false);
    }
  };

  const disconnect = () =>
    Alert.alert('Disconnect Calendar?', 'Only Calendar is disconnected. Gmail stays signed in.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Disconnect', style: 'destructive', onPress: () => signOutCalendar() },
    ]);

  const on = settings.toolsCalendar;
  return (
    <>
      <Text style={styles.section}>Google Calendar</Text>
      <View style={styles.row}>
        <Text style={styles.label}>Let the assistant use my Calendar</Text>
        <TouchableOpacity
          onPress={() => onChange({ toolsCalendar: !on })}
          style={[styles.toggle, on && styles.toggleOn]}
          activeOpacity={0.8}
        >
          <View style={[styles.knob, on && styles.knobOn]} />
        </TouchableOpacity>
      </View>

      {!hasCalendarStore() && (
        <Text style={styles.hint}>This build has no secure storage module, so Calendar cannot sign in.</Text>
      )}
      <Text style={styles.hint}>
        {status.connected
          ? `Connected${status.email ? ` as ${status.email}` : ''}. The assistant can view, add, change and delete events (delete always asks you first).`
          : settings.gmailClientId
            ? 'Not connected. Tap Connect Calendar. It uses the same Client ID as Gmail but has its own separate sign-in.'
            : 'Not connected. Paste your Google Client ID in the Gmail section above first (the same one is used here).'}
      </Text>

      {status.connected ? (
        <TouchableOpacity style={styles.btnGhost} onPress={disconnect}>
          <Text style={styles.btnGhostText}>Disconnect Calendar</Text>
        </TouchableOpacity>
      ) : (
        <TouchableOpacity
          style={[styles.btn, (busy || !settings.gmailClientId) && { opacity: 0.5 }]}
          onPress={connect}
          disabled={busy || !settings.gmailClientId}
        >
          <Text style={styles.btnText}>Connect Calendar</Text>
        </TouchableOpacity>
      )}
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
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingVertical: space(2),
    },
    label: { color: colors.text, fontSize: 14, flex: 1, paddingRight: space(3) },
    hint: { color: colors.textFaint, fontSize: 11, marginTop: space(1), marginBottom: space(2) },
    toggle: {
      width: 44,
      height: 26,
      borderRadius: 13,
      backgroundColor: colors.border,
      justifyContent: 'center',
      padding: 2,
    },
    toggleOn: { backgroundColor: colors.accent },
    knob: { width: 22, height: 22, borderRadius: 11, backgroundColor: '#fff' },
    knobOn: { alignSelf: 'flex-end' },
    btn: {
      backgroundColor: colors.accent,
      borderRadius: radius.md,
      paddingVertical: space(3),
      alignItems: 'center',
      marginTop: space(2),
    },
    btnText: { color: '#fff', fontWeight: '600', fontSize: 14 },
    btnGhost: {
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: colors.border,
      paddingVertical: space(3),
      alignItems: 'center',
      marginTop: space(2),
    },
    btnGhostText: { color: colors.danger, fontSize: 14 },
  });
