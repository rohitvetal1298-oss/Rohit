import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Modal, View, Text, TextInput, TouchableOpacity, StyleSheet } from 'react-native';
import Ionicons from '@react-native-vector-icons/ionicons';
import { PIN_MAX } from '../lib/lock';
import { cancelSystemPin, onSystemPinRequest, PinRequest, submitSystemPin } from '../lib/systemGate';
import { useTheme, ThemeColors, radius, space } from '../theme';

/**
 * The PIN box for device-risking Shizuku actions.
 *
 * It subscribes to the gate itself, so it only needs to be mounted once. The
 * PIN is checked inside systemGate.ts; nothing typed here is sent to the model
 * or to Gemini. What is shown is built from the real command, not from the
 * model's wording.
 */
export function SystemPinDialog() {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const [req, setReq] = useState<PinRequest | null>(null);
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [left, setLeft] = useState(0);
  const lastId = useRef<string | null>(null);

  useEffect(() => onSystemPinRequest(next => setReq(next)), []);

  // New request: clear the box and restart the visible countdown.
  useEffect(() => {
    if (!req || req.id === lastId.current) return;
    lastId.current = req.id;
    setPin('');
    setError('');
    setLeft(Math.max(1, Math.round(req.timeoutMs / 1000)));
  }, [req]);

  useEffect(() => {
    if (!req) return;
    const timer = setInterval(() => setLeft(prev => Math.max(0, prev - 1)), 1000);
    return () => clearInterval(timer);
  }, [req?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!req) return null;

  const submit = () => {
    const result = submitSystemPin(req.id, pin);
    setPin('');
    if (result === 'wrong') setError('Wrong PIN. Try again.');
  };

  const triesText = req.triesLeft < 3 ? ` · ${req.triesLeft} ${req.triesLeft === 1 ? 'try' : 'tries'} left` : '';

  return (
    <Modal visible transparent animationType="fade" onRequestClose={() => cancelSystemPin(req.id)}>
      <View style={styles.scrim}>
        <View style={styles.card}>
          <View style={styles.head}>
            <View style={styles.iconWrap}>
              <Ionicons name="lock-closed-outline" size={18} color={colors.accent} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.title}>PIN needed</Text>
              <Text style={styles.sub}>This action can change or harm your phone{triesText}</Text>
            </View>
            <Text style={styles.countdown}>{left}s</Text>
          </View>

          <Text style={styles.description}>{req.description}</Text>

          <TextInput
            style={styles.input}
            value={pin}
            onChangeText={t => {
              setPin(t.replace(/\D/g, '').slice(0, PIN_MAX));
              if (error) setError('');
            }}
            placeholder="Your app PIN"
            placeholderTextColor={colors.textFaint}
            keyboardType="number-pad"
            secureTextEntry
            autoFocus
            maxLength={PIN_MAX}
            onSubmitEditing={submit}
          />
          {!!error && <Text style={styles.error}>{error}</Text>}

          <Text style={styles.note}>
            Type it here, never say it aloud. Wrong PIN, Cancel or no answer: the action does not run.
          </Text>

          <View style={styles.row}>
            <TouchableOpacity style={[styles.btn, styles.deny]} onPress={() => cancelSystemPin(req.id)}>
              <Text style={styles.denyText}>Cancel</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.btn, styles.approve, pin.length < 4 && styles.disabled]}
              disabled={pin.length < 4}
              onPress={submit}>
              <Ionicons name="checkmark" size={16} color="#fff" />
              <Text style={styles.approveText}>Allow</Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    scrim: { flex: 1, backgroundColor: 'rgba(0,0,0,0.8)', alignItems: 'center', justifyContent: 'center', padding: space(6) },
    card: {
      width: '100%',
      maxWidth: 440,
      backgroundColor: colors.bgRaised,
      borderWidth: 1.5,
      borderColor: colors.accent,
      borderRadius: radius.lg,
      padding: space(5),
      gap: space(3),
    },
    head: { flexDirection: 'row', alignItems: 'center', gap: space(3) },
    iconWrap: { width: 34, height: 34, borderRadius: 17, backgroundColor: colors.accentDim, alignItems: 'center', justifyContent: 'center' },
    title: { color: colors.text, fontSize: 16, fontWeight: '700' },
    sub: { color: colors.textFaint, fontSize: 11, marginTop: 2 },
    countdown: { color: colors.accent, fontSize: 13, fontWeight: '700' },
    description: {
      color: colors.text,
      fontSize: 13,
      lineHeight: 19,
      backgroundColor: colors.bgInput,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: radius.md,
      padding: space(3),
    },
    input: {
      color: colors.text,
      fontSize: 22,
      letterSpacing: 8,
      textAlign: 'center',
      backgroundColor: colors.bgInput,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: radius.md,
      paddingVertical: space(3),
    },
    error: { color: '#e5484d', fontSize: 12, textAlign: 'center' },
    note: { color: colors.textFaint, fontSize: 11, lineHeight: 16 },
    row: { flexDirection: 'row', gap: space(3), marginTop: space(1) },
    btn: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space(1), paddingVertical: space(3), borderRadius: radius.md },
    deny: { borderWidth: 1, borderColor: colors.border, backgroundColor: colors.bgInput },
    denyText: { color: colors.textDim, fontWeight: '700', fontSize: 14 },
    approve: { backgroundColor: colors.accent },
    approveText: { color: '#fff', fontWeight: '700', fontSize: 14 },
    disabled: { opacity: 0.45 },
  });
