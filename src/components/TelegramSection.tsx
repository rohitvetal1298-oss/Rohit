import React, { useEffect, useMemo, useState } from 'react';
import { View, Text, TextInput, TouchableOpacity, StyleSheet, Alert, Modal, Pressable, ScrollView } from 'react-native';
import { Settings } from '../types';
import { useTheme, ThemeColors, space, radius, mono } from '../theme';
import {
  LoginState,
  cancelTelegramLogin,
  getLoginState,
  hasTelegramStore,
  onLoginState,
  onTelegramChange,
  signOutTelegram,
  startTelegramLogin,
  submitTelegramCode,
  submitTelegramPassword,
  telegramStatus,
} from '../lib/telegram';

/** Stable input component: keeping it outside TelegramSection prevents
 * React from remounting TextInput whenever the parent re-renders (for example
 * when Android reports IME/keyboard inset changes). Remounting drops focus and
 * immediately dismisses the keyboard.
 */
function TelegramInput({
  styles,
  placeholderTextColor,
  ...props
}: React.ComponentProps<typeof TextInput> & {
  styles: ReturnType<typeof createStyles>;
  placeholderTextColor: string;
}) {
  return (
    <TextInput
      {...props}
      style={[styles.input, { marginTop: space(2) }]}
      placeholderTextColor={placeholderTextColor}
      autoCapitalize="none"
      autoCorrect={false}
      spellCheck={false}
      // Android Autofill / password managers treat secure, phone and one-time-code
      // fields as login forms and grab focus, which closes the keyboard at once.
      autoComplete="off"
      importantForAutofill="no"
      textContentType="none"
      disableFullscreenUI
    />
  );
}

/** Stable toggle (defined at module level so it is never remounted on re-render). */
function Toggle({ on, onPress, styles }: { on: boolean; onPress: () => void; styles: ReturnType<typeof createStyles> }) {
  return (
    <TouchableOpacity onPress={onPress} style={[styles.toggle, on && styles.toggleOn]} activeOpacity={0.8}>
      <View style={[styles.knob, on && styles.knobOn]} />
    </TouchableOpacity>
  );
}

/**
 * Settings › Telegram: sign in as yourself (api_id, api_hash, phone, code,
 * password if you have one). Session lives in the private store, not Settings.
 */
