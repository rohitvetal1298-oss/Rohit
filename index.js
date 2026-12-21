/**
 * @format
 */

import './src/lib/polyfills'; // must be first: globals the Telegram library needs
import { Alert, AppRegistry } from 'react-native';
import App from './App';
import scheduleTask from './src/lib/scheduleTask';
import callKeepAlive from './src/lib/callKeepAlive';
import researchTask from './src/lib/researchKeepAlive';
import { loadSettings } from './src/storage/store';
import { autoResumeOnBoot, startMissionIntake } from './src/lib/missionRuntime';
import { bootSovereign } from './src/lib/sovereignTick';
import { name as appName } from './app.json';

// Show the real error instead of silently closing the app (release builds).
ErrorUtils.setGlobalHandler(e => {
  try {
    Alert.alert('Error', String((e && e.message) || e));
  } catch {}
});

AppRegistry.registerComponent(appName, () => App);

/**
 * Runs a scheduled prompt with the app closed (AlarmManager → HeadlessJsTaskService).
 * Must be registered at module scope, before React starts, or the native side
 * has nothing to invoke.
 */
AppRegistry.registerHeadlessTask('AmitScheduleTask', () => scheduleTask);

/** Pending for the length of a voice call: keeps JS timers running in the background. */
AppRegistry.registerHeadlessTask('AmitCallKeepAlive', () => callKeepAlive);

/** Pending while a reply is being researched. */
AppRegistry.registerHeadlessTask('AmitResearch', () => researchTask);

/** Sovereign missions: share / notification events (opt-in) join the same queue, and a mission killed by low memory resumes. */
startMissionIntake(loadSettings);
autoResumeOnBoot(loadSettings);

/** Module 6: Telegram relay + predictive pre-fetch + device-aware background work (no UI). */
bootSovereign(loadSettings);
