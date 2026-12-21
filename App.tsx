import { studyRules, studyModeOn } from './src/lib/studyMode';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import SplashScreen from './src/components/SplashScreen';
import {
  View,
  Text,
  FlatList,
  StyleSheet,
  TouchableOpacity,
  Modal,
  StatusBar,
  Alert,
  BackHandler,
  ActivityIndicator,
  AppState,
  Linking,
} from 'react-native';
import type { NativeScrollEvent, NativeSyntheticEvent } from 'react-native';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import Ionicons from '@react-native-vector-icons/ionicons';

import { Conversation, Message, Settings, Source, DEFAULT_SETTINGS, PRICES, OPENROUTER_FREE, FREEBUFF_MODELS, modelLabel } from './src/types';
import { ToastProvider, useToast } from './src/components/Toast';
import { ActionSheet } from './src/components/Sheet';
import { consumeLaunchVoice, onWake } from './src/lib/assistant';
import { WebReader } from './src/components/WebReader';
import { VoiceMode } from './src/screens/VoiceMode';
import { TalkAiDashboard } from './src/screens/TalkAiDashboard';
import {
  loadTalkAiState,
  parseTalkAiCommand,
  setTalkAiEnabled,
  setTalkAiPaused,
  subscribeTalkAi,
} from './src/lib/talkAi';
import type { TalkAiCommand, TalkAiState } from './src/lib/talkAi';
import { configureVoice, warmLocalVoices } from './src/lib/speech';
import { VOICE_ACTION_PROMPT, createNarrationGate, looksLikeActionRequest } from './src/lib/voiceAction';
import { parseQuickOpen, toolEnvelopeOk } from './src/lib/quickAction';
import { configureApprovals } from './src/lib/approvals';
import { quotaHint } from './src/lib/quota';
import { useTheme, ThemeProvider, ThemeColors, font, radius, space } from './src/theme';
import {
  loadSettings,
  saveSettings,
  loadConversations,
  saveConversations,
  migrateConversationsToSd,
  newConversation,
  newMessage,
  titleFrom,
  trimForStorage,
} from './src/storage/store';
import { pickChatPdfs, extractPdfText, MAX_CHAT_PDFS, type PickedPdf } from './src/lib/chatDocs';
import type { ChatDoc, ChatFile } from './src/types';
import { createPdfFromText } from './src/lib/pdfMake';
import { pdfToolsEnabled } from './src/lib/pdfTools';
import { splitAgentSteps } from './src/lib/agentSteps';
import { runAgent, fileToDataUrl, RunHandle, ping, isLocalEndpoint, RunStats } from './src/api/openai';
import { makeExecutor } from './src/lib/agentTools';
import { TELEGRAM_FILES_PROMPT, telegramToolsEnabled } from './src/lib/telegramTools';
import { beginResearch, endResearch } from './src/lib/researchKeepAlive';
import { applySchedules, loadSchedules } from './src/lib/schedules';
import { addNote, formatNotes, loadNotes } from './src/lib/memory';
import { ensureWeeklyLearningSchedule, runWeeklyReflection, saveMessageFeedback } from './src/lib/learning';
import { parseMemoryCommand } from './src/lib/memoryCommands';
import { executeWebAgentTool, parseWebAgentDebugCommand, webAgentToolsEnabled } from './src/lib/webAgentTools';
import { buildRecallPreamble } from './src/lib/history';
import { isNearBottom } from './src/lib/chatScroll';
import { shouldLock } from './src/lib/lock';
import { autoBackupIfDue } from './src/lib/backup';
import { setSecureScreen } from './src/lib/native';
import { LockScreen } from './src/components/LockScreen';
import { Bubble } from './src/components/Bubble';
import { Composer } from './src/components/Composer';
import { ConversationList } from './src/components/ConversationList';
import { SettingsScreen } from './src/screens/SettingsScreen';
import { SchedulesScreen } from './src/screens/SchedulesScreen';
import { MemoryScreen } from './src/screens/MemoryScreen';
import { MissionLogScreen } from './src/screens/MissionLogScreen';
import { ActionModeScreen } from './src/screens/ActionModeScreen';
import { AutomationBar } from './src/components/AutomationBar';
import { ConfirmActionDialog } from './src/components/ConfirmActionDialog';
import { SystemPinDialog } from './src/components/SystemPinDialog';
import {
  AutomationConfirmRequest,
  beginSession,
  confirmAction,
  endSession,
  hasAutomation,
  onAutomationConfirm,
  stopAutomation,
} from './src/lib/automation';
import { AUTOMATION_SYSTEM_PROMPT } from './src/lib/automationTools';
import { useAutomationStatus } from './src/lib/useAutomation';
import { useKeyboardHeight } from './src/lib/useKeyboard';
import { stopAllSpeech } from './src/lib/speech';
import {
  startListening,
  configureServerStt,
  configureSherpaStt,
  stopListening,
  cancelListening,
  pickImages,
  stopSpeaking,
  consumeShare,
  onShare,
  MAX_IMAGES,
  SharedPayload,
} from './src/lib/native';
import { keysFor } from './src/lib/keyPool';
import { JARVIS_ROUTE, JARVIS_SERVER_DOWN } from './src/lib/chatMockVoice';
import { handleGmailRedirect, warmGmail } from './src/lib/gmail';
import { handleCalendarRedirect, warmCalendar } from './src/lib/calendar';
import { handleDriveRedirect, warmDrive } from './src/lib/drive';
import { handleTasksRedirect, warmTasks } from './src/lib/tasks';
import { handleKeepRedirect, warmKeep } from './src/lib/keep';
import { handleYouTubeRedirect, warmYouTube } from './src/lib/youtube';
import { refreshNotificationAccess, setNotificationCapture } from './src/lib/notifications';
import { warmMaps } from './src/lib/maps';
import { warmLocation } from './src/lib/location';
import { warmTelegram } from './src/lib/telegram';

type Screen = 'chat' | 'settings' | 'drawer' | 'schedules' | 'memory' | 'action' | 'talkai' | 'missions';

const emptyConversation = () => newConversation();

const MODEL_FALLBACK = ['gpt-5.1', 'gpt-5.1-mini', 'gemini-2.5-flash', 'gemini-2.5-flash-lite'];

/** Models that cannot answer a chat message, so we never offer them. */
const NOT_CHAT = /embedding|image|imagen|veo|tts|live|aqa|learnlm|guard|batch/i;

const baseHint = (m: string): string => {
  const p = PRICES[m];
  if (m.startsWith('gemini')) return 'Google · separate free-tier quota';
  if (m.startsWith('gpt')) return p ? `$${p.in}/M in · $${p.out}/M out` : 'OpenAI';
  return 'custom price';
};