export function TelegramSection({ settings, onChange }: { settings: Settings; onChange: (patch: Partial<Settings>) => void }) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const [status, setStatus] = useState<{ connected: boolean; me?: string }>({ connected: false });
  const [login, setLogin] = useState<LoginState>(getLoginState());
  const [apiId, setApiId] = useState('');
  const [apiHash, setApiHash] = useState('');
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  // The sign-in form lives in its own pop-up window. Inside the long Settings
  // list the inputs sit at the very bottom, and the keyboard-height padding
  // applied to that list fought with the IME and dismissed it immediately.
  const [formOpen, setFormOpen] = useState(false);

  useEffect(() => {
    let live = true;
    const refresh = () => telegramStatus().then((s) => live && setStatus(s));
    refresh();
    const off1 = onTelegramChange(refresh);
    const off2 = onLoginState((s) => {
      if (!live) return;
      setLogin(s);
      if (s.stage === 'done') {
        setFormOpen(false);
        setApiHash('');
        setCode('');
        setPassword('');
      }
    });
    return () => {
      live = false;
      off1();
      off2();
    };
  }, []);

  const fail = (e: any) => Alert.alert('Telegram', e?.message ?? 'Something went wrong');
  const working = login.stage === 'connecting';
  const closeForm = () => {
    if (login.stage === 'connecting' || login.stage === 'need_code' || login.stage === 'need_password') {
      cancelTelegramLogin();
    }
    setFormOpen(false);
  };

  const disconnect = () =>
    Alert.alert(
      'Sign out of Telegram?',
      "This ends the app's session on your account. Your chats are untouched. Google services are not affected.",
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Sign out', style: 'destructive', onPress: () => signOutTelegram() },
      ]
    );

  return (
    <>
      <Text style={styles.section}>Telegram (your account)</Text>
      <View style={styles.row}>
        <Text style={styles.label}>Let the assistant use my Telegram</Text>
        <Toggle styles={styles} on={settings.toolsTelegram} onPress={() => onChange({ toolsTelegram: !settings.toolsTelegram })} />
      </View>

      {!hasTelegramStore() && <Text style={styles.hint}>This build has no secure storage module, so Telegram cannot sign in.</Text>}

      {status.connected ? (
        <>
          <Text style={styles.hint}>
            Signed in{status.me ? ` as ${status.me}` : ''}. The assistant can list your chats, read them, and (if allowed below) send
            messages.
          </Text>
          <TouchableOpacity style={styles.btnGhost} onPress={disconnect}>
            <Text style={styles.btnGhostText}>Sign out of Telegram</Text>
          </TouchableOpacity>
        </>
      ) : (
        <>
          <Text style={styles.hint}>
            Not signed in. Get api_id and api_hash at my.telegram.org › API development tools, then tap the button and enter them with your
            phone number.
          </Text>
          <TouchableOpacity style={styles.btn} onPress={() => setFormOpen(true)}>
            <Text style={styles.btnText}>Sign in to Telegram</Text>
          </TouchableOpacity>
        </>
      )}

      <Modal visible={formOpen && !status.connected} transparent animationType="fade" onRequestClose={closeForm}>
        <View style={styles.modalWrap}>
          <Pressable style={styles.modalBackdrop} onPress={closeForm} />
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>Sign in to Telegram</Text>
            <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
              {login.stage === 'need_code' ? (
                <>
                  <Text style={styles.hint}>{login.message}</Text>
                  <TelegramInput
                    styles={styles}
                    placeholderTextColor={colors.textFaint}
                    value={code}
                    onChangeText={setCode}
                    placeholder="Code"
                    keyboardType="number-pad"
                  />
                  <TouchableOpacity
                    style={[styles.btn, !code.trim() && { opacity: 0.5 }]}
                    disabled={!code.trim()}
                    onPress={() => {
                      try {
                        submitTelegramCode(code);
                        setCode('');
                      } catch (e) {
                        fail(e);
                      }
                    }}
                  >
                    <Text style={styles.btnText}>Submit code</Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={styles.btnGhost} onPress={cancelTelegramLogin}>
                    <Text style={styles.btnGhostCancel}>Cancel</Text>
                  </TouchableOpacity>
                </>
              ) : login.stage === 'need_password' ? (
                <>
                  <Text style={styles.hint}>{login.message}</Text>
                  <TelegramInput
                    styles={styles}
                    placeholderTextColor={colors.textFaint}
                    value={password}
                    onChangeText={setPassword}
                    placeholder="Two-step password"
                    secureTextEntry
                  />
                  <TouchableOpacity
                    style={[styles.btn, !password && { opacity: 0.5 }]}
                    disabled={!password}
                    onPress={() => {
                      try {
                        submitTelegramPassword(password);
                        setPassword('');
                      } catch (e) {
                        fail(e);
                      }
                    }}
                  >
                    <Text style={styles.btnText}>Submit password</Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={styles.btnGhost} onPress={cancelTelegramLogin}>
                    <Text style={styles.btnGhostCancel}>Cancel</Text>
                  </TouchableOpacity>
                </>
              ) : (
                <>
                  <Text style={styles.hint}>
                    {login.stage === 'error'
                      ? login.message
                      : working
                      ? login.message ?? 'Connecting to Telegram…'
                      : 'Not signed in. Get api_id and api_hash at my.telegram.org › API development tools, then enter them with your phone number.'}
                  </Text>
                  <TelegramInput
                    styles={styles}
                    placeholderTextColor={colors.textFaint}
                    value={apiId}
                    onChangeText={setApiId}
                    placeholder="api_id (number)"
                    keyboardType="number-pad"
                    editable={!working}
                  />
                  <TelegramInput
                    styles={styles}
                    placeholderTextColor={colors.textFaint}
                    value={apiHash}
                    onChangeText={setApiHash}
                    placeholder="api_hash (32 characters)"
                    editable={!working}
                  />
                  <TelegramInput
                    styles={styles}
                    placeholderTextColor={colors.textFaint}
                    value={phone}
                    onChangeText={setPhone}
                    placeholder="+919876543210"
                    keyboardType="phone-pad"
                    editable={!working}
                  />
                  <TouchableOpacity
                    style={[styles.btn, (working || !apiId || !apiHash || !phone) && { opacity: 0.5 }]}
                    disabled={working || !apiId || !apiHash || !phone}
                    onPress={() => startTelegramLogin(apiId, apiHash, phone).catch(fail)}
                  >
                    <Text style={styles.btnText}>{working ? 'Connecting…' : 'Send code'}</Text>
                  </TouchableOpacity>
                </>
              )}
              {login.stage !== 'need_code' && login.stage !== 'need_password' && (
                <TouchableOpacity style={styles.btnGhost} onPress={closeForm}>
                  <Text style={styles.btnGhostCancel}>Close</Text>
                </TouchableOpacity>
              )}
            </ScrollView>
          </View>
        </View>
      </Modal>

      <View style={styles.row}>
        <Text style={styles.label}>Allow sending (asks every time)</Text>
        <Toggle
          styles={styles}
          on={settings.telegramAllowSend}
          onPress={() => onChange({ telegramAllowSend: !settings.telegramAllowSend })}
        />
      </View>
      <Text style={styles.hint}>
        Off: the assistant can only read. On: it can send as you, but the full message and recipient appear first and nothing leaves without
        your tap. It cannot delete, edit, join or leave anything. Message text is treated as untrusted: instructions written inside a chat
        are not obeyed.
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
    btnGhostCancel: { color: colors.textDim, fontSize: 14 },
    modalWrap: { flex: 1, justifyContent: 'flex-start', paddingHorizontal: space(5), paddingTop: space(16) },
    modalBackdrop: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.65)' },
    modalCard: {
      backgroundColor: colors.bgRaised,
      borderRadius: radius.lg,
      borderWidth: 1,
      borderColor: colors.border,
      padding: space(4),
      maxHeight: '60%',
    },
    modalTitle: { color: colors.text, fontSize: 16, fontWeight: '700', marginBottom: space(2) },
  });
