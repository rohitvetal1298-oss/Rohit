import React, { useEffect, useState } from 'react';
import { Modal, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useTheme } from '../theme';
import { APIS, IPSTACK_KEY, runApi } from '../lib/apiTools';

export function ApiDrawer() {
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const [key, setKey] = useState('');
  const [api, setApi] = useState('ip');
  const [query, setQuery] = useState('');
  const [out, setOut] = useState('');
  useEffect(() => { AsyncStorage.getItem(IPSTACK_KEY).then(v => setKey(v ?? '')); }, []);
  const text = { color: colors.text, paddingVertical: 8 };
  const input = { color: colors.text, borderWidth: 1, borderColor: colors.border, borderRadius: 8, padding: 10, marginBottom: 8 };
  const current = APIS.find(a => a.id === api)!;
  const run = async () => { setOut('…'); setOut(await runApi(api, query)); };
  return (
    <>
      <Pressable onPress={() => setOpen(true)}><Text style={{ ...text, fontWeight: '700', fontSize: 16 }}>🧰 API Tools ›</Text></Pressable>
      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <View style={{ flex: 1, flexDirection: 'row', backgroundColor: '#0008' }}>
          <ScrollView keyboardShouldPersistTaps="handled" style={{ width: '86%', flexGrow: 0, backgroundColor: colors.bg }} contentContainerStyle={{ padding: 16, paddingTop: 48 }}>
            {APIS.map(a => (
              <Text key={a.id} style={{ ...text, fontWeight: a.id === api ? '700' : '400' }} onPress={() => { setApi(a.id); setOut(''); setQuery(''); }}>{a.id === api ? '● ' : '○ '}{a.label}</Text>
            ))}
            {api === 'ip' && <TextInput style={input} secureTextEntry autoCapitalize="none" placeholder="ipstack API key" placeholderTextColor={colors.border} value={key} onChangeText={v => { setKey(v); AsyncStorage.setItem(IPSTACK_KEY, v.trim()); }} />}
            <TextInput style={input} autoCapitalize="none" placeholder={current.hint} placeholderTextColor={colors.border} value={query} onChangeText={setQuery} onSubmitEditing={run} />
            <Text style={{ ...text, fontWeight: '700' }} onPress={run}>▶ Chalao</Text>
            <Text selectable style={text}>{out}</Text>
          </ScrollView>
          <Pressable style={{ flex: 1 }} onPress={() => setOpen(false)} />
        </View>
      </Modal>
    </>
  );
}
