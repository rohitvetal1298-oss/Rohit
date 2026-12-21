import React, { useMemo, useState, useEffect } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  Share,
  ActivityIndicator,
  Linking,
  Image,
  TextInput,
} from 'react-native';
import { Message } from '../types';
import { useTheme, ThemeColors, font, radius, space } from '../theme';
import { Markdown } from './Markdown';
import { AgentSteps } from './AgentSteps';
import { splitAgentSteps } from '../lib/agentSteps';
import Ionicons from '@react-native-vector-icons/ionicons';
import { copyText } from '../lib/native';
import { openChatFile, shareChatFile, hasPdfMaker } from '../lib/pdfMake';
import type { ChatFile } from '../lib/pdfCore';
import { useSpeech } from '../lib/speech';
import { useToast } from './Toast';
import { approxTokens, formatDuration, formatStats, formatTps, tokensPerSecond } from '../lib/measure';

interface Props {
  message: Message;
  onRegenerate?: () => void;
  /** turn this answer into a PDF that is attached under it */
  onMakePdf?: (message: Message) => void;
  canRegenerate?: boolean;
  onFeedback?: (messageId: string, rating: 'up' | 'down') => void;
  onCorrection?: (messageId: string, correction: string) => void;
}

export function Bubble({ message, onRegenerate, canRegenerate, onFeedback, onCorrection, onMakePdf }: Props) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const isUser = message.role === 'user';
  const [copied, setCopied] = useState(false);
  const [showCorrection, setShowCorrection] = useState(false);
  const [correction, setCorrection] = useState('');
  const toast = useToast();
  // A silent speaker is impossible to debug, so surface the reason.
  const speech = useSpeech(message.id, message.content, msg => toast(msg));

  // One chip per host, newest first — four python.org links is noise.
  const chips = useMemo(() => {
    const seen = new Set<string>();
    const out: { host: string; url: string }[] = [];
    for (const src of message.sources ?? []) {
      let host = src.url;
      try {
        host = new URL(src.url).hostname.replace(/^www\./, '');
      } catch {}
      if (seen.has(host)) continue;
      seen.add(host);
      out.push({ host, url: src.url });
      if (out.length >= 3) break;
    }
    return out;
  }, [message.sources]);

  const doCopy = async () => {
    const ok = await copyText(message.content);
    if (ok) {
      setCopied(true);
      toast('Copied to clipboard');
      setTimeout(() => setCopied(false), 1500);
    } else {
      Share.share({ message: message.content }).catch(() => {});
    }
  };
  const empty = !message.content && message.streaming;

  // Multi-image support (3.7): new messages use imageUris[], old stored ones
  // still carry the single imageUri.
  const imageList = message.imageUris?.length
    ? message.imageUris
    : message.imageUri
      ? [message.imageUri]
      : [];

  // Some models (reasoning ones especially) take several seconds before the
  // first token. Keep the "thinking" state visible for a little while after
  // streaming started even if content is still empty, so the user does not see
  // a dead bubble.
  const [firstTokenPending, setFirstTokenPending] = useState(false);
  useEffect(() => {
    if (!message.streaming || message.content) {
      setFirstTokenPending(false);
      return;
    }
    const t = setTimeout(() => setFirstTokenPending(true), 600);
    return () => clearTimeout(t);
  }, [message.streaming, message.content]);

  const showThinking = empty || firstTokenPending;

  /**
   * Live clock. While an answer streams there is no way for the user to know
   * whether a 20 s silence means "still thinking" or "stuck", so the bubble
   * counts up from the moment the message was created (which is the moment the
   * request went out).
   */
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!message.streaming) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(id);
  }, [message.streaming]);

  const liveMs = message.streaming ? Math.max(0, now - message.createdAt) : 0;
  const liveTokens = message.streaming ? approxTokens(message.content) : 0;
  const liveTps = liveTokens ? tokensPerSecond(liveTokens, Math.max(1, liveMs)) : 0;

  // Final numbers, stored on the message when the run finished, so history keeps
  // the real measurement instead of losing it on the next render.
  const stats = !isUser
    ? formatStats({
        latencyMs: message.latencyMs,
        ttftMs: message.ttftMs,
        tps: message.tps,
        tokens: message.tokens,
        exact: message.exactTokens,
      })
    : '';

  return (
    <View style={[styles.row, isUser && styles.rowUser]}>
      <View style={[styles.bubble, isUser ? styles.user : styles.assistant]}>
        {!isUser && (
          <Text style={styles.author}>प्रथम</Text>
        )}

        {!!message.docs?.length && (
          <View style={styles.images}>
            {message.docs.map((d, i) => (
              <View key={`${d.name}-${i}`} style={styles.docTag}>
                <Ionicons name="document-text" size={15} color={colors.accent} />
                <Text style={styles.docTagText} numberOfLines={1}>
                  {d.name}
                </Text>
              </View>
            ))}
          </View>
        )}

        {imageList.length > 0 && (
          <View style={styles.images}>
            {imageList.map((uri, i) => (
              <Image key={`${uri}-${i}`} source={{ uri }} style={styles.attached} />
            ))}
          </View>
        )}

        {showThinking ? (
          <View style={styles.thinking}>
            <ActivityIndicator size="small" color={colors.accent} />
            <Text style={styles.thinkingText}>thinking…</Text>
            {!!liveMs && <Text style={styles.thinkingTime}>{formatDuration(liveMs)}</Text>}
          </View>
        ) : isUser ? (
          <Text style={styles.userText} selectable>
            {message.content}
          </Text>
        ) : (
          (() => {
            const segments = splitAgentSteps(message.content);
            return segments.map((seg, i) =>
              seg.kind === 'steps' ? (
                <AgentSteps key={`steps-${i}`} steps={seg.steps} />
              ) : segments[i + 1]?.kind === 'steps' ? (
                // Prose that precedes a tool run is the model thinking aloud;
                // it stays visible but quieter than the answer.
                <Text key={`text-${i}`} style={styles.narration}>
                  {seg.text}
                </Text>
              ) : (
                <Markdown
                  key={`text-${i}`}
                  source={seg.text}
                  caret={!!message.streaming && i === segments.length - 1}
                />
              ),
            );
          })()
        )}

        {/* The live meter under a half-written answer. */}
        {!isUser && !!message.streaming && !!message.content && (
          <View style={styles.live}>
            <Ionicons name="speedometer-outline" size={11} color={colors.textFaint} />
            <Text style={styles.liveText}>
              {formatDuration(liveMs)}
              {liveTps > 0 ? ` · ${formatTps(liveTps)}` : ''}
            </Text>
          </View>
        )}

        {chips.length > 0 && (
          <View style={styles.sources}>
            {chips.map(c => (
              <TouchableOpacity
                key={c.url}
                style={styles.sourceChip}
                onPress={() => Linking.openURL(c.url).catch(() => {})}
              >
                <Ionicons name="link" size={11} color={colors.accent} />
                <Text numberOfLines={1} style={styles.sourceText}>
                  {c.host}
                </Text>
              </TouchableOpacity>
            ))}
          </View>
        )}

        {!!message.files?.length && !message.streaming && (
          <View style={styles.files}>
            {message.files.map((f, i) => (
              <FileCard key={`${f.uri}-${i}`} file={f} />
            ))}
          </View>
        )}

        {!!message.error && <Text style={styles.error}>{message.error}</Text>}

        {!isUser && !message.streaming && !!message.content && (
          <View style={styles.actions}>
            <TouchableOpacity hitSlop={8} onPress={doCopy} style={styles.actionBtn}>
              <Ionicons
                name={copied ? 'checkmark' : 'copy-outline'}
                size={14}
                color={copied ? colors.ok : colors.textFaint}
              />
              <Text style={[styles.action, copied && styles.actionDone]}>
                {copied ? 'copied' : 'copy'}
              </Text>
            </TouchableOpacity>

            {hasPdfMaker && !!onMakePdf && (
              <TouchableOpacity hitSlop={8} onPress={() => onMakePdf(message)} style={styles.actionBtn}>
                <Ionicons name="document-text-outline" size={14} color={colors.textFaint} />
                <Text style={styles.action}>PDF</Text>
              </TouchableOpacity>
            )}

            {speech.enabled && (
              <TouchableOpacity hitSlop={8} onPress={speech.toggle} style={styles.actionBtn}>
                <Ionicons
                  name={speech.speaking ? 'stop-circle' : 'volume-high-outline'}
                  size={14}
                  color={speech.speaking ? colors.accent : colors.textFaint}
                />
                <Text style={[styles.action, speech.speaking && styles.actionActive]}>
                  {speech.speaking ? 'stop' : 'speak'}
                </Text>
              </TouchableOpacity>
            )}

            {!!onFeedback && (
              <>
                <TouchableOpacity hitSlop={8} onPress={() => { onFeedback(message.id, 'up'); setShowCorrection(false); }} style={styles.actionBtn}>
                  <Ionicons name="thumbs-up-outline" size={14} color={message.feedback === 'up' ? colors.ok : colors.textFaint} />
                </TouchableOpacity>
                <TouchableOpacity hitSlop={8} onPress={() => { onFeedback(message.id, 'down'); setShowCorrection(true); }} style={styles.actionBtn}>
                  <Ionicons name="thumbs-down-outline" size={14} color={message.feedback === 'down' ? colors.danger : colors.textFaint} />
                </TouchableOpacity>
              </>
            )}
            {canRegenerate && !!onRegenerate && (
              <TouchableOpacity hitSlop={8} onPress={onRegenerate} style={styles.actionBtn}>
                <Ionicons name="refresh" size={14} color={colors.textFaint} />
                <Text style={styles.action}>regenerate</Text>
              </TouchableOpacity>
            )}

            {!!message.tokens && <Text style={styles.meta}>{stats}</Text>}
          </View>
        )}
        {!isUser && !message.streaming && showCorrection && !!onCorrection && (
          <View style={styles.correctionBox}>
            <TextInput
              value={correction}
              onChangeText={setCorrection}
              placeholder="What should Jarvis learn from this?"
              placeholderTextColor={colors.textFaint}
              style={styles.correctionInput}
              multiline
            />
            <TouchableOpacity
              onPress={() => {
                const value = correction.trim();
                if (!value) return;
                onCorrection(message.id, value);
                setCorrection('');
                setShowCorrection(false);
              }}
              style={styles.correctionSave}
            >
              <Text style={styles.correctionSaveText}>Save correction</Text>
            </TouchableOpacity>
          </View>
        )}
      </View>
    </View>
  );
}

