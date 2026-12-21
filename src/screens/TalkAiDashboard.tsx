import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import Ionicons from '@react-native-vector-icons/ionicons';
import { useTheme, ThemeColors, font, radius, space } from '../theme';
import {
  createTalkAiTask,
  setTalkAiEnabled,
  setTalkAiPaused,
  updateTalkAiTask,
  addTalkAiEvent,
  TalkAiState,
  TalkAiTask,
  TalkAiTaskKind,
} from '../lib/talkAi';
import { loadTalkAiFile, pickTalkAiFile, saveTalkAiFile, TalkAiFile } from '../lib/talkAiFile';
import { loadLastGptCapture, openChatGptApp, requestStopGptRun, runAutopilot, sendPromptAndCaptureGpt } from '../lib/talkAiGpt';
import { MAX_AUTOPILOT_ROUNDS } from '../lib/talkAiResponse';
import type { GptCapture } from '../lib/talkAiGpt';
import { applySchedules, loadSchedules } from '../lib/schedules';
import { ensureNotificationPermission, hasScheduler, requestExactAlarms, schedulerStatus } from '../lib/native';
import {
  completeTalkAiGeminiTask,
  getTalkAiLiveStatus,
  pauseTalkAiGeminiTask,
  resumeTalkAiGeminiTask,
  startTalkAiGeminiTask,
  stopTalkAiGeminiSession,
  stopTalkAiGeminiTask,
  subscribeTalkAiLive,
} from '../lib/talkAiGeminiSession';

interface Props {
  state: TalkAiState;
  onStateChange: (state: TalkAiState) => void;
  onClose: () => void;
}

const dateLabel = (value: number) => new Date(value).toLocaleString();
const statusLabel = (status: TalkAiTask['status']) => ({
  queued: 'Queued', due: 'Due · ready to resume', running: 'Running', paused: 'Paused', completed: 'Completed', failed: 'Failed', cancelled: 'Cancelled',
}[status]);

