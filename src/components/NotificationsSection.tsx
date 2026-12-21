import React, { useEffect, useMemo, useState } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, Alert, AppState } from 'react-native';
import { Settings } from '../types';
import { useTheme, ThemeColors, space, radius } from '../theme';
import {
  clearNotifications,
  hasNotificationBridge,
  onNotificationAccessChange,
  openNotificationAccessSettings,
  refreshNotificationAccess,
} from '../lib/notifications';

/**
 * Settings › Notifications: switch + the Android "Notification access" hand-off.
 * Android itself asks for the permission on its own screen; there is no sign-in.
 */
export function NotificationsSection({
  settings,
  onChange,
}: {
  settings: Settings;
  onChange: (patch: Partial<Settings>) => void;
}) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const [granted, setGranted] = useState(false);

  useEffect(() => {
    let live = true;
    const refresh = () => refreshNotificationAccess().then(ok => live && setGranted(ok));
    refresh();
    const off = onNotificationAccessChange(refresh);
    const sub = AppState.addEventListener('change', st => {
      if (st === 'active') refresh();
    });
    return () => {
      live = false;
      off();
      sub.remove();
    };
  }, []);

  const open = async () => {
    try {
      await openNotificationAccessSettings();
    } catch (e: any) {
      Alert.alert('Notifications', e?.message ?? 'Could not open the settings');
    }
  };

  const clear = () =>
    Alert.alert('Clear saved notifications?', 'The notifications प्रथम has kept on this phone are erased. New ones are still saved while the switch is on.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Clear', style: 'destructive', onPress: () => clearNotifications() },
    ]);

  const on = settings.toolsNotifications;
  return (
    <>
      <Text style={styles.section}>Notifications (WhatsApp, SMS, OTP…)</Text>
      <View style={styles.row}>
        <Text style={styles.label}>Let the assistant read my notifications</Text>
        <TouchableOpacity
          onPress={() => onChange({ toolsNotifications: !on })}
          style={[styles.toggle, on && styles.toggleOn]}
          activeOpacity={0.8}
        >
          <View style={[styles.knob, on && styles.knobOn]} />
        </TouchableOpacity>
      </View>

      {!hasNotificationBridge() && (
        <Text style={styles.hint}>This build has no notification module, so this cannot work.</Text>
      )}
      <Text style={styles.hint}>
        {granted
          ? 'Notification access is on. The assistant can summarise recent notifications and find an OTP when you ask. It only reads: it cannot reply to, open or dismiss anything. Notifications are kept on this phone for 48 hours at most. What you ask about is sent to your AI provider like any other message.'
          : 'Notification access is off. Tap the button, find प्रथम in the list and switch it on. If Android says the setting is restricted, open App info › ⋮ › Allow restricted settings first.'}
      </Text>

      <TouchableOpacity style={granted ? styles.btnGhost : styles.btn} onPress={open}>
        <Text style={granted ? styles.btnGhostCancel : styles.btnText}>
          {granted ? 'Open notification access settings' : 'Turn on notification access'}
        </Text>
      </TouchableOpacity>
      {granted && (
        <TouchableOpacity style={styles.btnGhost} onPress={clear}>
          <Text style={styles.btnGhostText}>Clear saved notifications</Text>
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
    btnGhostCancel: { color: colors.textDim, fontSize: 14 },
  });
