import { loadSettings } from '../storage/store';
import { describe, loadSchedules, markScheduleRun } from './schedules';
import { makeExecutor } from './agentTools';
import { runAgent, isLocalEndpoint } from '../api/openai';
import { notify } from './native';
import { keysFor } from './keyPool';
import { warmGmail } from './gmail';
import { runMorningBrief } from './morningBrief';
import { recordScreenTime } from './screenTime';
import { runWeeklyReport } from './weeklyReport';
import { runRevisionDaily } from './revisionStore';
import { markTalkAiTaskDue } from './talkAi';
import { runWeeklyReflection } from './learning';
import { runDueWatchers } from './webWatchers';
import { backgroundVerdict, boostDueFactor, deviceProfile } from './deviceGate';
import { sovereignTick } from './sovereignTick';

/**
 * The headless half of a scheduled job.
 *
 * Triggered by ScheduleTaskService (Kotlin) → registered in index.js as
 * `AmitScheduleTask`. It runs the exact same agent loop as a typed message —
 * tools included, so "weather every morning" really does call get_weather — and
 * posts the answer as a notification.
 *
 * Failure policy: always record the outcome and always re-arm the next run.
 * A schedule that dies because one API call failed is worse than a notification
 * saying it failed.
 */
export default async function scheduleTask(data: {
  id: string;
  title?: string;
  prompt?: string;
}): Promise<void> {
  const id = data?.id;
  if (!id) return;

  // ChatGPT app automation requires a visible foreground UI. In the background,
  // mark the Talk AI task due and notify the user to resume it in AmitAI.
  if (id.startsWith('talkai_')) {
    const task = await markTalkAiTaskDue(id);
    if (task) {
      await notify(`⏰ ${task.title}`, 'Scheduled task is due. Open AmitAI → Talk AI and tap “Resume task with ChatGPT”.', task.id);
    }
    return;
  }

  const list = await loadSchedules();
  const schedule = list.find(s => s.id === id);
  const title = schedule?.title || data.title || 'प्रथम कार्य';
  const prompt = schedule?.prompt || data.prompt || '';
  if (!prompt) return;

  const settings = await loadSettings();

  // Built-in job: the morning current-affairs brief has its own pipeline
  // (fetch → sort by GS1–4 → Drive note + Telegram), not a free-form agent run.
  if (schedule?.kind === 'brief') {
    try {
      const r = await runMorningBrief(settings);
      await markScheduleRun(id, { text: r.summary, error: r.ok ? undefined : r.summary });
      await notify(`📰 ${title}`, r.summary, id);
    } catch (e: any) {
      const msg = e?.message || 'ब्रीफ नहीं बन पाया';
      try {
        await markScheduleRun(id, { error: msg });
      } catch {
        /* storage trouble must not swallow the notification */
      }
      await notify(`📰 ${title}`, `ब्रीफ विफल: ${msg}`, id);
    }
    return;
  }

  // Website change watchers: hash check of every due site; alerts (notification + Telegram) are sent inside.
  if (schedule?.kind === 'watchers') {
    try {
      // Module 6: LANE_BACKGROUND waits on a weak battery / low RAM / busy app; charging + idle lets watchers run a little early.
      const v = backgroundVerdict(await deviceProfile());
      if (!v.run) { await markScheduleRun(id, { text: `Paused: ${v.reason}` }); return; }
      const r = await runDueWatchers(settings, { dueFactor: boostDueFactor(v) });
      await markScheduleRun(id, { text: r.summary });
    } catch (e: any) {
      await markScheduleRun(id, { error: e?.message || 'watcher check failed' }).catch(() => {});
    }
    return;
  }

  // Module 6 tick: Telegram relay, predictive pre-fetch, device-aware watchers.
  if (schedule?.kind === 'sovereign') {
    try {
      const r = await sovereignTick(settings);
      await markScheduleRun(id, { text: `relay: ${r.relay}; background: ${r.background}; prefetched ${r.prefetched}` });
    } catch (e: any) {
      await markScheduleRun(id, { error: e?.message || 'sovereign tick failed' }).catch(() => {});
    }
    return;
  }

  // Weekly learning reflection uses only explicit corrections saved on-device.
  if (schedule?.kind === 'learning') {
    try {
      const result = await runWeeklyReflection();
      const summary = result.created
        ? `Updated My Rules with ${result.created} recent correction${result.created === 1 ? '' : 's'}.`
        : 'No new corrections to turn into rules this week.';
      await markScheduleRun(id, { text: summary });
      if (result.created) await notify(`🧠 ${title}`, summary, id);
    } catch (e: any) {
      const msg = e?.message || 'Reflection could not be completed.';
      await markScheduleRun(id, { error: msg }).catch(() => {});
      await notify(`🧠 ${title}`, msg, id);
    }
    return;
  }

  // Daily revision: create any missing Tasks/Calendar entries and say what is due today.
  if (schedule?.kind === 'revision') {
    try {
      const r = await runRevisionDaily(settings);
      await markScheduleRun(id, { text: r.summary });
      await notify(`🔁 ${title}`, r.summary, id);
    } catch (e: any) {
      const msg = e?.message || 'काम पूरा नहीं हो पाया';
      try {
        await markScheduleRun(id, { error: msg });
      } catch {
        /* keep going */
      }
      await notify(`🔁 ${title}`, `विफल: ${msg}`, id);
    }
    return;
  }

  // Study tracker jobs: no model needed, so they also run without an API key.
  if (schedule?.kind === 'screentime' || schedule?.kind === 'weekly') {
    const icon = schedule.kind === 'weekly' ? '📊' : '📱';
    try {
      const r = schedule.kind === 'weekly' ? await runWeeklyReport(settings) : await recordScreenTime();
      await markScheduleRun(id, { text: r.summary, error: r.ok ? undefined : r.summary });
      await notify(`${icon} ${title}`, r.summary, id);
    } catch (e: any) {
      const msg = e?.message || 'काम पूरा नहीं हो पाया';
      try {
        await markScheduleRun(id, { error: msg });
      } catch {
        /* storage trouble must not swallow the notification */
      }
      await notify(`${icon} ${title}`, `विफल: ${msg}`, id);
    }
    return;
  }

  const needsKey = !settings.apiKey && !settings.baseUrl.includes('11434');
  if (needsKey) {
    await markScheduleRun(id, { error: 'No API key — open प्रथम → Settings.' });
    await notify(`⏰ ${title}`, 'प्रथम has no API key, so this job could not run.', id);
    return;
  }

  await warmGmail(); // so the Gmail tools are advertised in a background run
  const exec = makeExecutor(settings);
  const local = isLocalEndpoint(settings.baseUrl);
  const userText = [
    `[Scheduled task — ${schedule ? describe(schedule) : 'one-off'}]`,
    `Local time on the phone: ${new Date().toString()}.`,
    prompt,
  ].join('\n');

  let answer = '';
  let failure = '';

  await new Promise<void>(resolve => {
    runAgent(
      {
        baseUrl: settings.baseUrl,
        apiKey: settings.apiKey,
        apiKeys: keysFor(settings),
        model: settings.model,
        messages: [
          {
            id: `schedule-${id}`,
            role: 'user',
            content: userText,
            createdAt: Date.now(),
          },
        ],
        systemPrompt: settings.systemPrompt,
        temperature: settings.temperature,
        maxTokens: settings.maxTokens,
        stream: false,
        reasoningEffort: settings.reasoningEffort,
        tools: local ? undefined : exec.tools,
        maxRounds: local ? 1 : 3,
        execute: exec.execute,
      },
      {
        onDelta: t => {
          answer += t;
        },
        onDone: text => {
          answer = text || answer;
          resolve();
        },
        onError: err => {
          failure = err?.message || 'The request failed.';
          resolve();
        },
      },
    );
  });

  const body = failure
    ? `The job failed: ${failure}`
    : answer.trim() || 'The job finished without a reply.';

  try {
    await markScheduleRun(id, { text: failure ? undefined : answer, error: failure || undefined });
  } catch {
    /* storage trouble must not swallow the notification below */
  }
  await notify(`⏰ ${title}`, body, id);
}
