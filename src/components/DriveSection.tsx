import React, { useEffect, useMemo, useState } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, Alert } from 'react-native';
import { Settings } from '../types';
import { useTheme, ThemeColors, space, radius } from '../theme';
import {
  driveStatus,
  hasDriveStore,
  onDriveChange,
  signOutDrive,
  startDriveSignIn,
} from '../lib/drive';

/** Settings › Drive: switch + connect / disconnect. Uses the same Client ID as Gmail, its own token. */
export function DriveSection({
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
    const refresh = () => driveStatus().then(s => live && setStatus(s));
    refresh();
    const off = onDriveChange(refresh);
    return () => {
      live = false;
      off();
    };
  }, []);

  const connect = async () => {
    setBusy(true);
    try {
      await startDriveSignIn(settings.gmailClientId);
    } catch (e: any) {
      Alert.alert('Drive', e?.message ?? 'Could not start sign-in');
    } finally {
      setBusy(false);
    }
  };

  const disconnect = () =>
    Alert.alert('Disconnect Drive?', 'Only Drive is disconnected. Gmail and Drive stay signed in.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Disconnect', style: 'destructive', onPress: () => signOutDrive() },
    ]);

  const on = settings.toolsDrive;
  return (
    <>
      <Text style={styles.section}>Google Drive</Text>
      <View style={styles.row}>
        <Text style={styles.label}>Let the assistant use my Drive</Text>
        <TouchableOpacity
          onPress={() => onChange({ toolsDrive: !on })}
          style={[styles.toggle, on && styles.toggleOn]}
          activeOpacity={0.8}
        >
          <View style={[styles.knob, on && styles.knobOn]} />
        </TouchableOpacity>
      </View>

      {!hasDriveStore() && (
        <Text style={styles.hint}>This build has no secure storage module, so Drive cannot sign in.</Text>
      )}
      <Text style={styles.hint}>
        {status.connected
          ? `Connected${status.email ? ` as ${status.email}` : ''}. The assistant can search and read files, create files and folders, rename or move them. Overwriting text and trashing always ask you first; nothing is deleted permanently.`
          : settings.gmailClientId
            ? 'Not connected. Tap Connect Drive. It uses the same Client ID as Gmail but has its own separate sign-in.'
            : 'Not connected. Paste your Google Client ID in the Gmail section above first (the same one is used here).'}
      </Text>

      {status.connected ? (
        <TouchableOpacity style={styles.btnGhost} onPress={disconnect}>
          <Text style={styles.btnGhostText}>Disconnect Drive</Text>
        </TouchableOpacity>
      ) : (
        <TouchableOpacity
          style={[styles.btn, (busy || !settings.gmailClientId) && { opacity: 0.5 }]}
          onPress={connect}
          disabled={busy || !settings.gmailClientId}
        >
          <Text style={styles.btnText}>Connect Drive</Text>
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
