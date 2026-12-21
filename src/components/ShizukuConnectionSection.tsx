import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import Ionicons from '@react-native-vector-icons/ionicons';
import { getShizukuStatus, requestShizukuPermission, ShizukuStatus } from '../lib/shizuku';
import { useTheme, radius, space } from '../theme';

/**
 * Shizuku connection card.
 *
 * Shizuku is started by the user in the Shizuku app (normally through Wireless
 * debugging). AmitAI only reads its state and requests its own permission after
 * an explicit tap; it never tries to start Shizuku or change Android settings.
 */
export function ShizukuConnectionSection() {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const [status, setStatus] = useState<ShizukuStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [requesting, setRequesting] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      setStatus(await getShizukuStatus());
    } catch (error: any) {
      Alert.alert('Shizuku status error', error?.message ?? 'Unable to read Shizuku status.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let mounted = true;
    const read = async () => {
      try {
        const next = await getShizukuStatus();
        if (mounted) setStatus(next);
      } catch {
        if (mounted) setStatus({
          installed: false,
          binderAlive: false,
          permissionGranted: false,
          ready: false,
          engine: 'shizuku',
        });
      }
    };
    read();
    const timer = setInterval(read, 4000);
    return () => {
      mounted = false;
      clearInterval(timer);
    };
  }, []);

  const connect = async () => {
    if (!status?.installed) {
      Alert.alert('Shizuku not found', 'Install the Shizuku app, then return here.');
      return;
    }
    if (!status.binderAlive) {
      Alert.alert(
        'Shizuku is not running',
        'Open the Shizuku app, start it with Wireless debugging, then return and tap Refresh.',
      );
      return;
    }
    setRequesting(true);
    try {
      const next = await requestShizukuPermission();
      setStatus(next);
      if (next.ready && next.permissionGranted) {
        Alert.alert('Connected', 'AmitAI has Shizuku permission. Shizuku automation is ready.');
      } else {
        Alert.alert('Permission not granted', 'Allow AmitAI in the Shizuku permission dialog, then refresh.');
      }
    } catch (error: any) {
      Alert.alert('Shizuku connection failed', error?.message ?? 'Permission request failed.');
      await refresh();
    } finally {
      setRequesting(false);
    }
  };

  const ready = !!status?.ready && !!status?.permissionGranted;
  const stateText = ready
    ? 'Connected · permission granted'
    : !status
      ? 'Checking Shizuku…'
      : !status.installed
        ? 'Shizuku app not detected'
        : !status.binderAlive
          ? 'Shizuku app found · service not running'
          : 'Shizuku running · permission needed';

  return (
    <View style={styles.wrap}>
      <View style={styles.headingRow}>
        <View style={styles.headingIcon}>
          <Ionicons name="link-outline" size={19} color={colors.accent} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={styles.title}>Shizuku connection</Text>
          <Text style={styles.subtitle}>Shizuku-first automation bridge</Text>
        </View>
        <View style={[styles.statusDot, { backgroundColor: ready ? colors.ok : colors.textFaint }]} />
      </View>

      <View style={styles.statusRow}>
        <Text style={styles.statusText}>{stateText}</Text>
        {loading && <ActivityIndicator size="small" color={colors.accent} />}
      </View>

      {!ready && (
        <Text style={styles.hint}>
          {!status?.installed
            ? 'Install Shizuku and start its service first.'
            : !status.binderAlive
              ? 'Shizuku must show Running in its own app. Wireless debugging must remain active.'
              : 'Tap Connect and approve the AmitAI permission request in Shizuku.'}
        </Text>
      )}

      <View style={styles.actions}>
        <TouchableOpacity
          accessibilityRole="button"
          style={styles.secondaryButton}
          onPress={refresh}
          disabled={loading || requesting}
        >
          <Ionicons name="refresh-outline" size={16} color={colors.text} />
          <Text style={styles.secondaryText}>Refresh</Text>
        </TouchableOpacity>
        <TouchableOpacity
          accessibilityRole="button"
          style={[styles.primaryButton, ready && styles.connectedButton]}
          onPress={connect}
          disabled={requesting || ready}
        >
          {requesting ? (
            <ActivityIndicator size="small" color="#fff" />
          ) : (
            <>
              <Ionicons name={ready ? 'checkmark-circle' : 'link-outline'} size={16} color="#fff" />
              <Text style={styles.primaryText}>{ready ? 'Connected' : 'Connect Shizuku'}</Text>
            </>
          )}
        </TouchableOpacity>
      </View>
    </View>
  );
}

const createStyles = (colors: ReturnType<typeof useTheme>['colors']) =>
  StyleSheet.create({
    wrap: {
      backgroundColor: colors.bgRaised,
      borderColor: colors.border,
      borderWidth: 1,
      borderRadius: radius.md,
      padding: space(3),
      marginBottom: space(4),
      gap: space(2),
    },
    headingRow: { flexDirection: 'row', alignItems: 'center', gap: space(2) },
    headingIcon: {
      width: 34,
      height: 34,
      borderRadius: radius.sm,
      backgroundColor: colors.accentDim,
      alignItems: 'center',
      justifyContent: 'center',
    },
    title: { color: colors.text, fontSize: 15, fontWeight: '700' },
    subtitle: { color: colors.textFaint, fontSize: 11, marginTop: 2 },
    statusDot: { width: 9, height: 9, borderRadius: 5 },
    statusRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    statusText: { color: colors.text, fontSize: 13, fontWeight: '600' },
    hint: { color: colors.textFaint, fontSize: 11, lineHeight: 16 },
    actions: { flexDirection: 'row', gap: space(2), marginTop: space(1) },
    secondaryButton: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: space(1),
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: radius.sm,
      paddingHorizontal: space(3),
      paddingVertical: space(2),
    },
    secondaryText: { color: colors.text, fontSize: 12, fontWeight: '600' },
    primaryButton: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: space(1),
      backgroundColor: colors.accent,
      borderRadius: radius.sm,
      paddingHorizontal: space(3),
      paddingVertical: space(2),
    },
    connectedButton: { backgroundColor: colors.ok },
    primaryText: { color: '#fff', fontSize: 12, fontWeight: '700' },
  });
