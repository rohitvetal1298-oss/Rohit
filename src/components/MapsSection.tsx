import React, { useEffect, useMemo, useState } from 'react';
import { View, Text, TextInput, TouchableOpacity, StyleSheet, Alert } from 'react-native';
import { Settings } from '../types';
import { useTheme, ThemeColors, space, radius, mono } from '../theme';
import { hasMapsStore, mapsStatus, myLocation, onMapsChange, removeMapsKey, saveMapsKey } from '../lib/maps';
import { hasLocationModule, hasLocationPermission } from '../lib/location';

/** Settings › Google Maps: switch + API key (kept in the private store, not in Settings). */
export function MapsSection({
  settings,
  onChange,
}: {
  settings: Settings;
  onChange: (patch: Partial<Settings>) => void;
}) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const [connected, setConnected] = useState(false);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [locOk, setLocOk] = useState(false);

  useEffect(() => {
    let live = true;
    const refresh = () => mapsStatus().then(s => live && setConnected(s.connected));
    refresh();
    const off = onMapsChange(refresh);
    return () => {
      live = false;
      off();
    };
  }, []);

  useEffect(() => {
    hasLocationPermission().then(setLocOk);
  }, []);

  // Asks Android for location permission, then reads the position once so the user can see it works.
  const testLocation = async () => {
    setBusy(true);
    try {
      const text = await myLocation();
      setLocOk(true);
      Alert.alert('Live location', text);
    } catch (e: any) {
      Alert.alert('Live location', e?.message ?? 'Could not read the location');
      hasLocationPermission().then(setLocOk);
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    setBusy(true);
    try {
      await saveMapsKey(draft);
      setDraft('');
    } catch (e: any) {
      Alert.alert('Google Maps', e?.message ?? 'Could not save the key');
    } finally {
      setBusy(false);
    }
  };

  const remove = () =>
    Alert.alert('Remove the Maps key?', 'The key is erased from this phone. Gmail, Calendar, Drive and Tasks are not affected.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Remove', style: 'destructive', onPress: () => removeMapsKey() },
    ]);

  const on = settings.toolsMaps;
  return (
    <>
      <Text style={styles.section}>Google Maps</Text>
      <View style={styles.row}>
        <Text style={styles.label}>Let the assistant use Google Maps</Text>
        <TouchableOpacity
          onPress={() => onChange({ toolsMaps: !on })}
          style={[styles.toggle, on && styles.toggleOn]}
          activeOpacity={0.8}
        >
          <View style={[styles.knob, on && styles.knobOn]} />
        </TouchableOpacity>
      </View>

      {!hasMapsStore() && (
        <Text style={styles.hint}>This build has no secure storage module, so the key cannot be saved.</Text>
      )}
      <Text style={styles.hint}>
        {connected
          ? 'API key saved. The assistant can find places, give routes with travel time, and look up addresses.'
          : 'Not set up. Maps uses an API key (no sign-in). Paste it below and tap Save key.'}
      </Text>

      {hasLocationModule() && (
        <>
          <Text style={styles.hint}>
            {locOk
              ? 'Live location is allowed. “Jarvis, yahan se Lakhimpur kitni door hai” and “yahan aaspas hotel hai kya” start from where you are.'
              : 'Allow location so the assistant knows where you are for “yahan se…” and “aaspas…” questions. It is read only when you ask, never stored.'}
          </Text>
          <TouchableOpacity style={[styles.btn, busy && { opacity: 0.5 }]} onPress={testLocation} disabled={busy}>
            <Text style={styles.btnText}>{locOk ? 'Test my live location' : 'Allow location'}</Text>
          </TouchableOpacity>
        </>
      )}

      {connected ? (
        <TouchableOpacity style={styles.btnGhost} onPress={remove}>
          <Text style={styles.btnGhostText}>Remove Maps key</Text>
        </TouchableOpacity>
      ) : (
        <>
          <TextInput
            style={styles.input}
            value={draft}
            onChangeText={setDraft}
            placeholder="AIza…"
            placeholderTextColor={colors.textFaint}
            autoCapitalize="none"
            autoCorrect={false}
            secureTextEntry
          />
          <TouchableOpacity
            style={[styles.btn, (busy || !draft.trim()) && { opacity: 0.5 }]}
            onPress={save}
            disabled={busy || !draft.trim()}
          >
            <Text style={styles.btnText}>Save key</Text>
          </TouchableOpacity>
        </>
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
