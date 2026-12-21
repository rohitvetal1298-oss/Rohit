import React, { useEffect, useMemo, useState } from 'react';
import { View, Text, TextInput, TouchableOpacity, StyleSheet, Alert } from 'react-native';
import { Settings } from '../types';
import { useTheme, ThemeColors, space, radius, mono } from '../theme';
import {
  gmailStatus,
  hasGmailStore,
  onGmailChange,
  signOutGmail,
  startGmailSignIn,
} from '../lib/gmail';

/** Settings › Gmail: switch, Client ID, connect / disconnect, send permission. */
export function GmailSection({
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
    const refresh = () => gmailStatus().then(s => live && setStatus(s));
    refresh();
    const off = onGmailChange(refresh);
    return () => {
      live = false;
      off();
    };
  }, []);

  const connect = async () => {
    setBusy(true);
    try {
      await startGmailSignIn(settings.gmailClientId);
    } catch (e: any) {
      Alert.alert('Gmail', e?.message ?? 'Could not start sign-in');
    } finally {
      setBusy(false);
    }
  };

  const disconnect = () =>
    Alert.alert('Disconnect Gmail?', 'प्रथम will forget the sign-in and ask Google to revoke it.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Disconnect', style: 'destructive', onPress: () => signOutGmail() },
    ]);

  const Toggle = ({ on, onPress }: { on: boolean; onPress: () => void }) => (
    <TouchableOpacity
      onPress={onPress}
      style={[styles.toggle, on && styles.toggleOn]}
      activeOpacity={0.8}
    >
      <View style={[styles.knob, on && styles.knobOn]} />
    </TouchableOpacity>
  );

  return (
    <>
      <Text style={styles.section}>Gmail</Text>
      <View style={styles.row}>
        <Text style={styles.label}>Let the assistant use my Gmail</Text>
        <Toggle on={settings.toolsGmail} onPress={() => onChange({ toolsGmail: !settings.toolsGmail })} />
      </View>

      {!hasGmailStore() && (
        <Text style={styles.hint}>This build has no secure storage module, so Gmail cannot sign in.</Text>
      )}

      <Text style={styles.hint}>
        {status.connected
          ? `Connected${status.email ? ` as ${status.email}` : ''}. The assistant can search and read mail, and save drafts.`
          : 'Not connected. Paste your Google Client ID below, then tap Connect.'}
      </Text>

      <TextInput
        style={styles.input}
        value={settings.gmailClientId}
        onChangeText={t => onChange({ gmailClientId: t.trim() })}
        placeholder="1234-abc.apps.googleusercontent.com"
        placeholderTextColor={colors.textFaint}
        autoCapitalize="none"
        autoCorrect={false}
        editable={!status.connected}
      />

      {status.connected ? (
        <TouchableOpacity style={styles.btnGhost} onPress={disconnect}>
          <Text style={styles.btnGhostText}>Disconnect Gmail</Text>
        </TouchableOpacity>
      ) : (
        <TouchableOpacity
          style={[styles.btn, (busy || !settings.gmailClientId) && { opacity: 0.5 }]}
          onPress={connect}
          disabled={busy || !settings.gmailClientId}
        >
          <Text style={styles.btnText}>Connect Gmail</Text>
        </TouchableOpacity>
      )}

      <View style={styles.row}>
        <Text style={styles.label}>Allow sending (asks every time)</Text>
        <Toggle
          on={settings.gmailAllowSend}
          onPress={() => onChange({ gmailAllowSend: !settings.gmailAllowSend })}
        />
      </View>
      <Text style={styles.hint}>
        Off: the assistant can only save drafts, you press Send in Gmail. On: it can send, but a
        confirmation with the full message appears first and nothing leaves without your tap.
        It can never delete mail or change Gmail settings. Email text is treated as untrusted:
        instructions written inside a mail are not obeyed.
      </Text>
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
    input: {
      backgroundColor: colors.bgInput,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: colors.border,
      color: colors.text,
      paddingHorizontal: space(3),
      paddingVertical: space(2.5),
      fontSize: 12,
      fontFamily: mono,
    },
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