export function TalkAiDashboard({ state, onStateChange, onClose }: Props) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const [title, setTitle] = useState('');
  const [prompt, setPrompt] = useState('');
  const [kind, setKind] = useState<TalkAiTaskKind>('project');
  const [scheduledWhen, setScheduledWhen] = useState('');
  const [saving, setSaving] = useState(false);
  const [gptPrompt, setGptPrompt] = useState('');
  const [gptBusy, setGptBusy] = useState(false);
  const [projectFile, setProjectFile] = useState<TalkAiFile | null>(null);
  useEffect(() => { loadTalkAiFile().then(setProjectFile); }, [gptBusy]);
  const uploadFile = async () => {
    try {
      const file = await pickTalkAiFile();
      if (file) setProjectFile(file);
    } catch (e: any) { Alert.alert('File upload failed', String(e?.message || e)); }
  };
  const changeFile = async (file: TalkAiFile | null) => { await saveTalkAiFile(file); setProjectFile(file); };
  const [gptStatus, setGptStatus] = useState('ChatGPT automation is ready when Action Mode is enabled.');
  const [gptCapture, setGptCapture] = useState<GptCapture | null>(null);
  const [schedulerInfo, setSchedulerInfo] = useState<{ exact: boolean; notifications: boolean; alarms: number } | null>(null);
  const [liveSession, setLiveSession] = useState(getTalkAiLiveStatus());
  const [liveBusy, setLiveBusy] = useState(false);

  useEffect(() => {
    let active = true;
    loadLastGptCapture().then(value => { if (active && value) setGptCapture(value); }).catch(() => undefined);
    schedulerStatus().then(value => { if (active) setSchedulerInfo(value); }).catch(() => undefined);
    const unsubscribeLive = subscribeTalkAiLive((status, message, taskId) => {
      if (active) setLiveSession(previous => ({
        ...previous,
        status,
        message: message || previous.message,
        taskId: taskId ?? null,
        awaitingReview: getTalkAiLiveStatus().awaitingReview,
      }));
    });
    return () => { active = false; unsubscribeLive(); };
  }, []);

  const activeTasks = state.tasks.filter(task => ['queued', 'due', 'running', 'paused'].includes(task.status));
  const completed = state.tasks.filter(task => task.status === 'completed').length;

  const toggleEnabled = async () => {
    try {
      onStateChange(await setTalkAiEnabled(!state.enabled));
      await applySchedules(await loadSchedules());
      setSchedulerInfo(await schedulerStatus());
    }
    catch (error: any) { Alert.alert('Talk AI', error?.message || 'Could not update Talk AI Mode.'); }
  };

  const togglePause = async () => {
    try {
      onStateChange(await setTalkAiPaused(!state.paused));
      await applySchedules(await loadSchedules());
      setSchedulerInfo(await schedulerStatus());
    }
    catch (error: any) { Alert.alert('Talk AI', error?.message || 'Could not update pause state.'); }
  };

  const saveTask = async () => {
    if (!title.trim() || !prompt.trim()) {
      Alert.alert('Task details needed', 'Enter a title and instructions first.');
      return;
    }
    let scheduledAt: number | undefined;
    if (kind === 'scheduled' && (!state.enabled || state.paused)) {
      Alert.alert('Talk AI is not active', 'Turn Talk AI on and resume it before creating a scheduled task.');
      return;
    }
    if (kind === 'scheduled' && !scheduledWhen.trim()) {
      Alert.alert('Schedule time needed', 'Enter the local date and time for this scheduled task.');
      return;
    }
    if (kind === 'scheduled' && scheduledWhen.trim()) {
      if (!hasScheduler) {
        Alert.alert('Scheduling unavailable', 'This Android build does not expose the native scheduler. The task was not saved.');
        return;
      }
      let notificationsAllowed = false;
      try {
        notificationsAllowed = await ensureNotificationPermission();
      } catch {
        notificationsAllowed = false;
      }
      if (!notificationsAllowed) {
        Alert.alert('Notifications required', 'Allow AmitAI notifications so it can tell you when this scheduled task is due.');
        return;
      }
      const schedulerBefore = await schedulerStatus();
      if (schedulerBefore && !schedulerBefore.exact) {
        await requestExactAlarms();
      }
      const normalized = scheduledWhen.trim().replace(' ', 'T');
      const parsed = Date.parse(normalized.length === 16 ? `${normalized}:00` : normalized);
      if (!Number.isFinite(parsed) || parsed <= Date.now()) {
        Alert.alert('Invalid schedule time', 'Use a future local date/time in YYYY-MM-DD HH:mm format.');
        return;
      }
      scheduledAt = parsed;
    }
    setSaving(true);
    try {
      const savedState = await createTalkAiTask({ title, prompt, kind, scheduledAt });
      onStateChange(savedState);
      await applySchedules(await loadSchedules());
      setSchedulerInfo(await schedulerStatus());
      setTitle('');
      setPrompt('');
      setScheduledWhen('');
      const schedulerAfter = await schedulerStatus();
      setSchedulerInfo(schedulerAfter);

      // Project tasks begin immediately after saving when Talk AI is already
      // enabled. No second "Run task" confirmation is needed.
      if (kind === 'project' && savedState.enabled && !savedState.paused && savedState.tasks[0]) {
        setGptStatus(`Project saved. Starting ChatGPT autopilot: ${savedState.tasks[0].title}`);
        void runTask(savedState.tasks[0]);
        return;
      }

      Alert.alert('Saved', kind === 'project'
        ? 'Project task saved. Turn Talk AI on and resume it to start automatically when you save the task again.'
        : `Scheduled task saved. AmitAI will mark it due at the selected time and notify you. ${schedulerAfter?.exact ? 'Exact alarm access is enabled.' : 'Android may deliver the alarm a little late until exact-alarm access is enabled.'} ChatGPT execution resumes when you open AmitAI and start it.`);
    } catch (error: any) {
      Alert.alert('Could not save task', error?.message || 'Please try again.');
    } finally {
      setSaving(false);
    }
  };


  const runTask = async (task: TalkAiTask) => {
    if (!state.enabled || state.paused) {
      Alert.alert('Talk AI is not ready', 'Turn Talk AI on and resume it before running a task.');
      return;
    }
    if (gptBusy) return;
    if (task.status === 'running' || task.status === 'completed' || task.status === 'cancelled') return;
    if (task.kind === 'scheduled' && task.scheduledAt && task.scheduledAt > Date.now()) {
      Alert.alert('Not due yet', `This task is scheduled for ${dateLabel(task.scheduledAt)}.`);
      return;
    }
    // The owner already selected this task. Start the bounded autopilot directly
    // instead of requiring a second confirmation dialog.
    {
          setGptBusy(true);
          setGptStatus(`Starting task: ${task.title}`);
          let roundsDone = 0;
          try {
            onStateChange(await updateTalkAiTask(task.id, { status: 'running', progress: 5, lastMessage: 'Sending task instructions to ChatGPT…' }));
            await addTalkAiEvent(`Task started: ${task.title}`, 'info');
            const result = await runAutopilot(task.prompt, {
              onRound: async ({ round, maxRounds, capture, signal, decision }) => {
                roundsDone = round;
                setGptCapture(capture);
                setGptStatus(`Round ${round}/${maxRounds} captured (${capture.text.length} characters).`);
                onStateChange(await updateTalkAiTask(task.id, {
                  status: 'running',
                  progress: (decision ? decision.action === 'done' : signal === 'done') ? 95 : Math.min(90, 10 + Math.round((round / maxRounds) * 80)),
                  lastMessage: `Round ${round}/${maxRounds}: ${decision
                    ? (decision.action === 'send' ? `Director: ${decision.reason || 'sending the next instruction'}\nNext: ${decision.message.slice(0, 300)}`
                      : decision.action === 'done' ? `Director: finished. ${decision.reason}` : `Director needs you: ${decision.message}`)
                    : signal === 'continue' ? 'ChatGPT asked to continue…' : signal === 'done' ? 'ChatGPT reports the project is finished.' : 'no status line in the reply.'}\n${capture.text.slice(0, 1200)}`,
                }));
                await addTalkAiEvent(
                  `Round ${round}/${maxRounds}: ${decision
                    ? (decision.action === 'send' ? `Next step: ${decision.message.slice(0, 140)}`
                      : decision.action === 'done' ? `Director marked complete: ${decision.reason}`
                      : `Needs owner input: ${decision.message.slice(0, 140)}`)
                    : signal === 'continue' ? 'ChatGPT requested continuation.'
                    : signal === 'done' ? 'ChatGPT reported completion.'
                    : 'Reply captured; no status marker found.'}`,
                  decision?.action === 'done' || signal === 'done' ? 'success' : 'info',
                );
              },
            });
            setGptCapture(result.lastCapture);
            const excerpt = result.lastCapture.text.slice(0, 1400);
            if (result.finished) {
              onStateChange(await updateTalkAiTask(task.id, {
                status: 'completed', progress: 100,
                lastMessage: `Finished in ${result.rounds} round(s). Final reply (${result.lastCapture.text.length} characters):\n${excerpt}`,
              }));
              await addTalkAiEvent(`Task completed: ${task.title} (${result.rounds} rounds)`, 'success');
              setGptStatus(`Task completed in ${result.rounds} round(s).`);
            } else {
              const why = result.reason === 'needs_user'
                ? `The director needs your answer: ${result.question}`
                : result.reason === 'round_limit'
                  ? `Reached the ${result.rounds}-round limit before the project was finished.`
                  : 'ChatGPT replied but did not confirm the project was finished.';
              onStateChange(await updateTalkAiTask(task.id, {
                status: 'paused', progress: Math.min(90, 10 + Math.round((result.rounds / MAX_AUTOPILOT_ROUNDS) * 80)),
                lastMessage: `${why} Review the reply, then run again to continue.\n${excerpt}`,
              }));
              await addTalkAiEvent(`Task needs review: ${task.title} — ${why}`, 'warning');
              setGptStatus(why);
            }
            await applySchedules(await loadSchedules());
            setSchedulerInfo(await schedulerStatus());
          } catch (error: any) {
            const message = String(error?.message || 'Task execution failed.');
            const stopped = /^Stopped by you/.test(message);
            const partial = await loadLastGptCapture();
            if (partial) setGptCapture(partial);
            onStateChange(await updateTalkAiTask(task.id, {
              status: stopped ? 'paused' : 'failed', progress: stopped ? Math.max(5, Math.min(90, 10 + roundsDone * 10)) : 0,
              lastMessage: `${roundsDone ? `Stopped after ${roundsDone} completed round(s). ` : ''}${message}`.slice(0, 1800),
            }));
            await addTalkAiEvent(`Task ${stopped ? 'stopped' : 'failed'}: ${task.title} — ${message}`, stopped ? 'info' : 'error');
            await applySchedules(await loadSchedules());
            setSchedulerInfo(await schedulerStatus());
            setGptStatus(message);
          } finally {
            setGptBusy(false);
          }
    }
  };

  const runWithGeminiLive = async (task: TalkAiTask) => {
    if (!state.enabled || state.paused) {
      Alert.alert('Talk AI is not ready', 'Talk AI को पहले On और Resume करें।');
      return;
    }
    setLiveBusy(true);
    try {
      await startTalkAiGeminiTask(task);
      Alert.alert('Gemini Live', `“${task.title}” Task Gemini Live session में शुरू हुआ। अब आप बोलकर निर्देश और control दे सकते हैं।`);
    } catch (error: any) {
      Alert.alert('Gemini Live start failed', error?.message || 'Voice session शुरू नहीं हो सका।');
    } finally {
      setLiveBusy(false);
    }
  };

  const runLiveControl = async (action: 'pause' | 'resume' | 'stop' | 'complete' | 'end') => {
    setLiveBusy(true);
    try {
      if (action === 'pause') await pauseTalkAiGeminiTask();
      else if (action === 'resume') await resumeTalkAiGeminiTask();
      else if (action === 'stop') await stopTalkAiGeminiTask();
      else if (action === 'complete') await completeTalkAiGeminiTask();
      else await stopTalkAiGeminiSession();
    } catch (error: any) {
      Alert.alert('Gemini Live', error?.message || 'Command पूरा नहीं हुआ।');
    } finally {
      setLiveSession(getTalkAiLiveStatus());
      setLiveBusy(false);
    }
  };

  const launchChatGpt = async () => {
    setGptBusy(true);
    setGptStatus('Opening ChatGPT and checking the foreground app…');
    try {
      await openChatGptApp();
      setGptStatus('ChatGPT is open. Return here to send a prompt or use the GPT app directly.');
    } catch (error: any) {
      setGptStatus(error?.message || 'Could not open ChatGPT.');
      Alert.alert('ChatGPT connection', error?.message || 'Could not open ChatGPT.');
    } finally { setGptBusy(false); }
  };

  const sendToChatGpt = async () => {
    if (!gptPrompt.trim()) { Alert.alert('Prompt needed', 'Enter instructions to send to ChatGPT.'); return; }
    setGptBusy(true);
    setGptStatus('Opening ChatGPT, sending the prompt and waiting for its reply…');
    try {
      const capture = await sendPromptAndCaptureGpt(gptPrompt);
      setGptCapture(capture);
      setGptStatus(`Complete reply captured from ${capture.pages} screen pages.`);
    } catch (error: any) {
      const partial = await loadLastGptCapture();
      if (partial) setGptCapture(partial);
      setGptStatus(error?.message || 'ChatGPT automation failed.');
      Alert.alert('ChatGPT automation', error?.message || 'Could not send or capture the reply.');
    } finally { setGptBusy(false); }
  };

  const Stat = ({ label, value, icon }: { label: string; value: string | number; icon: string }) => (
    <View style={styles.stat}>
      <Ionicons name={icon as any} size={18} color={colors.accent} />
      <Text style={styles.statValue}>{value}</Text>
      <Text style={styles.statLabel}>{label}</Text>
    </View>
  );

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <TouchableOpacity onPress={onClose} style={styles.iconBtn} accessibilityLabel="Close Talk AI dashboard">
          <Ionicons name="chevron-back" size={22} color={colors.text} />
        </TouchableOpacity>
        <View style={{ flex: 1 }}>
          <Text style={styles.heading}>Talk AI Mode</Text>
          <Text style={styles.subheading}>Project + scheduled task control</Text>
        </View>
        <View style={[styles.statusDot, { backgroundColor: state.enabled ? colors.ok : colors.textFaint }]} />
      </View>

      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <View style={styles.hero}>
          <View style={styles.heroTop}>
            <View style={{ flex: 1 }}>
              <Text style={styles.heroTitle}>{state.enabled ? (state.paused ? 'Talk AI is paused' : 'Talk AI is enabled') : 'Talk AI is off'}</Text>
              <Text style={styles.heroText}>
                {state.enabled
                  ? state.paused ? 'Tasks are saved. Resume when you are ready.' : 'Task tracking and ChatGPT App control are available when Android Action Mode is enabled.'
                  : 'Enable the mode to prepare project and scheduled task tracking.'}
              </Text>
            </View>
            <Ionicons name="git-network-outline" size={34} color={colors.accent} />
          </View>
          <TouchableOpacity style={[styles.primaryBtn, { backgroundColor: state.enabled ? colors.danger : colors.accent }]} onPress={toggleEnabled}>
            <Ionicons name={state.enabled ? 'power' : 'play'} size={17} color="#fff" />
            <Text style={styles.primaryBtnText}>{state.enabled ? 'Turn Talk AI Off' : 'Turn Talk AI On'}</Text>
          </TouchableOpacity>
          {state.enabled && (
            <TouchableOpacity style={styles.secondaryBtn} onPress={togglePause}>
              <Ionicons name={state.paused ? 'play' : 'pause'} size={16} color={colors.text} />
              <Text style={styles.secondaryBtnText}>{state.paused ? 'Resume mode' : 'Pause mode'}</Text>
            </TouchableOpacity>
          )}
        </View>

        <View style={styles.statsRow}>
          <Stat label="Active tasks" value={activeTasks.length} icon="layers-outline" />
          <Stat label="Completed" value={completed} icon="checkmark-done-outline" />
          <Stat label="Saved events" value={state.events.length} icon="time-outline" />
        </View>

        {schedulerInfo ? (
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>Scheduled Work status</Text>
            <Text style={styles.helper}>
              {schedulerInfo.alarms} alarm(s) registered · {schedulerInfo.exact ? 'Exact timing enabled' : 'Approximate timing (enable exact alarms in Android settings for better punctuality)'} · {schedulerInfo.notifications ? 'Notifications allowed' : 'Notifications disabled'}
            </Text>
          </View>
        ) : null}

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Gemini Live Task Session</Text>
          <Text style={styles.helper}>
            {liveSession.status.toUpperCase()} · {liveSession.message}
          </Text>
          {liveSession.taskId ? <Text style={styles.timestamp}>Active Task: {state.tasks.find(task => task.id === liveSession.taskId)?.title || liveSession.taskId}</Text> : null}
          {liveSession.status !== 'idle' && liveSession.status !== 'stopped' ? (
            <TouchableOpacity disabled={liveBusy} onPress={() => runLiveControl('end')} style={[styles.saveBtn, liveBusy && { opacity: 0.5 }]}>
              <Ionicons name="call-outline" size={17} color="#fff" />
              <Text style={styles.primaryBtnText}>End Talk AI Live link</Text>
            </TouchableOpacity>
          ) : (
            <Text style={styles.timestamp}>Start Gemini Live from a Task card below. The voice session stays connected after the reply until you end it.</Text>
          )}
          <Text style={styles.timestamp}>Voice controls: “pause task”, “resume task”, “stop task”. You can also use the buttons on the active Task card. If VoiceMode already owns Gemini Live, ending this link leaves that VoiceMode call running.</Text>
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Project file</Text>
          <Text style={styles.helper}>
            {projectFile
              ? `${projectFile.name} · ${projectFile.sent ? 'ChatGPT ko bhej di gayi' : 'agle run ke saath bheji jayegi'}`
              : 'Jis file par kaam karna hai use yahan upload karein.'}
          </Text>
          <TouchableOpacity disabled={gptBusy} onPress={uploadFile} style={styles.saveBtn}>
            <Text style={styles.primaryBtnText}>{projectFile ? 'Nayi file upload karein' : 'File upload karein'}</Text>
          </TouchableOpacity>
          {projectFile?.sent ? (
            <TouchableOpacity disabled={gptBusy} onPress={() => changeFile({ ...projectFile, sent: false })} style={styles.secondaryBtn}>
              <Text style={styles.secondaryBtnText}>Dobara bhejein (naye chat ke liye)</Text>
            </TouchableOpacity>
          ) : null}
          {projectFile ? (
            <TouchableOpacity disabled={gptBusy} onPress={() => changeFile(null)} style={styles.secondaryBtn}>
              <Text style={styles.secondaryBtnText}>File hatayein</Text>
            </TouchableOpacity>
          ) : null}
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>ChatGPT App connection</Text>
          <Text style={styles.helper}>Uses Android Accessibility to open ChatGPT, enter one prompt, wait for a stable reply, then read it while scrolling. Enable AmitAI Action Mode and Accessibility first. Keep ChatGPT signed in and open a normal chat.
          </Text>
          <TouchableOpacity disabled={gptBusy} onPress={launchChatGpt} style={[styles.secondaryBtn, gptBusy && { opacity: 0.6 }]}>
            {gptBusy ? <ActivityIndicator color={colors.text} /> : <Ionicons name="open-outline" size={17} color={colors.text} />}
            <Text style={styles.secondaryBtnText}>Open ChatGPT</Text>
          </TouchableOpacity>
          <TextInput value={gptPrompt} onChangeText={setGptPrompt} placeholder="Message to send to ChatGPT" placeholderTextColor={colors.textFaint} style={[styles.input, styles.multiline]} multiline textAlignVertical="top" maxLength={7000} />
          <TouchableOpacity disabled={gptBusy || !state.enabled || state.paused} onPress={sendToChatGpt} style={[styles.saveBtn, (gptBusy || !state.enabled || state.paused) && { opacity: 0.55 }]}>
            {gptBusy ? <ActivityIndicator color="#fff" /> : <Ionicons name="send" size={17} color="#fff" />}
            <Text style={styles.primaryBtnText}>Send to ChatGPT & capture full reply</Text>
          </TouchableOpacity>
          <Text style={styles.helper}>{gptStatus}</Text>
          {gptBusy ? (
            <TouchableOpacity onPress={() => { requestStopGptRun(); setGptStatus('Stopping after the current screen read…'); }} style={[styles.saveBtn, { backgroundColor: colors.danger }]}>
              <Ionicons name="stop-circle-outline" size={17} color="#fff" />
              <Text style={styles.primaryBtnText}>Stop ChatGPT run</Text>
            </TouchableOpacity>
          ) : null}
          {gptCapture ? (
            <View style={styles.gptCaptureCard}>
              <View style={styles.taskTop}>
                <Text style={styles.taskTitle}>Last GPT response</Text>
                <Text style={[styles.taskMeta, { color: gptCapture.complete ? colors.ok : colors.accent }]}>{gptCapture.complete ? 'COMPLETE' : 'PARTIAL'}</Text>
              </View>
              <Text style={styles.timestamp}>{new Date(gptCapture.capturedAt).toLocaleString()} · {gptCapture.pages} screen pages</Text>
              <ScrollView nestedScrollEnabled style={styles.gptResponseScroll}>
                <Text selectable style={styles.gptResponseText}>{gptCapture.text || 'No response text was captured.'}</Text>
              </ScrollView>
              {!!gptCapture.note && <Text style={styles.helper}>{gptCapture.note}</Text>}
            </View>
          ) : null}
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Add a task</Text>
          <Text style={styles.helper}>Project tasks start automatically after saving when Talk AI is enabled. AmitAI opens ChatGPT, reads each reply, records progress and decides the next instruction until finished or blocked. It does not execute unrelated device actions from GPT replies.</Text>
          <View style={styles.kindRow}>
            <TouchableOpacity onPress={() => setKind('project')} style={[styles.kindBtn, kind === 'project' && styles.kindBtnActive]}>
              <Ionicons name="code-slash-outline" size={16} color={kind === 'project' ? '#fff' : colors.textDim} />
              <Text style={[styles.kindText, kind === 'project' && styles.kindTextActive]}>Project work</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={() => setKind('scheduled')} style={[styles.kindBtn, kind === 'scheduled' && styles.kindBtnActive]}>
              <Ionicons name="calendar-outline" size={16} color={kind === 'scheduled' ? '#fff' : colors.textDim} />
              <Text style={[styles.kindText, kind === 'scheduled' && styles.kindTextActive]}>Scheduled</Text>
            </TouchableOpacity>
          </View>
          <TextInput value={title} onChangeText={setTitle} placeholder="Task title" placeholderTextColor={colors.textFaint} style={styles.input} maxLength={80} />
          <TextInput value={prompt} onChangeText={setPrompt} placeholder="What should AmitAI work on?" placeholderTextColor={colors.textFaint} style={[styles.input, styles.multiline]} multiline textAlignVertical="top" maxLength={2000} />
          {kind === 'scheduled' && (
            <TextInput value={scheduledWhen} onChangeText={setScheduledWhen} placeholder="Run at: YYYY-MM-DD HH:mm" placeholderTextColor={colors.textFaint} style={styles.input} autoCapitalize="none" />
          )}
          <TouchableOpacity disabled={saving} onPress={saveTask} style={[styles.saveBtn, saving && { opacity: 0.6 }]}>
            {saving ? <ActivityIndicator color="#fff" /> : <Ionicons name="add-circle-outline" size={18} color="#fff" />}
            <Text style={styles.primaryBtnText}>Save task</Text>
          </TouchableOpacity>
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Task queue</Text>
          {state.tasks.length === 0 ? (
            <View style={styles.empty}>
              <Ionicons name="file-tray-outline" size={30} color={colors.textFaint} />
              <Text style={styles.emptyTitle}>No tasks saved yet</Text>
              <Text style={styles.helper}>Create a project task or a scheduled task above.</Text>
            </View>
          ) : state.tasks.map(task => (
            <View key={task.id} style={styles.taskCard}>
              <View style={styles.taskTop}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.taskTitle}>{task.title}</Text>
                  <Text style={styles.taskMeta}>{task.kind === 'project' ? 'PROJECT' : 'SCHEDULED'} · {statusLabel(task.status)}</Text>
                </View>
                <Text style={styles.percent}>{task.progress}%</Text>
              </View>
              <View style={styles.progressTrack}><View style={[styles.progressFill, { width: `${task.progress}%` }]} /></View>
              <Text style={styles.taskPrompt} numberOfLines={3}>{task.prompt}</Text>
              {!!task.lastMessage && <Text selectable style={styles.helper}>{task.lastMessage}</Text>}
              {task.scheduledAt ? <Text style={styles.timestamp}>Planned for {dateLabel(task.scheduledAt)}</Text> : null}
              <Text style={styles.timestamp}>Created {dateLabel(task.createdAt)}</Text>
              {['queued', 'due', 'paused', 'failed'].includes(task.status) && liveSession.taskId !== task.id ? (
                <TouchableOpacity disabled={gptBusy || !state.enabled || state.paused} onPress={() => runTask(task)} style={[styles.saveBtn, (gptBusy || !state.enabled || state.paused) && { opacity: 0.5 }]}>
                  {gptBusy ? <ActivityIndicator color="#fff" /> : <Ionicons name="play-circle-outline" size={17} color="#fff" />}
                  <Text style={styles.primaryBtnText}>{task.status === 'due' ? 'Resume task with ChatGPT' : 'Review & run with ChatGPT'}</Text>
                </TouchableOpacity>
              ) : null}
              {['queued', 'due', 'paused', 'failed'].includes(task.status) && liveSession.taskId !== task.id ? (
                <TouchableOpacity disabled={liveBusy || !state.enabled || state.paused} onPress={() => runWithGeminiLive(task)} style={[styles.saveBtn, (liveBusy || !state.enabled || state.paused) && { opacity: 0.5 }]}>
                  {liveBusy ? <ActivityIndicator color="#fff" /> : <Ionicons name="mic-outline" size={17} color="#fff" />}
                  <Text style={styles.primaryBtnText}>Run / Resume with Gemini Live</Text>
                </TouchableOpacity>
              ) : null}
              {liveSession.taskId === task.id && task.status === 'running' ? (
                <View style={{ flexDirection: 'row', gap: space(2), flexWrap: 'wrap' }}>
                  {liveSession.awaitingReview ? (
                    <TouchableOpacity disabled={liveBusy} onPress={() => runLiveControl('complete')} style={[styles.saveBtn, { flex: 1 }, liveBusy && { opacity: 0.5 }]}>
                      <Ionicons name="checkmark-circle-outline" size={17} color="#fff" />
                      <Text style={styles.primaryBtnText}>Mark complete</Text>
                    </TouchableOpacity>
                  ) : (
                    <TouchableOpacity disabled={liveBusy} onPress={() => runLiveControl('pause')} style={[styles.saveBtn, { flex: 1 }, liveBusy && { opacity: 0.5 }]}>
                      <Ionicons name="pause-circle-outline" size={17} color="#fff" />
                      <Text style={styles.primaryBtnText}>Pause</Text>
                    </TouchableOpacity>
                  )}
                  <TouchableOpacity disabled={liveBusy} onPress={() => runLiveControl('stop')} style={[styles.saveBtn, { flex: 1, backgroundColor: colors.danger }, liveBusy && { opacity: 0.5 }]}>
                    <Ionicons name="stop-circle-outline" size={17} color="#fff" />
                    <Text style={styles.primaryBtnText}>Stop task</Text>
                  </TouchableOpacity>
                </View>
              ) : null}
              {liveSession.taskId === task.id && task.status === 'paused' ? (
                <View style={{ flexDirection: 'row', gap: space(2) }}>
                  <TouchableOpacity disabled={liveBusy} onPress={() => runLiveControl('resume')} style={[styles.saveBtn, { flex: 1 }, liveBusy && { opacity: 0.5 }]}>
                    <Ionicons name="play-circle-outline" size={17} color="#fff" />
                    <Text style={styles.primaryBtnText}>Resume</Text>
                  </TouchableOpacity>
                  <TouchableOpacity disabled={liveBusy} onPress={() => runLiveControl('stop')} style={[styles.saveBtn, { flex: 1, backgroundColor: colors.danger }, liveBusy && { opacity: 0.5 }]}>
                    <Ionicons name="stop-circle-outline" size={17} color="#fff" />
                    <Text style={styles.primaryBtnText}>Stop task</Text>
                  </TouchableOpacity>
                </View>
              ) : null}
            </View>
          ))}
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Activity</Text>
          {state.events.length === 0 ? <Text style={styles.helper}>No activity yet.</Text> : state.events.slice(0, 12).map(event => (
            <View key={event.id} style={styles.eventRow}>
              <Ionicons
                name={event.level === 'success' ? 'checkmark-circle' : event.level === 'error' ? 'alert-circle' : event.level === 'warning' ? 'warning' : 'information-circle'}
                size={16}
                color={event.level === 'success' ? colors.ok : event.level === 'error' ? colors.danger : colors.textDim}
              />
              <View style={{ flex: 1 }}>
                <Text style={styles.eventText}>{event.message}</Text>
                <Text style={styles.timestamp}>{dateLabel(event.at)}</Text>
              </View>
            </View>
          ))}
        </View>
      </ScrollView>
    </View>
  );
}

