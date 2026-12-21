import React, { useEffect, useMemo, useState } from 'react';
import { View, Text, TextInput, TouchableOpacity, StyleSheet, Alert } from 'react-native';
import { Settings } from '../types';
import { useTheme, ThemeColors, space, radius, mono } from '../theme';
import { hasYouTubeStore, onYouTubeChange, removeYouTubeApiKey, saveYouTubeApiKey, signOutYouTube, startYouTubeSignIn, youtubeStatus } from '../lib/youtube';

export function YouTubeSection({ settings, onChange }: { settings: Settings; onChange: (patch: Partial<Settings>) => void }) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const [status, setStatus] = useState({ oauthConnected: false, apiKeySaved: false });
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    const refresh = () => youtubeStatus().then(s => live && setStatus(s));
    refresh(); const off = onYouTubeChange(refresh);
    return () => { live = false; off(); };
  }, []);
  const connect = async () => {
    setBusy(true);
    try { await startYouTubeSignIn(settings.gmailClientId); }
    catch (e: any) { Alert.alert('YouTube', e?.message ?? 'Could not start sign-in'); }
    finally { setBusy(false); }
  };
  const saveKey = async () => {
    setBusy(true);
    try { await saveYouTubeApiKey(draft); setDraft(''); }
    catch (e: any) { Alert.alert('YouTube API key', e?.message ?? 'Could not save key'); }
    finally { setBusy(false); }
  };
  const disconnect = () => Alert.alert('Disconnect YouTube OAuth?', 'Only the YouTube OAuth token is revoked. Gmail, Calendar, Tasks and Keep remain connected.', [
    { text: 'Cancel', style: 'cancel' }, { text: 'Disconnect', style: 'destructive', onPress: () => signOutYouTube() },
  ]);
  const removeKey = () => Alert.alert('Remove YouTube API key?', 'Only the public-data API key is removed. OAuth and other Google services remain connected.', [
    { text: 'Cancel', style: 'cancel' }, { text: 'Remove', style: 'destructive', onPress: () => removeYouTubeApiKey() },
  ]);
  return <>
    <Text style={styles.section}>YouTube</Text>
    <View style={styles.row}><Text style={styles.label}>Let the assistant use YouTube</Text><TouchableOpacity onPress={() => onChange({ toolsYouTube: !settings.toolsYouTube })} style={[styles.toggle, settings.toolsYouTube && styles.toggleOn]} activeOpacity={0.8}><View style={[styles.knob, settings.toolsYouTube && styles.knobOn]} /></TouchableOpacity></View>
    <Text style={styles.hint}>API key: public video search and public metadata only. It cannot access your private channel.</Text>
    {!hasYouTubeStore() && <Text style={styles.hint}>Secure storage is unavailable in this build.</Text>}
    {status.apiKeySaved ? <TouchableOpacity style={styles.btnGhost} onPress={removeKey}><Text style={styles.btnGhostText}>Remove YouTube API key</Text></TouchableOpacity> : <>
      <TextInput style={styles.input} value={draft} onChangeText={setDraft} placeholder="YouTube API key (AIza…)" placeholderTextColor={colors.textFaint} autoCapitalize="none" autoCorrect={false} secureTextEntry />
      <TouchableOpacity style={[styles.btn, (!draft.trim() || busy) && { opacity: 0.5 }]} onPress={saveKey} disabled={!draft.trim() || busy}><Text style={styles.btnText}>Save YouTube API key</Text></TouchableOpacity>
    </>}
    <Text style={styles.hint}>Assistant tools: public video search uses the API key; channel and recent-upload details use the separate read-only OAuth token.
    </Text>
    <Text style={styles.hint}>OAuth: separate YouTube-only token with the read-only youtube scope. It uses the Google Client ID entered in the Gmail section, but does not reuse Gmail's token.</Text>
    {status.oauthConnected ? <TouchableOpacity style={styles.btnGhost} onPress={disconnect}><Text style={styles.btnGhostText}>Disconnect YouTube account</Text></TouchableOpacity> : <TouchableOpacity style={[styles.btn, (busy || !settings.gmailClientId) && { opacity: 0.5 }]} onPress={connect} disabled={busy || !settings.gmailClientId}><Text style={styles.btnText}>Connect YouTube account</Text></TouchableOpacity>}
    {!settings.gmailClientId && <Text style={styles.hint}>Enter your Google OAuth Client ID in Settings › Gmail first. YouTube still receives its own separate consent and token.</Text>}
  </>;
}
const createStyles = (colors: ThemeColors) => StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: space(2) },
  label: { color: colors.text, fontSize: 14, flex: 1, paddingRight: space(3) },
  toggle: { width: 46, height: 28, borderRadius: 14, backgroundColor: colors.border, padding: 3, justifyContent: 'center' },
  toggleOn: { backgroundColor: colors.accent },
  knob: { width: 22, height: 22, borderRadius: 11, backgroundColor: '#fff' },
  knobOn: { alignSelf: 'flex-end' },
  section: { color: colors.textDim, fontSize: 12, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.8, marginTop: space(6), marginBottom: space(2) },
  hint: { color: colors.textFaint, fontSize: 11, marginTop: space(1), marginBottom: space(2) },
  input: { backgroundColor: colors.bgInput, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, color: colors.text, paddingHorizontal: space(3), paddingVertical: space(2.5), fontSize: 12, fontFamily: mono },
  btn: { backgroundColor: colors.accent, borderRadius: radius.md, paddingVertical: space(3), alignItems: 'center', marginTop: space(2) },
  btnText: { color: '#fff', fontWeight: '600', fontSize: 14 },
  btnGhost: { borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, paddingVertical: space(3), alignItems: 'center', marginTop: space(2) },
  btnGhostText: { color: colors.danger, fontSize: 14 },
});
