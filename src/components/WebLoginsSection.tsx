import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { View, Text, TextInput, TouchableOpacity, StyleSheet } from 'react-native';
import { useTheme, ThemeColors, radius, space } from '../theme';
import { useToast } from './Toast';
import { SavedWebLogin, listWebLogins, removeWebLogin, saveWebLogin, validateLoginForm, webLoginsAvailable } from '../lib/webLogins';

/** Settings block: website accounts the background web agent may sign in to by itself. */
export function WebLoginsSection() {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const toast = useToast();
  const [list, setList] = useState<SavedWebLogin[]>([]);
  const [site, setSite] = useState('');
  const [user, setUser] = useState('');
  const [pass, setPass] = useState('');
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => setList(await listWebLogins()), []);
  useEffect(() => { refresh(); }, [refresh]);
  if (!webLoginsAvailable()) return null;

  const save = async () => {
    setBusy(true);
    try {
      const host = await saveWebLogin(site, user, pass);
      setSite(''); setUser(''); setPass(''); await refresh();
      toast(`Login saved for ${host}. Jarvis will use it only there.`, 'ok');
    } catch (e: any) { toast(e?.message ?? 'Could not save', 'error'); }
    setBusy(false);
  };

  return (
    <View style={styles.field}>
      <Text style={styles.label}>Website logins</Text>
      <Text style={styles.hint}>
        Accounts the background web agent may sign in to by itself. The password is encrypted with a key kept in this phone's
        Android Keystore; it is typed only on an https page of exactly that website, and it is never shown to Gemini or written to any log.
        A captcha or an OTP still asks you to finish it yourself. Save a separate address for a sign-in page on another host (e.g. accounts.example.com).
      </Text>
      {list.map(l => (
        <View key={l.host} style={styles.row}>
          <View style={{ flex: 1 }}>
            <Text style={styles.name}>{l.host}</Text>
            <Text style={styles.sub} numberOfLines={1}>{l.username} · password saved (hidden)</Text>
          </View>
          <TouchableOpacity onPress={async () => { await removeWebLogin(l.host); await refresh(); }} hitSlop={8}>
            <Text style={styles.remove}>Remove</Text>
          </TouchableOpacity>
        </View>
      ))}
      <TextInput style={styles.input} value={site} onChangeText={setSite} placeholder="Website, e.g. example.com" placeholderTextColor={colors.textFaint} autoCapitalize="none" autoCorrect={false} />
      <TextInput style={styles.input} value={user} onChangeText={setUser} placeholder="Username / e-mail / phone" placeholderTextColor={colors.textFaint} autoCapitalize="none" autoCorrect={false} />
      <TextInput style={styles.input} value={pass} onChangeText={setPass} placeholder="Password" placeholderTextColor={colors.textFaint} secureTextEntry autoCapitalize="none" autoCorrect={false} />
      <View style={styles.inline}>
        <TouchableOpacity style={[styles.btn, (busy || !!validateLoginForm(site, user, pass)) && { opacity: 0.5 }]} disabled={busy || !!validateLoginForm(site, user, pass)} onPress={save}>
          <Text style={styles.btnText}>Save login</Text>
        </TouchableOpacity>
      </View>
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
  btnText: { color: '#fff', fontWeight: '600', fontSize: 13 },
});