const createStyles = (c: ThemeColors) => StyleSheet.create({
  root: { flex: 1, backgroundColor: c.bg },
  header: { flexDirection: 'row', alignItems: 'center', gap: space(3), paddingHorizontal: space(4), paddingVertical: space(3), borderBottomWidth: 1, borderBottomColor: c.border },
  iconBtn: { width: 36, height: 36, borderRadius: radius.md, backgroundColor: c.bgRaised, alignItems: 'center', justifyContent: 'center' },
  heading: { color: c.text, fontSize: 18, fontWeight: '800' },
  subheading: { color: c.textFaint, fontSize: 11, marginTop: 2 },
  statusDot: { width: 10, height: 10, borderRadius: 5 },
  content: { padding: space(4), paddingBottom: space(10), gap: space(3) },
  hero: { backgroundColor: c.bgRaised, borderColor: c.border, borderWidth: 1, borderRadius: radius.lg, padding: space(4), gap: space(3) },
  heroTop: { flexDirection: 'row', alignItems: 'center', gap: space(3) },
  heroTitle: { color: c.text, fontSize: 18, fontWeight: '800' },
  heroText: { color: c.textDim, fontSize: 12, lineHeight: 18, marginTop: 5 },
  primaryBtn: { minHeight: 44, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: space(2), paddingHorizontal: space(3) },
  primaryBtnText: { color: '#fff', fontSize: 13, fontWeight: '800' },
  secondaryBtn: { minHeight: 40, borderRadius: radius.md, borderWidth: 1, borderColor: c.border, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space(2) },
  secondaryBtnText: { color: c.text, fontSize: 12, fontWeight: '700' },
  statsRow: { flexDirection: 'row', gap: space(2) },
  stat: { flex: 1, backgroundColor: c.bgRaised, borderWidth: 1, borderColor: c.border, borderRadius: radius.md, padding: space(3), alignItems: 'center', gap: 4 },
  statValue: { color: c.text, fontSize: 20, fontWeight: '800' },
  statLabel: { color: c.textFaint, fontSize: 10, textAlign: 'center' },
  section: { backgroundColor: c.bgRaised, borderWidth: 1, borderColor: c.border, borderRadius: radius.lg, padding: space(3), gap: space(2) },
  sectionTitle: { color: c.text, fontSize: 15, fontWeight: '800' },
  helper: { color: c.textFaint, fontSize: 11, lineHeight: 16 },
  kindRow: { flexDirection: 'row', gap: space(2) },
  kindBtn: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space(1), paddingVertical: space(2), borderRadius: radius.md, borderWidth: 1, borderColor: c.border },
  kindBtnActive: { backgroundColor: c.accent, borderColor: c.accent },
  kindText: { color: c.textDim, fontSize: 12, fontWeight: '700' },
  kindTextActive: { color: '#fff' },
  input: { color: c.text, backgroundColor: c.bgInput, borderWidth: 1, borderColor: c.border, borderRadius: radius.md, paddingHorizontal: space(3), paddingVertical: space(2.5), fontSize: 13 },
  multiline: { minHeight: 88, textAlignVertical: 'top' },
  saveBtn: { minHeight: 42, backgroundColor: c.accent, borderRadius: radius.md, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space(2) },
  empty: { alignItems: 'center', paddingVertical: space(4), gap: space(1) },
  emptyTitle: { color: c.text, fontSize: 13, fontWeight: '700' },
  taskCard: { borderWidth: 1, borderColor: c.border, borderRadius: radius.md, padding: space(3), gap: space(2), marginTop: space(1) },
  taskTop: { flexDirection: 'row', alignItems: 'center', gap: space(2) },
  taskTitle: { color: c.text, fontSize: 13, fontWeight: '800' },
  taskMeta: { color: c.accent, fontSize: 9, fontWeight: '800', marginTop: 3, letterSpacing: 0.6 },
  percent: { color: c.text, fontSize: 15, fontWeight: '800' },
  progressTrack: { height: 6, borderRadius: 3, backgroundColor: c.bgInput, overflow: 'hidden' },
  progressFill: { height: 6, backgroundColor: c.ok, borderRadius: 3 },
  taskPrompt: { color: c.textDim, fontSize: 12, lineHeight: 17 },
  timestamp: { color: c.textFaint, fontSize: 10 },
  eventRow: { flexDirection: 'row', alignItems: 'flex-start', gap: space(2), paddingVertical: space(1) },
  gptCaptureCard: { borderWidth: 1, borderColor: c.border, borderRadius: radius.md, padding: space(3), gap: space(2) },
  gptResponseScroll: { maxHeight: 320, backgroundColor: c.bgInput, borderRadius: radius.md, padding: space(2) },
  gptResponseText: { color: c.text, fontSize: 12, lineHeight: 18 },
  eventText: { color: c.text, fontSize: 12, lineHeight: 17 },
});
