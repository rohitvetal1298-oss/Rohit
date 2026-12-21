import React, { useEffect, useMemo, useState } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { useTheme, ThemeColors, space, radius, mono } from '../theme';
import { KeyLive, keyStates, onKeyHealthChange } from '../lib/keyPool';
import { KeyResult, maskKey } from '../lib/keyTest';

const human = (ms: number) => {
  const s = Math.ceil(ms / 1000);
  if (s < 90) return `${s}s`;
  const m = Math.ceil(s / 60);
  return m < 90 ? `${m} min` : `${Math.round(m / 60)} h`;
};

/**
 * One row per key in the rotation: which is in use, which is cooling down, and
 * — after "Test connection" — which are wrong. Always visible, so you can see
 * at a glance that rotation is on and how many keys are really alive.
 */
export function KeyStatusList({
  keys,
  model,
  results,
  testing,
}: {
  keys: string[];
  model: string;
  results: KeyResult[] | null;
  testing: boolean;
}) {
  const { colors } = useTheme();
  const s = useMemo(() => createStyles(colors), [colors]);
  const [live, setLive] = useState<KeyLive[]>([]);
  const [tick, setTick] = useState(0);
  const sig = keys.join('|');

  useEffect(() => {
    let on = true;
    keyStates(keys, model).then(r => on && setLive(r));
    const off = onKeyHealthChange(() => setTick(t => t + 1));
    return () => {
      on = false;
      off();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig, model, results, tick]);

  // let "cooling 40s" count down
  useEffect(() => {
    if (!live.some(l => l.coolingMs > 0)) return;
    const t = setTimeout(() => setTick(x => x + 1), 5000);
    return () => clearTimeout(t);
  }, [live]);

  if (!keys.length) return null;

  const tested = (k: string) => results?.find(r => r.key === k);
  const okCount = results
    ? results.filter(r => r.state === 'ok').length
    : live.filter(l => l.coolingMs === 0).length;

  return (
    <View style={s.box}>
      <Text style={s.title}>
        {results
          ? `${okCount} of ${keys.length} keys working`
          : `Rotation ON · ${okCount} of ${keys.length} keys ready`}
        {testing ? ' · testing…' : ''}
      </Text>
      {keys.map((k, i) => {
        const r = tested(k);
        const l = live.find(x => x.key === k);
        let color = colors.textFaint;
        let text = 'not tested yet';
        if (testing) {
          text = 'testing…';
        } else if (r) {
          color = r.state === 'ok' ? '#3ddc84' : r.state === 'limited' ? '#f5a524' : colors.danger;
          text = r.detail;
        } else if (l) {
          if (l.coolingMs > 0) {
            color = '#f5a524';
            text = `paused ${human(l.coolingMs)}`;
          } else {
            color = '#3ddc84';
            text = 'ready';
          }
        }
        return (
          <View key={k} style={s.row}>
            <View style={[s.dot, { backgroundColor: color }]} />
            <View style={{ flex: 1 }}>
              <Text style={s.key}>
                Key {i + 1}
                {i === 0 ? ' (main)' : ''} · {maskKey(k)}
                {l?.active && !testing ? '  ▶ in use' : ''}
              </Text>
              <Text style={[s.detail, { color }]}>{text}</Text>
            </View>
          </View>
        );
      })}
    </View>
  );
}

const createStyles = (c: ThemeColors) =>
  StyleSheet.create({
    box: {
      backgroundColor: c.bgRaised,
      borderRadius: radius.md,
      padding: space(3),
      marginTop: space(2),
      gap: space(2),
    },
    title: { color: c.text, fontSize: 13, fontWeight: '600' },
    row: { flexDirection: 'row', alignItems: 'center', gap: space(2) },
    dot: { width: 10, height: 10, borderRadius: 5 },
    key: { color: c.text, fontSize: 12, fontFamily: mono },
    detail: { fontSize: 11, marginTop: 1 },
  });