function FileCard({ file }: { file: ChatFile }) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const toast = useToast();
  const run = (fn: (f: ChatFile) => Promise<void>) => () =>
    fn(file).catch((e: any) => toast(e?.message ?? 'फाइल नहीं खुली', 'error'));
  const mb = file.size ? (file.size >= 1048576 ? `${(file.size / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(file.size / 1024))} KB`) : '';
  const meta = [file.pages ? `${file.pages} page${file.pages > 1 ? 's' : ''}` : '', mb].filter(Boolean).join(' · ');
  return (
    <View style={styles.fileCard}>
      <Ionicons name="document-text" size={26} color={colors.accent} />
      <View style={styles.fileInfo}>
        <Text style={styles.fileName} numberOfLines={2}>
          {file.name}
        </Text>
        {!!meta && <Text style={styles.fileMeta}>{meta}</Text>}
      </View>
      <TouchableOpacity onPress={run(openChatFile)} style={styles.fileBtn} hitSlop={6}>
        <Ionicons name="open-outline" size={18} color={colors.accent} />
      </TouchableOpacity>
      <TouchableOpacity onPress={run(shareChatFile)} style={styles.fileBtn} hitSlop={6}>
        <Ionicons name="share-social-outline" size={18} color={colors.accent} />
      </TouchableOpacity>
    </View>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
  row: { marginBottom: space(4) },
  rowUser: { alignItems: 'flex-end' },
  bubble: { maxWidth: '100%' },
  user: {
    backgroundColor: colors.user,
    borderRadius: radius.lg,
    borderBottomRightRadius: radius.sm,
    paddingHorizontal: space(4),
    paddingVertical: space(3),
    maxWidth: '88%',
  },
  assistant: { paddingTop: space(1) },
  author: {
    fontSize: 11,
    fontWeight: '700',
    color: colors.accent,
    letterSpacing: 0.8,
    marginBottom: space(1.5),
    textTransform: 'uppercase',
  },
  userText: { ...font.body },
  narration: {
    color: colors.textDim,
    fontSize: 13,
    lineHeight: 19,
    marginBottom: space(1.5),
  },
  images: { flexDirection: 'row', flexWrap: 'wrap', gap: space(1.5), marginBottom: space(2) },
  attached: {
    width: 116,
    height: 116,
    borderRadius: radius.sm,
    backgroundColor: colors.bgInput,
  },
  docTag: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space(1.5),
    maxWidth: 240,
    paddingHorizontal: space(2.5),
    paddingVertical: space(1.5),
    borderRadius: radius.pill,
    backgroundColor: colors.bgInput,
  },
  docTagText: { color: colors.text, fontSize: 13, flexShrink: 1 },
  files: { gap: space(2), marginTop: space(2) },
  fileCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space(2.5),
    padding: space(2.5),
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.bgInput,
  },
  fileInfo: { flex: 1 },
  fileName: { color: colors.text, fontSize: 14, fontWeight: '600' },
  fileMeta: { color: colors.textFaint, fontSize: 12, marginTop: 2 },
  fileBtn: { width: 34, height: 34, alignItems: 'center', justifyContent: 'center' },
  thinking: { flexDirection: 'row', alignItems: 'center', gap: space(2) },
  thinkingText: { color: colors.textFaint, fontSize: 14 },
  thinkingTime: { color: colors.textFaint, fontSize: 12, opacity: 0.8 },
  live: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space(1.5),
    marginTop: space(2),
  },
  liveText: { color: colors.textFaint, fontSize: 11, fontVariant: ['tabular-nums'] },
  error: { color: colors.danger, fontSize: 13, marginTop: space(2) },
  sources: { flexDirection: 'row', flexWrap: 'wrap', gap: space(2), marginTop: space(3) },
  sourceChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space(1.5),
    backgroundColor: colors.bgRaised,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.pill,
    paddingHorizontal: space(2.5),
    paddingVertical: space(1.5),
    maxWidth: '100%',
  },
  sourceText: { color: colors.textDim, fontSize: 11 },
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    columnGap: space(4),
    rowGap: space(1),
    marginTop: space(3),
  },
  actionBtn: { flexDirection: 'row', alignItems: 'center', gap: space(1.5) },
  action: { color: colors.textFaint, fontSize: 12 },
  actionDone: { color: colors.ok },
  actionActive: { color: colors.accent },
  meta: { ...font.tiny, marginLeft: 'auto', fontVariant: ['tabular-nums'] },
  correctionBox: { marginTop: space(2), padding: space(2), borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.bgRaised },
  correctionInput: { minHeight: 42, color: colors.text, fontSize: 13, padding: space(2) },
  correctionSave: { alignSelf: 'flex-end', paddingHorizontal: space(3), paddingVertical: space(2), borderRadius: radius.sm, backgroundColor: colors.accent },
  correctionSaveText: { color: '#fff', fontSize: 12, fontWeight: '700' },
});