function AppInner({ initialWake = false }: { initialWake?: boolean }) {
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboardHeight();
  const { colors, setTheme } = useTheme();
  // Edge-to-edge Android does not resize for the keyboard, so lift the composer
  // by the IME height ourselves (see src/lib/useKeyboard.ts).
  const bottomPad = keyboard > 0 ? keyboard + space(2) : insets.bottom + space(2);

  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [screen, setScreen] = useState<Screen>('chat');
  const [talkAiState, setTalkAiState] = useState<TalkAiState>({ version: 1, enabled: false, paused: false, tasks: [], events: [], updatedAt: Date.now() });
  const [talkAiDashboardOpen, setTalkAiDashboardOpen] = useState(false);

  const [draft, setDraft] = useState('');
  const [imageUris, setImageUris] = useState<string[]>([]);
  const [pdfs, setPdfs] = useState<PickedPdf[]>([]);
  const readingPdf = useRef(false);
  /**
   * Runs are per chat. A reply that is still arriving in one tab must not lock
   * the composer of another, so we track the ids of the chats that are busy
   * rather than one global boolean.
   */
  const [streamingIds, setStreamingIds] = useState<string[]>([]);
  const [listening, setListening] = useState(false);
  const [modelSheet, setModelSheet] = useState(false);
  const [modelOptions, setModelOptions] = useState<string[]>(MODEL_FALLBACK);
  const [modelHints, setModelHints] = useState<Record<string, string>>({});
  /** Friendly names published next to the ids (bridges do this; most vendors don't). */
  const [modelNames, setModelNames] = useState<Record<string, string>>({});
  const [modelLoading, setModelLoading] = useState(false);
  /** Which tool each running chat is calling right now, keyed by chat id. */
  const [toolStages, setToolStages] = useState<Record<string, string>>({});
  const [voiceMode, setVoiceMode] = useState(false);
  /** Wake word / bubble opens Gemini Live; the call icon in the header opens Standard Voice. */
  const [voiceEngine, setVoiceEngine] = useState<'standard' | 'gemini' | 'jarvis'>('standard');
  /** locked at cold start (a PIN exists) and after a minute in the background */
  const [locked, setLocked] = useState(false);
  const awayAt = useRef<number | null>(null);

  // Action Mode: live state for the strip/header, and the one confirmation
  // dialog the agent can be blocked on. The listener is removed on unmount so a
  // late event can never set state on a screen that no longer exists.
  const automation = useAutomationStatus();
  const refreshAutomation = automation.refresh;
  const [confirmReq, setConfirmReq] = useState<AutomationConfirmRequest | null>(null);
  useEffect(() => {
    const off = onAutomationConfirm(req => setConfirmReq(req));
    return () => off();
  }, []);

  /** Escape hatch used by the strip, the header and the notification path. */
  const stopActionMode = useCallback(async () => {
    await stopAutomation().catch(() => {});
    refreshAutomation();
  }, [refreshAutomation]);

  /** The user's answer to a confirmation. Stable identity: the dialog's
   *  countdown effect must not restart on every streaming re-render. */
  const answerConfirm = useCallback(
    async (id: string, approved: boolean) => {
      setConfirmReq(null);
      await confirmAction(id, approved);
      refreshAutomation();
    },
    [refreshAutomation],
  );

  // Opened by "Ok Amit" or the floating bubble → jump straight into voice mode.
  useEffect(() => {
    const summon = () => {
      // Wake-word activation goes straight to the listening UI; no spoken greeting.
      // It opens Gemini Live (not Standard Voice).
      setVoiceEngine('gemini');
      setVoiceMode(true);
    };
    // The event can be lost (React not mounted yet, activity still starting, JS
    // paused behind the lock screen). Native keeps a "wake pending" flag, so the
    // event only nudges us to ask for it, and we also ask whenever the app comes
    // to the foreground. Consuming it makes Voice mode open exactly once.
    const pull = () => {
      consumeLaunchVoice().then(w => w && summon()).catch(() => {});
    };
    const off = onWake(pull);
    if (initialWake) summon();
    pull();
    const appSub = AppState.addEventListener('change', st => {
      if (st === 'active') pull();
    });
    return () => {
      off();
      appSub.remove();
    };
  }, [initialWake]);
  const toast = useToast();

  useEffect(() => {
    ensureWeeklyLearningSchedule().then(() => runWeeklyReflection()).catch(() => {});
    const sub = AppState.addEventListener('change', state => {
      if (state === 'active') ensureWeeklyLearningSchedule().then(() => runWeeklyReflection()).catch(() => {});
    });
    return () => sub.remove();
  }, []);

  useEffect(() => {
    let mounted = true;
    loadTalkAiState(true).then(state => { if (mounted) setTalkAiState(state); }).catch(() => {});
    const off = subscribeTalkAi(state => { if (mounted) setTalkAiState(state); });
    return () => { mounted = false; off(); };
  }, []);

  const openTalkAiDashboard = useCallback(() => {
    if (voiceMode) setTalkAiDashboardOpen(true);
    else setScreen('talkai');
  }, [voiceMode]);

  const runTalkAiCommand = useCallback(async (command: TalkAiCommand): Promise<string> => {
    if (command === 'enable') {
      const state = await setTalkAiEnabled(true);
      setTalkAiState(state);
      openTalkAiDashboard();
      return 'Talk AI Mode चालू झाला. Dashboard उघडला आहे. Phase 1 मध्ये task tracking तयार आहे; GPT App automation पुढील टप्प्यात जोडले जाईल.';
    }
    if (command === 'disable') {
      const state = await setTalkAiEnabled(false);
      setTalkAiState(state);
      setTalkAiDashboardOpen(false);
      if (screen === 'talkai') setScreen('chat');
      return 'Talk AI Mode बंद केला आहे. जतन केलेले Tasks सुरक्षित आहेत.';
    }
    if (command === 'pause' || command === 'resume') {
      const state = await setTalkAiPaused(command === 'pause');
      setTalkAiState(state);
      openTalkAiDashboard();
      return command === 'pause' ? 'Talk AI Mode pause केला आहे.' : 'Talk AI Mode resume केला आहे.';
    }
    openTalkAiDashboard();
    return 'Talk AI Dashboard उघडला आहे.';
  }, [openTalkAiDashboard, screen]);

  // Gmail: Google sends the browser back to com.amit.ai:/oauth2redirect. Cold
  // start (app was killed while the browser was open) arrives via getInitialURL,
  // a live app via the 'url' event. Any other deep link is ignored here.
  useEffect(() => {
    let live = true;
    const onUrl = (url: string | null) => {
      if (!url) return;
      handleGmailRedirect(url)
        .then(r => r && live && toast(r.message, r.ok ? 'ok' : 'error'))
        .catch(() => {});
      handleCalendarRedirect(url)
        .then(r => r && live && toast(r.message, r.ok ? 'ok' : 'error'))
        .catch(() => {});
      handleDriveRedirect(url)
        .then(r => r && live && toast(r.message, r.ok ? 'ok' : 'error'))
        .catch(() => {});
      handleTasksRedirect(url)
        .then(r => r && live && toast(r.message, r.ok ? 'ok' : 'error'))
        .catch(() => {});
      handleKeepRedirect(url)
        .then(r => r && live && toast(r.message, r.ok ? 'ok' : 'error'))
        .catch(() => {});
      handleYouTubeRedirect(url)
        .then(r => r && live && toast(r.message, r.ok ? 'ok' : 'error'))
        .catch(() => {});
    };
    warmGmail().catch(() => {});
    warmCalendar().catch(() => {});
    warmDrive().catch(() => {});
    warmTasks().catch(() => {});
    warmKeep().catch(() => {});
    warmYouTube().catch(() => {});
    warmMaps().catch(() => {});
    warmLocation();
    warmTelegram().catch(() => {});
    Linking.getInitialURL().then(onUrl).catch(() => {});
    const sub = Linking.addEventListener('url', e => onUrl(e.url));
    return () => {
      live = false;
      sub.remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // "Share to AmitAI": the payload is pulled from native (not carried in the
  // event) so a share that arrived before React mounted still lands here.
  useEffect(() => {
    let live = true;
    const take = (p: SharedPayload) => {
      if (!live) return;
      if (p.text) setDraft(p.text);
      if (p.images.length) {
        setImageUris(prev => [...prev, ...p.images].slice(0, MAX_IMAGES));
      }
      toast(
        p.images.length
          ? `Shared ${p.images.length} image${p.images.length === 1 ? '' : 's'} into प्रथम`
          : 'Shared text into प्रथम',
        'info',
      );
    };
    consumeShare()
      .then(p => p && take(p))
      .catch(() => {});
    const off = onShare(() => {
      consumeShare()
        .then(p => p && take(p))
        .catch(() => {});
    });
    return () => {
      live = false;
      off();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * One live run per chat. A map (not a single ref) so a second tab can start
   * its own reply, and so stopping a chat never stops somebody else's.
   */
  const streamsRef = useRef(new Map<string, RunHandle>());
  const voiceRunRef = useRef<RunHandle | null>(null);
  const listRef = useRef<FlatList<Message>>(null);

  /**
   * Follow the newest message — but only while the user is already at the
   * bottom.
   *
   * The old code scrolled to the end inside `onContentSizeChange` unconditionally.
   * A long chat re-measures cells while you scroll (virtualisation) and every
   * re-measure changes the content size, so reading an old message meant one
   * flick up and then a yank back down — over and over. Short chats never
   * re-measure after the first layout, which is why they were fine.
   */
  const atBottom = useRef(true);
  const didInitialScroll = useRef(false);
  /** Same facts as `atBottom`, but as state so the jump buttons can react. */
  const [scrollPos, setScrollPos] = useState({ atTop: true, atBottom: true });

  const onListScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const m = e.nativeEvent;
    atBottom.current = isNearBottom(m);
    const atTop = m.contentOffset.y <= 40;
    setScrollPos(prev =>
      prev.atTop === atTop && prev.atBottom === atBottom.current
        ? prev
        : { atTop, atBottom: atBottom.current },
    );
  }, []);

  const jumpTop = useCallback(() => {
    atBottom.current = false;
    listRef.current?.scrollToOffset({ offset: 0, animated: true });
  }, []);

  const jumpBottom = useCallback(() => {
    atBottom.current = true;
    listRef.current?.scrollToEnd({ animated: true });
  }, []);

  const followToEnd = useCallback((animated = false) => {
    if (!atBottom.current) return;
    listRef.current?.scrollToEnd({ animated });
  }, []);

  // Opening a chat starts at the newest message, like every other messenger.
  useEffect(() => {
    atBottom.current = true;
    didInitialScroll.current = false;
  }, [activeId]);
  const ready = useRef(false);

  const styles = useMemo(() => createStyles(colors), [colors]);

  /* ------------------------------- boot -------------------------------- */

  useEffect(() => {
    (async () => {
      const [s, list] = await Promise.all([loadSettings(), loadConversations()]);
      setSettings(s);
      if (s.theme) setTheme(s.theme);
      // A PIN means the chats do not open by themselves.
      if (s.appLock && s.pinHash) setLocked(true);
      if (list.length) {
        setConversations(list);
        setActiveId(list[0].id);
      } else {
        const c = emptyConversation();
        setConversations([c]);
        setActiveId(c.id);
      }
      ready.current = true;

      // Self-heal the alarm set on every launch: recompute each job's next run
      // from the stored list, so a timezone change, a skipped boot restore or a
      // stale native copy cannot leave a schedule pointing at the wrong hour.
      loadSchedules()
        .then(list => applySchedules(list))
        .catch(() => {});
    })();
  }, [setTheme]);

  // Android hardware back: return to chat from Settings/drawer instead of exiting.
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (screen !== 'chat') {
        setScreen('chat');
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [screen]);

  /* ------------------------- notification access ------------------------ */

  // The Settings switch decides whether Kotlin stores new notifications; the
  // system grant is re-checked whenever the app comes back to the screen (the
  // user has just been in Android's Notification access settings).
  useEffect(() => {
    setNotificationCapture(settings.toolsNotifications).catch(() => {});
  }, [settings.toolsNotifications]);
  useEffect(() => {
    refreshNotificationAccess().catch(() => {});
    const sub = AppState.addEventListener('change', st => {
      if (st === 'active') refreshNotificationAccess().catch(() => {});
    });
    return () => sub.remove();
  }, []);

  /* ----------------------- lock, backup, screen ------------------------ */

  /**
   * Going to the background is the moment worth capturing: it is when the app
   * usually gets killed, and when a reinstall becomes likely. The throttle
   * lives in backup.ts, so a chatty session cannot litter the folder.
   */
  useEffect(() => {
    const sub = AppState.addEventListener('change', st => {
      if (st === 'active') {
        // awayAt is only set on the way out; a first 'active' at cold start
        // must not relock a session the user just unlocked.
        if (
          awayAt.current !== null &&
          shouldLock({
            appLock: settings.appLock,
            hasPin: !!settings.pinHash,
            backgroundedAt: awayAt.current,
            now: Date.now(),
          })
        ) {
          setLocked(true);
        }
        return;
      }
      awayAt.current = Date.now();
      autoBackupIfDue({ settings }).catch(() => {});
    });
    return () => sub.remove();
  }, [settings]);

  // FLAG_SECURE follows the toggle: no screenshots, blank recents thumbnail.
  useEffect(() => {
    setSecureScreen(settings.blockScreenshots).catch(() => {});
  }, [settings.blockScreenshots]);

  useEffect(() => {
    configureApprovals({ autoApprove: settings.autoApprove });
  }, [settings.autoApprove]);

  useEffect(() => {
    configureVoice({
      ttsProvider: settings.ttsProvider,
      ttsVoice: settings.ttsVoice,
      ttsSpeed: settings.ttsSpeed,
      voiceServerUrl: settings.voiceServerUrl,
    });
    configureServerStt(settings.serverStt ? settings.voiceServerUrl : '');
    configureSherpaStt(!!settings.sherpaStt);
    // Load the offline voice a few seconds after launch (not during startup), so the
    // first spoken answer does not wait for the model to load.
    const t = setTimeout(warmLocalVoices, 3000);
    return () => clearTimeout(t);
  }, [
    settings.ttsProvider,
    settings.ttsVoice,
    settings.ttsSpeed,
    settings.voiceServerUrl,
    settings.serverStt,
    settings.sherpaStt,
  ]);

  // persist settings
  useEffect(() => {
    if (ready.current) saveSettings(settings).catch(() => {});
  }, [settings]);

  // persist conversations (trimmed so AsyncStorage can't overflow; SD-card
  // storage has its own much larger ceiling and skips the trim)
  useEffect(() => {
    if (!ready.current) return;
    const t = setTimeout(() => {
      const { list } = trimForStorage(conversations, settings.storageMode);
      saveConversations(list).catch(() => {});
    }, 400);
    return () => clearTimeout(t);
  }, [conversations, settings.storageMode]);

  // When the user switches to SD-card storage, copy existing conversations over
  // so nothing walks away in the old backend.
  useEffect(() => {
    if (ready.current && settings.storageMode === 'sdcard') {
      migrateConversationsToSd().catch(() => {});
    }
  }, [settings.storageMode]);

  const active = useMemo(
    () => conversations.find(c => c.id === activeId) ?? conversations[0],
    [conversations, activeId],
  );

  /**
   * Busy-ness belongs to the chat on screen, not to the app: another tab keeps
   * answering in the background while this one stays writable.
   */
  const streaming = !!active && streamingIds.includes(active.id);
  const toolStage = active ? toolStages[active.id] ?? null : null;

  /**
   * Follow a reply while it is being written.
   *
   * `onContentSizeChange` only fires when the list re-measures, which lags
   * behind a fast token stream - so the newest line sat below the fold. This
   * nudges the list on every content change, but only while the reader is
   * still parked at the bottom.
   */
  const streamLen = active?.messages[active.messages.length - 1]?.content.length ?? 0;
  useEffect(() => {
    if (!streaming || !atBottom.current) return;
    const id = setTimeout(() => listRef.current?.scrollToEnd({ animated: false }), 40);
    return () => clearTimeout(id);
  }, [streaming, streamLen]);

  const patchSettings = useCallback(
    (patch: Partial<Settings>) => {
      setSettings(prev => {
        const next = { ...prev, ...patch };
        if (patch.theme) setTheme(patch.theme);
        return next;
      });
    },
    [setTheme],
  );

  /** Live list from the endpoint — every chat-capable model the key can use. */
  const openModelSheet = useCallback(async () => {
    setModelSheet(true);
    setModelLoading(true);

    // OpenRouter: only the hand-tested free coding/reasoning models are ever
    // offered — the endpoint itself lists 468 models, most of them paid.
    if (settings.baseUrl.includes('openrouter')) {
      setModelOptions(OPENROUTER_FREE.map(m => m.model));
      setModelHints(Object.fromEntries(OPENROUTER_FREE.map(m => [m.model, m.keyHint])));
      setModelLoading(false);
      return;
    }

    // freebuff's catalogue is known: real names, and the price in freebucks.
    if (settings.baseUrl.includes(':8131')) {
      setModelOptions(FREEBUFF_MODELS.map(m => m.model));
      setModelNames(Object.fromEntries(FREEBUFF_MODELS.map(m => [m.model, m.name])));
      setModelHints(Object.fromEntries(FREEBUFF_MODELS.map(m => [m.model, m.hint])));
      setModelLoading(false);
      return;
    }

    try {
      const remote = await ping(settings.baseUrl, settings.apiKey);
      const names: Record<string, string> = {};
      const usable = remote
        .filter(m => !NOT_CHAT.test(m.id))
        .map(m => {
          if (m.name) names[m.id] = m.name;
          return m.id;
        });
      setModelNames(names);
      if (usable.length) setModelOptions(usable.slice(0, 80));

      const hints: Record<string, string> = {};
      await Promise.all(
        usable.slice(0, 80).map(async m => {
          hints[m] = await quotaHint(m, baseHint(m));
        }),
      );
      setModelHints(hints);
    } catch {
      // offline / bad key: keep whatever we last showed
    } finally {
      setModelLoading(false);
    }
  }, [settings.baseUrl, settings.apiKey]);

  /* ---------------------------- conversation ---------------------------- */

  const updateActive = useCallback(
    (fn: (c: Conversation) => Conversation) => {
      setConversations(prev => {
        if (!prev.length) return prev;
        const id = activeId ?? prev[0].id;
        return prev.map(c => (c.id === id ? { ...fn(c), updatedAt: Date.now() } : c));
      });
    },
    [activeId],
  );

  /**
   * Update one named chat. A run keeps writing to the tab it started in even
   * after the user swipes to another one, so every streaming callback goes
   * through here instead of `updateActive`.
   */
  const updateChat = useCallback((id: string, fn: (c: Conversation) => Conversation) => {
    setConversations(prev => prev.map(c => (c.id === id ? { ...fn(c), updatedAt: Date.now() } : c)));
  }, []);

  const handleFeedback = useCallback((messageId: string, rating: 'up' | 'down') => {
    if (!active) return;
    updateChat(active.id, c => ({
      ...c,
      messages: c.messages.map(m => m.id === messageId ? { ...m, feedback: rating } : m),
    }));
    saveMessageFeedback(messageId, rating).catch(() => {});
  }, [active, updateChat]);

  const handleCorrection = useCallback((messageId: string, correction: string) => {
    if (!active) return;
    updateChat(active.id, c => ({
      ...c,
      messages: c.messages.map(m => m.id === messageId ? { ...m, feedback: 'down' } : m),
    }));
    saveMessageFeedback(messageId, 'down', correction).catch(() => {});
  }, [active, updateChat]);

  const newChat = useCallback(() => {
    const c = emptyConversation();
    setConversations(prev => [c, ...prev]);
    setActiveId(c.id);
    setDraft('');
    setImageUris([]);
  }, []);

  const removeChat = useCallback(
    (id: string) => {
      setConversations(prev => {
        const next = prev.filter(c => c.id !== id);
        if (!next.length) {
          const c = emptyConversation();
          setActiveId(c.id);
          return [c];
        }
        if (id === activeId) setActiveId(next[0].id);
        return next;
      });
    },
    [activeId],
  );

  const renameChat = useCallback((id: string, title: string) => {
    setConversations(prev =>
      prev.map(c => (c.id === id ? { ...c, title, updatedAt: Date.now() } : c)),
    );
  }, []);

  const pinChat = useCallback((id: string) => {
    setConversations(prev => prev.map(c => (c.id === id ? { ...c, pinned: !c.pinned } : c)));
  }, []);

  /* -------------------------------- send -------------------------------- */

  const runCompletion = useCallback(
    (chatId: string, history: Message[], recall = '') => {
      const asst = { ...newMessage('assistant', ''), streaming: true, model: settings.model };
      // Name the chat after the first thing the user asked. `history` already
      // contains that message; `c.messages` is still the empty list for a new
      // chat, which is exactly the case we rename.
      const firstAsk = [...history].reverse().find(m => m.role === 'user')?.content ?? '';
      updateChat(chatId, c => ({
        ...c,
        title: c.messages.length === 0 ? titleFrom(firstAsk) : c.title,
        messages: [...history, asst],
      }));

      setStreamingIds(prev => (prev.includes(chatId) ? prev : [...prev, chatId]));
      const setStage = (text: string | null) =>
        setToolStages(prev => {
          const next = { ...prev };
          if (text) next[chatId] = text;
          else delete next[chatId];
          return next;
        });
      setStage(null);
      let srcs: Source[] = [];
      let madeFiles: ChatFile[] = [];

      let pending = '';
      // Timings for this reply, filled by onStats just before onDone.
      let stats: RunStats | null = null;

      const flush = () => {
        if (!pending) return;
        const chunk = pending;
        pending = '';
        updateChat(chatId, c => ({
          ...c,
          messages: c.messages.map(m =>
            m.id === asst.id ? { ...m, content: m.content + chunk } : m,
          ),
        }));
      };

      const timer = setInterval(flush, 60);

      const finalize = (opts: { text?: string; error?: string; sources?: Source[]; files?: ChatFile[] }) => {
        clearInterval(timer);
        flush();
        const text = opts.text;
        const st = stats as RunStats | null;
        updateChat(chatId, c => ({
          ...c,
          messages: c.messages.map(m =>
            m.id === asst.id
              ? {
                  ...m,
                  content: text || m.content || (opts.files?.length ? 'PDF तैयार है 👇' : ''),
                  streaming: false,
                  error: opts.error,
                  sources: opts.sources?.length ? opts.sources : undefined,
                  files: opts.files?.length ? [...(m.files ?? []), ...opts.files] : m.files,
                  tokens: st?.tokensOut ?? Math.ceil((text ?? m.content).length / 4),
                  exactTokens: st?.exact,
                  latencyMs: st?.totalMs,
                  ttftMs: st?.ttftMs,
                  tps: st?.tps,
                }
              : m,
          ),
        }));
        streamsRef.current.delete(chatId);
        endResearch(chatId);
        setStreamingIds(prev => prev.filter(id => id !== chatId));
        setStage(null);
        // Release the phone only when nothing else is still running: a reply in
        // another tab may be driving the screen right now.
        if (hasAutomation && settings.actionMode && streamsRef.current.size === 0) {
          endSession().catch(() => {});
        }
      };

      const exec = makeExecutor(settings, {
        lean: hasAutomation && settings.actionMode && settings.toolsAutomation,
      });
      // A loopback GGUF prints tool calls as plain text, so it gets no tools at all.
      const local = isLocalEndpoint(settings.baseUrl);
      // Action Mode needs a longer tool budget: open → read → tap → read … and
      // an instruction block that makes "look at the screen" mandatory.
      const actionMode = hasAutomation && settings.actionMode && settings.toolsAutomation;
      const systemPrompt = [
        studyRules(),
        settings.systemPrompt,
        recall,
        telegramToolsEnabled(settings) ? TELEGRAM_FILES_PROMPT : '',
        actionMode ? AUTOMATION_SYSTEM_PROMPT : '',
      ]
        .filter(Boolean)
        .join('\n\n');

      // A new user request is a fresh consent: it clears a previous emergency
      // stop so the model may act again, and it starts the foreground service
      // that keeps the process alive while Android shows another app.
      if (actionMode) {
        beginSession().catch(() => {});
      }

      // Started while the app is still on screen: Android refuses it later.
      if (!local && settings.webSearch) beginResearch(chatId);

      streamsRef.current.set(chatId, runAgent(
        {
          baseUrl: settings.baseUrl,
          apiKey: settings.apiKey,
          apiKeys: keysFor(settings),
          model: settings.model,
          messages: history,
          systemPrompt,
          temperature: settings.temperature,
          maxTokens: settings.maxTokens,
          stream: settings.stream,
          // Phone control is a tight observe→act loop: deep thinking per step is pure delay.
          reasoningEffort: actionMode ? 'minimal' : settings.reasoningEffort,
          simulate429: settings.simulate429,
          tools: local ? undefined : exec.tools,
          maxRounds: local ? 1 : actionMode ? 12 : settings.webSearch || studyModeOn() ? 4 : pdfToolsEnabled() ? 3 : 1,
          execute: exec.execute,
        },
        {
          onDelta: d => {
            pending += d;
          },
          onToolStart: (name, args) => setStage(exec.label(name, args)),
          onToolDone: () => setStage(null),
          onSources: s => {
            srcs = s;
          },
          onFiles: f => {
            madeFiles = f;
          },
          onStats: s => {
            stats = s;
          },
          onDone: text => finalize({ text: text || undefined, sources: srcs, files: madeFiles }),
          onError: err => finalize({ error: err.message }),
        },
      ));
    },
    [settings, updateChat],
  );

  /** The PDF button under an answer: build the PDF on the phone and attach it to that answer. */
  const makePdfFromAnswer = useCallback(
    async (m: Message) => {
      const text = splitAgentSteps(m.content)
        .filter(seg => seg.kind === 'text')
        .map(seg => (seg.kind === 'text' ? seg.text : ''))
        .join('\n\n')
        .trim();
      if (!text) {
        toast('इस जवाब में PDF के लिए टेक्स्ट नहीं है', 'info');
        return;
      }
      try {
        toast('PDF बना रहा हूँ…', 'info');
        const file = await createPdfFromText(text);
        updateActive(c => ({
          ...c,
          messages: c.messages.map(x => (x.id === m.id ? { ...x, files: [...(x.files ?? []), file] } : x)),
        }));
        toast('PDF तैयार', 'ok');
      } catch (e: any) {
        toast(e?.message ?? 'PDF नहीं बन सकी', 'error');
      }
    },
    [toast, updateActive],
  );

  /** An answer produced on-device (memory commands), no network involved. */
  const localExchange = useCallback(
    (ask: string, answer: string) => {
      updateActive(c => ({
        ...c,
        title: c.messages.length === 0 ? titleFrom(ask) : c.title,
        messages: [...c.messages, newMessage('user', ask), newMessage('assistant', answer)],
      }));
    },
    [updateActive],
  );

  const send = useCallback(async () => {
    const text = draft.trim();
    const attachments = imageUris.slice(0, MAX_IMAGES);
    const pdfList = pdfs.slice(0, MAX_CHAT_PDFS);
    // Debug trigger for the background web agent: `/webagent <url> [FILE|KEY|DATA|IMAGE] <goal>`.
    const webDebug = text && !attachments.length && !pdfList.length ? parseWebAgentDebugCommand(text) : null;
    if (webDebug) {
      setDraft('');
      if (!webAgentToolsEnabled(settings)) {
        localExchange(text, 'Web agent is off: it needs the Android app, Settings → Web Reading ON, and a Gemini API key.');
        return;
      }
      toast('Web agent चल रहा है…', 'info');
      try {
        localExchange(text, (await executeWebAgentTool(webDebug, settings)).content);
      } catch (e: any) {
        localExchange(text, `FAILED: ${e?.message ?? 'web agent error'}`);
      }
      return;
    }
    // Explicit Talk AI control phrases are handled locally; they never consume a model turn.
    const talkCommand = text && !attachments.length && !pdfList.length ? parseTalkAiCommand(text) : null;
    if (talkCommand) {
      setDraft('');
      const answer = await runTalkAiCommand(talkCommand);
      localExchange(text, answer);
      return;
    }
    // Images with no caption are a valid message now.
    if ((!text && !attachments.length && !pdfList.length) || streaming || !active) return;
    if (readingPdf.current) return;

    // A message you just sent is the one thing that should always pull the
    // list down, even if you had scrolled up to re-read something.
    atBottom.current = true;

    // Handled on-device: some providers (the local bridge) drop `tools`.
    const cmd = text && !attachments.length && !pdfList.length ? parseMemoryCommand(text) : null;
    if (cmd?.kind === 'remember') {
      try {
        const note = await addNote(cmd.text);
        setDraft('');
        localExchange(text, `Saved to memory: ${note.text}`);
        toast('Saved to memory', 'ok');
      } catch (e: any) {
        toast(e?.message ?? 'Could not save that', 'error');
      }
      return;
    }
    if (cmd?.kind === 'recall') {
      const notes = await loadNotes();
      const recent = [...notes].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 20);
      setDraft('');
      localExchange(
        text,
        notes.length
          ? `From memory (${notes.length} note${notes.length === 1 ? '' : 's'}):\n\n${formatNotes(recent)}`
          : 'Nothing saved yet. Say “remember that …” and it stays on this phone.',
      );
      return;
    }

    if (!settings.apiKey && !settings.baseUrl.includes('11434')) {
      toast('Add your API key first', 'error');
      setScreen('settings');
      return;
    }

    const msg: Message = { ...newMessage('user', text) };
    if (attachments.length) {
      // Built here, never persisted: base64 in AsyncStorage would blow it up.
      const datas: string[] = [];
      for (const uri of attachments) {
        try {
          datas.push(await fileToDataUrl(uri));
        } catch {
          /* one unreadable file should not lose the rest */
        }
      }
      if (datas.length) {
        msg.imageDatas = datas;
        msg.imageUris = attachments.slice(0, datas.length);
      } else {
        Alert.alert('Images', 'Could not read those images, sending text only.');
      }
    }

    if (pdfList.length) {
      // Gemini reads each PDF once; the text then rides along with the message.
      readingPdf.current = true;
      toast(pdfList.length > 1 ? 'PDF पढ़ रहा हूँ…' : `${pdfList[0].name} पढ़ रहा हूँ…`, 'info');
      const docs: ChatDoc[] = [];
      try {
        for (const f of pdfList) docs.push(await extractPdfText(settings, f));
      } catch (e: any) {
        readingPdf.current = false;
        Alert.alert('PDF', e?.message ?? 'PDF पढ़ी नहीं जा सकी।');
        return; // draft and attachments stay so the user can retry
      }
      readingPdf.current = false;
      msg.docs = docs;
    }

    setDraft('');
    setImageUris([]);
    setPdfs([]);

    const history = [...active.messages.filter(m => !m.error), msg];
    const recall = await buildRecallPreamble(text, active.id).catch(() => '');
    runCompletion(active.id, history, recall);
  }, [draft, streaming, active, settings, imageUris, pdfs, runCompletion, toast, localExchange, runTalkAiCommand]);

  const stop = useCallback(() => {
    if (!active) return;
    streamsRef.current.get(active.id)?.stop();
    streamsRef.current.delete(active.id);
    endResearch(active.id);
    setStreamingIds(prev => prev.filter(id => id !== active.id));
    setToolStages(prev => {
      const next = { ...prev };
      delete next[active.id];
      return next;
    });
    // Stopping a reply that was driving the phone must also let go of the phone.
    if (hasAutomation && streamsRef.current.size === 0) stopAutomation().catch(() => {});
    updateChat(active.id, c => ({
      ...c,
      messages: c.messages.map(m => (m.streaming ? { ...m, streaming: false } : m)),
    }));
  }, [active, updateChat]);

  const regenerate = useCallback(async () => {
    if (!active || streaming) return;
    const msgs = [...active.messages];
    while (msgs.length && msgs[msgs.length - 1].role === 'assistant') msgs.pop();
    if (!msgs.length) return;
    const lastAsk = [...msgs].reverse().find(m => m.role === 'user')?.content ?? '';
    const recall = await buildRecallPreamble(lastAsk, active.id).catch(() => '');
    runCompletion(active.id, msgs, recall);
  }, [active, streaming, runCompletion]);

  /**
   * One voice exchange: append the question, run the agent, append the answer,
   * resolve with the text so VoiceMode can speak it.
   */
  const askForVoice = useCallback(
    async (text: string, onDelta?: (delta: string) => void, via?: 'jarvis'): Promise<string> => {
      if (!active) throw new Error('No open chat');
      // Cancel any pending voice generation immediately on interruption
      voiceRunRef.current?.stop();

      const talkCommand = parseTalkAiCommand(text);
      if (talkCommand) {
        const answer = await runTalkAiCommand(talkCommand);
        localExchange(text, answer);
        return answer;
      }

      // Same on-device memory commands as chat mode ("remember that …",
      // "what do you remember about me"): no network, answered instantly.
      const cmd = parseMemoryCommand(text);
      if (cmd?.kind === 'remember') {
        const note = await addNote(cmd.text);
        const answer = `Saved to memory: ${note.text}`;
        localExchange(text, answer);
        return answer;
      }
      if (cmd?.kind === 'recall') {
        const notes = await loadNotes();
        const recent = [...notes].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 20);
        const answer = notes.length
          ? `From memory (${notes.length} note${notes.length === 1 ? '' : 's'}):\n\n${formatNotes(recent)}`
          : 'Nothing saved yet. Say “remember that …” and it stays on this phone.';
        localExchange(text, answer);
        return answer;
      }

      // "YouTube kholo": open a well-known app at once, with no model round-trip.
      // Anything else (or a failed open) continues to the model below.
      if (hasAutomation && settings.actionMode && settings.toolsAutomation) {
        const quick = parseQuickOpen(text);
        if (quick) {
          try {
            const out = await makeExecutor(settings, { lean: true }).execute('open_app', {
              package_name: quick.pkg,
            });
            if (toolEnvelopeOk(out.content)) {
              const answer = 'खुल गया।';
              localExchange(text, answer);
              return answer;
            }
          } catch {}
        }
      }

      // Same recall context as chat mode: saved notes + matching old chats.
      // Memory lookup must not hold up the first word of the answer: if it is not
      // back within 80 ms, ask without it (a spoken answer beats a perfect recall).
      const recall = await Promise.race([
        buildRecallPreamble(text, active.id).catch(() => ''),
        new Promise<string>(r => setTimeout(() => r(''), 80)),
      ]);

      return new Promise<string>((resolve, reject) => {
        // The answer must land in the chat the question was asked in, even if
        // the user swipes to another tab while the voice turn is running.
        const chatId = active.id;
        const userMsg = { ...newMessage('user', text) };
        // A spoken turn needs only recent context; a long history just delays the first word.
        const history = [...active.messages.filter(m => !m.error), userMsg].slice(-16);

        updateChat(chatId, c => ({
          ...c,
          title: c.messages.length === 0 ? titleFrom(text) : c.title,
          messages: [...c.messages, userMsg],
        }));

        let full = '';
        let srcs: Source[] = [];
        let voiceStats: RunStats | null = null;
        const exec = makeExecutor(settings, {
          lean: hasAutomation && settings.actionMode && settings.toolsAutomation,
        });
        // Jarvis Live (GPT) = this same agent, tools and memory, but through the local ChatMock
        // proxy instead of the chat provider chosen in Settings.
        const route = via === 'jarvis' ? JARVIS_ROUTE : null;
        const localVoice = isLocalEndpoint(route?.baseUrl ?? settings.baseUrl);
        const voiceAction = hasAutomation && settings.actionMode && settings.toolsAutomation;
        const voicePrompt = [
          studyRules(),
          settings.systemPrompt,
          VOICE_STYLE_PROMPT,
          recall,
          telegramToolsEnabled(settings) ? TELEGRAM_FILES_PROMPT : '',
          voiceAction ? AUTOMATION_SYSTEM_PROMPT : '',
          voiceAction ? VOICE_ACTION_PROMPT : '',
        ]
          .filter(Boolean)
          .join('\n\n');
        if (voiceAction) beginSession().catch(() => {});
        // A phone action is answered with a tiny "ho gaya", and nothing is spoken
        // while the tools run. Ordinary questions keep streaming word by word.
        const gate = createNarrationGate(voiceAction && looksLikeActionRequest(text), d => {
          full += d;
          onDelta?.(d);
        });

        voiceRunRef.current = runAgent(
          {
            baseUrl: route?.baseUrl ?? settings.baseUrl,
            apiKey: route?.apiKey ?? settings.apiKey,
            apiKeys: route ? [route.apiKey] : keysFor(settings),
            model: route?.model ?? settings.model,
            messages: history,
            systemPrompt: voicePrompt,
            temperature: settings.temperature,
            maxTokens: settings.maxTokens,
            // Stream voice replies so the first complete sentence can start TTS
            // while the model is still generating the rest of the answer.
            stream: true,
            // Spoken turns: deep reasoning only adds silence before the first word.
            reasoningEffort: voiceAction
              ? 'minimal'
              : settings.reasoningEffort === 'medium' || settings.reasoningEffort === 'high'
                ? 'low'
                : settings.reasoningEffort,
            simulate429: settings.simulate429,
            tools: localVoice ? undefined : exec.tools,
            maxRounds: localVoice ? 1 : voiceAction ? 12 : settings.webSearch || studyModeOn() ? 4 : 1,
            execute: exec.execute,
          },
          {
            onDelta: d => gate.delta(d),
            onToolStart: () => gate.toolStart(),
            onSources: s2 => {
              srcs = s2;
            },
            onStats: s2 => {
              voiceStats = s2;
            },
            onDone: t => {
              gate.done();
              voiceRunRef.current = null;
              if (hasAutomation && settings.actionMode) endSession().catch(() => {});
              const answer = t || full;
              const st = voiceStats as RunStats | null;
              updateChat(chatId, c => ({
                ...c,
                messages: [
                  ...c.messages,
                  {
                    ...newMessage('assistant', answer),
                    model: route?.model ?? settings.model,
                    tokens: st?.tokensOut ?? Math.ceil(answer.length / 4),
                    exactTokens: st?.exact,
                    latencyMs: st?.totalMs,
                    ttftMs: st?.ttftMs,
                    tps: st?.tps,
                    sources: srcs.length ? srcs : undefined,
                  },
                ],
              }));
              resolve(answer);
            },
            onError: e => {
              voiceRunRef.current = null;
              if (hasAutomation && settings.actionMode) endSession().catch(() => {});
              // ChatMock not running in Termux: say so instead of a generic network error.
              reject(route && /network error|failed to connect|timed out/i.test(String(e?.message ?? '')) ? new Error(JARVIS_SERVER_DOWN) : e);
            },
          },
        );
      });
    },
    [active, settings, updateChat, localExchange, runTalkAiCommand],
  );

  const saveGeminiVoiceExchange = useCallback(
    (userText: string, assistantText: string) => {
      const talkCommand = parseTalkAiCommand(userText);
      if (talkCommand) {
        void runTalkAiCommand(talkCommand).catch(error => {
          toast(error?.message || 'Talk AI command failed', 'error');
        });
        assistantText = talkCommand === 'enable'
          ? 'Talk AI Mode चालू झाला. Dashboard उघडला आहे.'
          : talkCommand === 'disable'
            ? 'Talk AI Mode बंद केला आहे. जतन केलेले Tasks सुरक्षित आहेत.'
            : talkCommand === 'pause'
              ? 'Talk AI Mode pause केला आहे.'
              : talkCommand === 'resume'
                ? 'Talk AI Mode resume केला आहे.'
                : 'Talk AI Dashboard उघडला आहे.';
      }
      const memoryCommand = parseMemoryCommand(userText);
      if (memoryCommand?.kind === 'remember') {
        void addNote(memoryCommand.text).catch(() => {});
      }
      const chatId = activeId;
      if (!chatId) return;
      updateChat(chatId, conversation => {
        const messages = [...conversation.messages];
        if (userText.trim()) messages.push(newMessage('user', userText.trim()));
        if (assistantText.trim()) messages.push(newMessage('assistant', assistantText.trim()));
        return {
          ...conversation,
          title: conversation.messages.length === 0 && userText.trim()
            ? titleFrom(userText)
            : conversation.title,
          messages,
        };
      });
    },
    [activeId, updateChat, runTalkAiCommand, toast],
  );

  /* -------------------------------- voice ------------------------------- */

  const toggleMic = useCallback(async () => {
    if (listening) {
      await stopListening();
      setListening(false);
      return;
    }
    const ok = await startListening((text, final) => {
      if (text) setDraft(text);
      if (final) setListening(false);
    });
    if (!ok) Alert.alert('Voice input', 'Speech module not linked in this build.');
    else setListening(true);
  }, [listening]);

  useEffect(() => () => { cancelListening(); stopSpeaking(); }, []);

  // Changing chat or opening settings should not leave a voice talking.
  useEffect(() => {
    stopAllSpeech();
  }, [activeId, screen]);

  /* -------------------------------- render ------------------------------ */

  const header = (
    <View style={[styles.header, { paddingTop: insets.top + space(2) }]}>
      <TouchableOpacity style={styles.menuBtn} onPress={() => setScreen('drawer')} hitSlop={8}>
        <Ionicons name="menu" size={24} color={colors.text} />
      </TouchableOpacity>

      <View style={{ flex: 1 }}>
        <Text numberOfLines={1} style={styles.headerTitle}>
          {active?.title ?? 'प्रथम'}
        </Text>
        <TouchableOpacity style={styles.modelPill} onPress={openModelSheet} hitSlop={6}>
          <Ionicons name="sparkles" size={11} color={colors.accent} />
          <Text numberOfLines={1} style={styles.headerSub}>
            {modelLabel(settings.model)}
          </Text>
          <Ionicons name="chevron-down" size={11} color={colors.textFaint} />
        </TouchableOpacity>
      </View>

      <TouchableOpacity onPress={() => { setVoiceEngine('standard'); setVoiceMode(true); }} hitSlop={8} style={styles.newIcon}>
        <Ionicons name="call-outline" size={18} color={colors.accent} />
      </TouchableOpacity>

      {hasAutomation && (
        <TouchableOpacity
          onPress={() => setScreen('action')}
          hitSlop={8}
          style={styles.newIcon}
        >
          <Ionicons
            name={settings.actionMode ? 'hand-left' : 'hand-left-outline'}
            size={18}
            color={settings.actionMode ? colors.accent : colors.textDim}
          />
          {settings.actionMode && (
            <View
              style={[
                styles.actionDot,
                {
                  backgroundColor:
                    automation.status?.session_active || automation.status?.status === 'running'
                      ? colors.ok
                      : colors.accent,
                },
              ]}
            />
          )}
        </TouchableOpacity>
      )}

      <TouchableOpacity onPress={newChat} hitSlop={8} style={styles.newIcon}>
        <Ionicons name="create-outline" size={19} color={colors.text} />
      </TouchableOpacity>
    </View>
  );

  return (
    <View style={styles.root}>
      <StatusBar barStyle="light-content" />

      {locked && settings.pinHash ? (
        <LockScreen
          pin={{ salt: settings.pinSalt, hash: settings.pinHash }}
          onUnlock={() => setLocked(false)}
        />
      ) : voiceMode ? (
        <VoiceMode
          initialEngine={voiceEngine}
          onClose={() => {
            voiceRunRef.current?.stop();
            setVoiceMode(false);
          }}
          onAsk={askForVoice}
          onGeminiExchange={saveGeminiVoiceExchange}
          onOpenTalkAiDashboard={openTalkAiDashboard}
          voiceLabel={
            settings.ttsProvider === 'device'
              ? 'Device voice'
              : settings.ttsProvider === 'piper'
                ? 'Piper voice'
                : settings.ttsProvider === 'hindi'
                  ? 'Hindi + English voice'
                  : settings.ttsProvider === 'server'
                    ? 'Voice Server'
                    : 'Kitten voice'
          }
        />
      ) : screen === 'settings' ? (
        <View style={{ flex: 1, paddingTop: insets.top }}>
          <SettingsScreen
            settings={settings}
            onChange={patchSettings}
            onBack={() => setScreen('chat')}
            onActionMode={() => setScreen('action')}
            onMissionLog={() => setScreen('missions')}
            onClearChats={() => {
              const c = emptyConversation();
              setConversations([c]);
              setActiveId(c.id);
              setScreen('chat');
            }}
          />
        </View>
      ) : screen === 'schedules' ? (
        <View style={{ flex: 1, paddingTop: insets.top }}>
          <SchedulesScreen onBack={() => setScreen('chat')} />
        </View>
      ) : screen === 'missions' ? (
        <View style={{ flex: 1, paddingTop: insets.top }}>
          <MissionLogScreen onBack={() => setScreen('settings')} />
        </View>
      ) : screen === 'memory' ? (
        <View style={{ flex: 1, paddingTop: insets.top }}>
          <MemoryScreen onBack={() => setScreen('chat')} />
        </View>
      ) : screen === 'action' ? (
        <View style={{ flex: 1, paddingTop: insets.top }}>
          <ActionModeScreen
            settings={settings}
            onChange={patchSettings}
            onBack={() => setScreen('chat')}
          />
        </View>
      ) : screen === 'talkai' ? (
        <View style={{ flex: 1, paddingTop: insets.top }}>
          <TalkAiDashboard state={talkAiState} onStateChange={setTalkAiState} onClose={() => setScreen('chat')} />
        </View>
      ) : (
        <View style={{ flex: 1 }}>
          {header}

          <FlatList
            ref={listRef}
            data={active?.messages ?? []}
            keyExtractor={m => m.id}
            contentContainerStyle={[styles.list, { paddingBottom: keyboard > 0 ? keyboard + space(8) : space(8) }]}
            renderItem={({ item, index }) => (
              <Bubble
                message={item}
                canRegenerate={
                  !streaming &&
                  item.role === 'assistant' &&
                  index === (active?.messages.length ?? 1) - 1
                }
                onRegenerate={regenerate}
                onMakePdf={makePdfFromAnswer}
                onFeedback={handleFeedback}
                onCorrection={handleCorrection}
              />
            )}
            onScroll={onListScroll}
            scrollEventThrottle={16}
            onContentSizeChange={() => followToEnd(false)}
            onLayout={() => {
              if (didInitialScroll.current) return;
              didInitialScroll.current = true;
              listRef.current?.scrollToEnd({ animated: false });
            }}
            ListEmptyComponent={
              <View style={styles.welcome}>
                <Text style={styles.welcomeTitle}>प्रथम</Text>
                <Text style={styles.welcomeSub}>
                  {settings.apiKey || settings.baseUrl.includes('11434')
                    ? 'Ask anything. Streaming, markdown, code, images, voice.'
                    : 'Add your API key in Settings to start.'}
                </Text>
              </View>
            }
            keyboardShouldPersistTaps="handled"
          />

          {(screen === 'chat' && !voiceMode && (scrollPos.atBottom === false || scrollPos.atTop === false)) && (
            <View style={styles.jumpCol} pointerEvents="box-none">
              {!scrollPos.atTop && (
                <TouchableOpacity style={styles.jumpBtn} onPress={jumpTop} activeOpacity={0.8}>
                  <Ionicons name="chevron-up" size={20} color={colors.text} />
                </TouchableOpacity>
              )}
              {!scrollPos.atBottom && (
                <TouchableOpacity
                  style={[styles.jumpBtn, styles.jumpBtnAccent]}
                  onPress={jumpBottom}
                  activeOpacity={0.8}
                >
                  <Ionicons name="chevron-down" size={20} color="#fff" />
                </TouchableOpacity>
              )}
            </View>
          )}

          {!!toolStage && (
            <View style={styles.toolChip}>
              <ActivityIndicator size="small" color={colors.accent} />
              <Text numberOfLines={1} style={styles.toolChipText}>
                {toolStage}
              </Text>
            </View>
          )}

          <AutomationBar
            status={automation.status}
            onOpen={() => setScreen('action')}
            onStop={stopActionMode}
          />

          <View style={[styles.composerWrap, { paddingBottom: bottomPad }]}>
            <Composer
              value={draft}
              onChange={setDraft}
              onSend={send}
              onStop={stop}
              streaming={streaming}
              imageUris={imageUris}
              onPickImages={async () => {
                const room = MAX_IMAGES - imageUris.length;
                if (room <= 0) return;
                const picked = await pickImages(room);
                if (!picked.length) return;
                setImageUris(prev =>
                  [...prev, ...picked.filter(u => !prev.includes(u))].slice(0, MAX_IMAGES),
                );
              }}
              onRemoveImage={uri => setImageUris(prev => prev.filter(u => u !== uri))}
              docs={pdfs}
              onPickDoc={async () => {
                const room = MAX_CHAT_PDFS - pdfs.length;
                if (room <= 0) {
                  toast(`एक बार में ${MAX_CHAT_PDFS} PDF तक`, 'info');
                  return;
                }
                try {
                  const picked = await pickChatPdfs(room);
                  if (!picked.length) return;
                  setPdfs(prev => [...prev, ...picked.filter(p => !prev.some(q => q.uri === p.uri))].slice(0, MAX_CHAT_PDFS));
                } catch (e: any) {
                  toast(e?.message ?? 'PDF चुनी नहीं जा सकी', 'error');
                }
              }}
              onRemoveDoc={i => setPdfs(prev => prev.filter((_, j) => j !== i))}
              listening={listening}
              onMic={toggleMic}
              disabled={!settings.apiKey && !settings.baseUrl.includes('11434')}
              webOn={settings.webSearch}
              onToggleWeb={() => {
                patchSettings({ webSearch: !settings.webSearch });
                toast(settings.webSearch ? 'Web search off' : 'Web search on', 'info');
              }}
            />
          </View>
        </View>
      )}

      <WebReader />

      <ConfirmActionDialog request={confirmReq} onAnswer={answerConfirm} />
      <SystemPinDialog />

      <ActionSheet
        visible={modelSheet}
        title="Model"
        onClose={() => setModelSheet(false)}
        items={modelOptions.map(m => ({
          label: modelNames[m] ?? m,
          icon: settings.model === m ? ('checkmark-circle' as const) : ('ellipse-outline' as const),
          hint: [modelHints[m] ?? baseHint(m), modelNames[m] ? m : null].filter(Boolean).join(' · '),
          onPress: () => {
            patchSettings({ model: m });
            toast(`Model set to ${modelNames[m] ?? m}`, 'info');
          },
        }))}
        loading={modelLoading}
      />

      <Modal
        visible={voiceMode && talkAiDashboardOpen}
        animationType="slide"
        presentationStyle="fullScreen"
        onRequestClose={() => setTalkAiDashboardOpen(false)}
      >
        <View style={{ flex: 1, paddingTop: insets.top, backgroundColor: colors.bg }}>
          <TalkAiDashboard
            state={talkAiState}
            onStateChange={setTalkAiState}
            onClose={() => setTalkAiDashboardOpen(false)}
          />
        </View>
      </Modal>

      <Modal
        visible={screen === 'drawer'}
        animationType="fade"
        transparent
        onRequestClose={() => setScreen('chat')}
      >
        <View style={styles.drawerWrap}>
          <TouchableOpacity style={styles.scrim} activeOpacity={1} onPress={() => setScreen('chat')} />
          <View style={[styles.drawer, { paddingTop: insets.top }]}>
            <ConversationList
              conversations={conversations}
              activeId={activeId}
              onSelect={setActiveId}
              onNew={newChat}
              onDelete={removeChat}
              onPin={pinChat}
              onRename={renameChat}
              onClose={() => setScreen('chat')}
              onSettings={() => setScreen('settings')}
              onSchedules={() => setScreen('schedules')}
              onMemory={() => setScreen('memory')}
              onActionMode={() => setScreen('action')}
              onTalkAi={() => setScreen('talkai')}
            />
          </View>
        </View>
      </Modal>
    </View>
  );
}

/** Spoken replies: short and plain, so the first words arrive sooner and the whole answer is quicker to hear. */
const VOICE_STYLE_PROMPT =
  'VOICE MODE: your reply is read aloud. Give the answer first, in 1-3 short spoken sentences, unless the user asks for detail. No markdown, bullet lists, tables or emoji.';

export default function App() {
  const [launchChecked, setLaunchChecked] = React.useState(false);
  const [wakeLaunch, setWakeLaunch] = React.useState(false);
  const [showSplash, setShowSplash] = React.useState(true);

  // Check the native launch intent before showing the animated splash. A cold
  // wake-word launch skips the 2.2 s splash and enters listening immediately.
  React.useEffect(() => {
    let mounted = true;
    consumeLaunchVoice()
      .then(isWake => {
        if (!mounted) return;
        setWakeLaunch(isWake);
        setLaunchChecked(true);
      })
      .catch(() => {
        if (mounted) setLaunchChecked(true);
      });
    return () => { mounted = false; };
  }, []);

  // Stable identity: the splash effect depends on onDone, and a fresh arrow on
  // every render would restart its animations and timer.
  const hideSplash = React.useCallback(() => setShowSplash(false), []);
  if (!launchChecked) return null;
  if (!wakeLaunch && showSplash) return <SplashScreen onDone={hideSplash} />;

  return (
    <SafeAreaProvider>
      <ThemeProvider>
        <ToastProvider>
          <AppInner initialWake={wakeLaunch} />
        </ToastProvider>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space(4),
    paddingBottom: space(3),
    gap: space(3),
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  menuBtn: { width: 32, height: 32, justifyContent: 'center' },
  headerTitle: { color: colors.text, fontSize: 16, fontWeight: '600' },
  headerSub: { color: colors.textDim, fontSize: 11 },
  modelPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space(1),
    alignSelf: 'flex-start',
    marginTop: 2,
  },
  newIcon: {
    width: 32,
    height: 32,
    borderRadius: radius.sm,
    backgroundColor: colors.bgRaised,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionDot: {
    position: 'absolute',
    top: 4,
    right: 4,
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  newIconText: { color: colors.text, fontSize: 15 },
  list: { padding: space(4), paddingBottom: space(8) },
  welcome: { marginTop: space(24), alignItems: 'center', paddingHorizontal: space(6) },
  welcomeTitle: { ...font.h1, color: colors.accent, fontSize: 34, letterSpacing: -1 },
  welcomeSub: {
    color: colors.textDim,
    fontSize: 14,
    textAlign: 'center',
    marginTop: space(3),
    lineHeight: 21,
  },
  composerWrap: { paddingHorizontal: space(4), paddingTop: space(1) },
  toolChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space(2),
    alignSelf: 'flex-start',
    marginHorizontal: space(4),
    marginBottom: space(2),
    backgroundColor: colors.bgRaised,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.pill,
    paddingHorizontal: space(3),
    paddingVertical: space(1.5),
    maxWidth: '88%',
  },
  toolChipText: { color: colors.textDim, fontSize: 12, flexShrink: 1 },
  /** Jump-to-top / jump-to-bottom, floating over the last message. */
  jumpCol: {
    position: 'absolute',
    right: space(3),
    bottom: space(22),
    gap: space(2),
    alignItems: 'center',
  },
  jumpBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.bgRaised,
    borderWidth: 1,
    borderColor: colors.border,
  },
  jumpBtnAccent: { backgroundColor: colors.accent, borderColor: colors.accent },
  drawerWrap: { flex: 1, flexDirection: 'row' },
  scrim: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.6)' },
  drawer: {
    width: '84%',
    maxWidth: 360,
    backgroundColor: colors.bgRaised,
    borderRightWidth: 1,
    borderRightColor: colors.border,
  },
});
