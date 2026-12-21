import React, { useEffect, useMemo, useState } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, Alert } from 'react-native';
import { Settings } from '../types';
import { useTheme, ThemeColors, space, radius } from '../theme';
import { driveStatus, onDriveChange } from '../lib/drive';
import {
  keepStatus,
  hasKeepStore,
  onKeepChange,
  signOutKeep,
  startKeepSignIn,
} from '../lib/keep';

/** Settings › Keep: switch + connect / disconnect. Uses the same Client ID as Gmail, its own token. */
export function KeepSection({
  settings,
  onChange,
}: {
  settings: Settings;
  onChange: (patch: Partial<Settings>) => void;
}) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const [status, setStatus] = useState<{ connected: boolean; email?: string }>({ connected: false });
  const [driveOn, setDriveOn] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    const refresh = () => keepStatus().then(s => live && setStatus(s));
    const refreshDrive = () => driveStatus().then(s => live && setDriveOn(s.connected));
    refresh();
    refreshDrive();
    const off = onKeepChange(refresh);
    const offDrive = onDriveChange(refreshDrive);
    return () => {
      live = false;
      off();
      offDrive();
    };
  }, []);

  const connect = () =>
    Alert.alert(
      'Connect Google Keep?',
      'Google gives the Keep API only to Google Workspace accounts. With a personal @gmail.com you will see "Access blocked: invalid_scope". If that is you, skip this: notes already work through your connected Drive (folder “Prathama Notes”).',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Workspace — continue', onPress: doConnect },
      ],
    );

  const doConnect = async () => {
    setBusy(true);
    try {
      await startKeepSignIn(settings.gmailClientId);
    } catch (e: any) {
      Alert.alert('Keep', e?.message ?? 'Could not start sign-in');
    } finally {
      setBusy(false);
    }
  };

  const disconnect = () =>
    Alert.alert('Disconnect Keep?', 'Only Keep is disconnected. Gmail, Drive and the other Google services stay signed in.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Disconnect', style: 'destructive', onPress: () => signOutKeep() },
    ]);

  const on = settings.toolsKeep;
  return (
    <>
      <Text style={styles.section}>Google Keep</Text>
      <View style={styles.row}>
        <Text style={styles.label}>Let the assistant use my Keep</Text>
        <TouchableOpacity
          onPress={() => onChange({ toolsKeep: !on })}
          style={[styles.toggle, on && styles.toggleOn]}
          activeOpacity={0.8}
        >
          <View style={[styles.knob, on && styles.knobOn]} />
        </TouchableOpacity>
      </View>

      {!status.connected && driveOn && (
        <Text style={styles.hint}>
          Notes are saved in your Drive folder “Prathama Notes” (works with a personal Gmail). The assistant can list, read, create, edit and delete them (delete goes to Drive trash and always asks first). No Keep sign-in needed.
        </Text>
      )}
      {!status.connected && !driveOn && (
        <Text style={styles.hint}>
          Personal Gmail: just connect Drive in the Drive section and notes will work. The Keep button below is only for Google Workspace accounts.
        </Text>
      )}
      {!hasKeepStore() && (
        <Text style={styles.hint}>This build has no secure storage module, so Keep cannot sign in.</Text>
      )}
      <Text style={styles.hint}>
        {status.connected
          ? `Connected${status.email ? ` as ${status.email}` : ''}. The assistant can list, read and create notes and checklists. Deleting a note always asks you first. Keep cannot edit an existing note.`
          : settings.gmailClientId
            ? 'Not connected. Tap Connect Keep. It uses the same Client ID as Gmail but has its own separate sign-in. Google offers the Keep API to Google Workspace accounts; a personal @gmail.com account usually cannot use it.'
            : 'Not connected. Paste your Google Client ID in the Gmail section above first (the same one is used here).'}
      </Text>

      {status.connected ? (
        <TouchableOpacity style={styles.btnGhost} onPress={disconnect}>
          <Text style={styles.btnGhostText}>Disconnect Keep</Text>
        </TouchableOpacity>
      ) : (
        <TouchableOpacity
          style={[styles.btn, (busy || !settings.gmailClientId) && { opacity: 0.5 }]}
          onPress={connect}
          disabled={busy || !settings.gmailClientId}
        >
          <Text style={styles.btnText}>Connect Keep</Text>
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
