import { NativeModules, DeviceEventEmitter } from 'react-native';

/**
 * Action Mode bridge (Kotlin: AmitAutomationModule).
 *
 * Same conventions as the other bridges in src/lib/native.ts and
 * src/lib/assistant.ts: the module is looked up once, every call is guarded,
 * and a build without it simply reports `hasAutomation === false`. Nothing here
 * throws because a native module is missing — the UI hides instead.
 *
 * Native answers in one envelope:
 *
 *   { status, ok, action, message, error_code, changed, duration_ms, at, data }
 *
 * `status` is the contract. Only `success` means Android confirmed the action;
 * `failed` means it was refused or nothing changed; `blocked` means a safety
 * rule (or a missing permission) stopped it before anything was touched.
 */
const A: any = NativeModules.AmitAutomation;

export const hasAutomation = !!A;

export type AutomationStatusName =
  | 'success'
  | 'failed'
  | 'timeout'
  | 'cancelled'
  | 'blocked'
  | 'needs_confirmation';

export type AutomationEnvelope<T = any> = {
  status: AutomationStatusName;
  ok: boolean;
  action: string;
  message: string;
  error_code: string | null;
  changed: boolean | null;
  duration_ms: number;
  at: number;
  data: T;
};

export type AutomationScreen = {
  package: string;
  app: string;
  digest: string;
  node_count: number;
  clickable_count: number;
  editable_count: number;
  sensitive: string | null;
  captured_at: number;
  window_title: string;
};

export type AutomationHistoryEntry = {
  at: number;
  action: string;
  status: AutomationStatusName;
  message: string;
  app: string;
  duration_ms: number;
};

export type AutomationStatus = {
  action_mode: boolean;
  service_connected: boolean;
  permission_enabled: boolean;
  notification_allowed?: boolean;
  foreground_service?: boolean;
  session_active: boolean;
  status:
    | 'idle'
    | 'running'
    | 'awaiting_confirmation'
    | 'stopped'
    | 'blocked'
    | 'no_permission';
  package: string;
  app: string;
  action: string;
  completed: number;
  failed: number;
  steps: number;
  max_steps: number;
  progress: number;
  blocked_reason: string;
  pending_confirm_id: string | null;
  pending_confirm_text: string;
  screen: AutomationScreen | null;
  idle_ms?: number;
  history?: AutomationHistoryEntry[];
  hint?: string;
};

export type AutomationPermission = {
  enabled: boolean;
  connected: boolean;
  action_mode: boolean;
  notifications: boolean;
};

export type AutomationConfirmRequest = {
  id: string;
  description: string;
  timeout_ms: number;
};

/* -------------------------------- helpers -------------------------------- */

const EMPTY: AutomationEnvelope = {
  status: 'failed',
  ok: false,
  action: 'unknown',
  message: 'Action Mode is not available in this build.',
  error_code: 'not_available',
  changed: null,
  duration_ms: 0,
  at: Date.now(),
  data: {},
};

/** Native returns a JSON string; a parse failure must not look like success. */
function parse(raw: any, action = 'unknown'): AutomationEnvelope {
  if (typeof raw !== 'string' || !raw) {
    return { ...EMPTY, action };
  }
  try {
    const j = JSON.parse(raw);
    return {
      status: j?.status ?? 'failed',
      ok: !!j?.ok,
      action: j?.action ?? action,
      message: String(j?.message ?? ''),
      error_code: j?.error_code ?? null,
      changed: typeof j?.changed === 'boolean' ? j.changed : null,
      duration_ms: Number(j?.duration_ms ?? 0),
      at: Number(j?.at ?? Date.now()),
      data: j?.data ?? {},
    };
  } catch {
    return { ...EMPTY, action, message: 'The native reply could not be read.' };
  }
}

async function call(action: string, fn: string, ...args: any[]): Promise<AutomationEnvelope> {
  if (!A?.[fn]) return { ...EMPTY, action };
  try {
    return parse(await A[fn](...args), action);
  } catch (e: any) {
    return {
      ...EMPTY,
      action,
      message: e?.message ?? `${fn} failed`,
      error_code: 'bridge_error',
    };
  }
}

/* --------------------------------- status -------------------------------- */

export const getAutomationStatus = async (): Promise<AutomationStatus | null> => {
  if (!A?.status) return null;
  try {
    const r = await call('get_automation_status', 'status');
    return (r.data ?? null) as AutomationStatus | null;
  } catch {
    return null;
  }
};

export const getAutomationPermission = async (): Promise<AutomationPermission | null> => {
  if (!A?.permission) return null;
  try {
    return (await A.permission()) as AutomationPermission;
  } catch {
    return null;
  }
};

export async function setActionMode(enabled: boolean): Promise<AutomationStatus | null> {
  if (!A?.setActionMode) return null;
  try {
    const r = await call('set_action_mode', 'setActionMode', enabled);
    return (r.data ?? null) as AutomationStatus | null;
  } catch {
    return null;
  }
}

export const beginSession = () => call('begin_session', 'beginSession');
export const endSession = () => call('end_session', 'endSession');
export const stopAutomation = () => call('stop_automation', 'stop');

export async function confirmAction(id: string, approved: boolean): Promise<boolean> {
  if (!A?.confirm) return false;
  try {
    const r = await A.confirm(id, approved);
    return !!r?.ok;
  } catch {
    return false;
  }
}

export const openAccessibilitySettings = async () => {
  try {
    return !!(await A?.openAccessibilitySettings?.());
  } catch {
    return false;
  }
};

export const openAutomationNotificationSettings = async () => {
  try {
    return !!(await A?.openNotificationSettings?.());
  } catch {
    return false;
  }
};

/* ------------------------------- history --------------------------------- */

export async function automationHistory(): Promise<AutomationHistoryEntry[]> {
  if (!A?.history) return [];
  try {
    const raw = await A.history();
    const list = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export async function clearAutomationHistory(): Promise<AutomationHistoryEntry[]> {
  if (!A?.clearHistory) return [];
  try {
    const raw = await A.clearHistory();
    const list = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

/* --------------------------------- tools --------------------------------- */

export const openApp = (packageName: string, uri?: string) =>
  call('open_app', 'openApp', packageName, uri ?? null);
export const openUrl = (url: string, packageName?: string) =>
  call('open_url', 'openUrl', url, packageName ?? null);
/** Keep tapping harmless buttons (e.g. YouTube "Skip ads") in an app, with no model involved. */
export const watchAndTap = (packageName: string | undefined, labels: string[], durationSec: number, maxTaps: number) =>
  call('watch_and_tap', 'watchAndTap', packageName ?? null, JSON.stringify(labels), durationSec, maxTaps);
/** Zero-AI playbooks (Module 4): record tap_index flows, replay with no model call, repair one drifted step. */
export const playbookRecord = (flow: string, start: boolean) => call('playbook_record', 'playbookRecord', flow, start);
export const playbookReplay = (flow: string, fromStep = 0) => call('playbook_replay', 'playbookReplay', flow, fromStep);
export const playbookHeal = (flow: string, stepIndex: number, markIndex: number) =>
  call('playbook_heal', 'playbookHeal', flow, stepIndex, markIndex);
export const playbookList = () => call('playbook_list', 'playbookList');
export const stopWatch = () => call('stop_watch', 'stopWatch');
export const watchStatus = () => call('watch_status', 'watchStatus');

/* ---------------------- visual navigation teach mode --------------------- */
export const startVisualTeachMode = () => call('start_visual_teach_mode', 'startVisualTeachMode');
export const stopVisualTeachMode = () => call('stop_visual_teach_mode', 'stopVisualTeachMode');
export const captureVisualScreen = (screenName: string, parentScreenId?: string, enteredBy?: string) =>
  call('capture_visual_screen', 'captureVisualScreen', screenName, parentScreenId ?? null, enteredBy ?? null);
export const getVisualNavigationTree = (packageName?: string) =>
  call('get_visual_navigation_tree', 'getVisualNavigationTree', packageName ?? null);
export const deleteVisualNavigationTree = (packageName: string) =>
  call('delete_visual_navigation_tree', 'deleteVisualNavigationTree', packageName);
export const foregroundApp = () => call('get_foreground_app', 'foregroundApp');
export const listInstalledApps = (query?: string) =>
  call('list_installed_apps', 'listInstalledApps', query ?? null);
export const screenContent = (limit = 80) =>
  call('get_screen_content', 'screenContent', limit);
/** Full-length visible text of the ChatGPT app (native refuses any other app). */
export const screenText = () => call('get_screen_text', 'screenText');
export const findElement = (text?: string, contentDescription?: string) =>
  call('find_element', 'findElement', text ?? null, contentDescription ?? null);
export const clickableElements = (limit = 40) =>
  call('get_clickable_elements', 'clickableElements', limit);
export const tapElement = (text?: string, contentDescription?: string) =>
  call('tap_element', 'tapElement', text ?? null, contentDescription ?? null);
export const typeText = (text: string, submit = false) =>
  call('type_text', 'typeText', text, submit);
export const scrollScreen = (direction: 'up' | 'down' | 'left' | 'right') =>
  call('scroll_screen', 'scrollScreen', direction);
export const pressBack = () => call('press_back', 'pressBack');
export const listInputFields = () => call('list_input_fields', 'listInputFields');
export const fillFields = (entries: Array<{ index: number; text: string }>) =>
  call('fill_fields', 'fillFields', JSON.stringify(entries));
/** Number the tappable elements on screen (get_screen_marks). */
export const screenMarks = (limit = 60) => call('get_screen_marks', 'screenMarks', limit);
/** Tap element `index` of the last numbered list; native re-finds it on the live screen first. */
export const tapIndex = (index: number, longPress = false) =>
  call('tap_index', 'tapIndex', index, longPress);
/** Smart settle wait on/off. Off = the old waitForIdle everywhere (fallback). Never throws. */
export async function setSmartSettle(enabled: boolean): Promise<boolean> {
  if (!A?.setSmartSettle) return false;
  try {
    await A.setSmartSettle(enabled);
    return true;
  } catch {
    return false;
  }
}
export const tapAt = (x: number, y: number, longPress = false) =>
  call('tap_at', 'tapAt', Math.round(x), Math.round(y), longPress);
export const systemButton = (which: 'home' | 'recents' | 'notifications' | 'quick_settings') =>
  call('system_button', 'systemButton', which);
export const requestUserConfirmation = (description: string, timeoutMs = 90000) =>
  call('request_user_confirmation', 'requestUserConfirmation', description, timeoutMs);

/* ------------------------- Skydive: eyes and pen -------------------------- */

export type ScreenFrame = {
  base64: string;
  mime: 'image/jpeg';
  /** size of the JPEG the model sees */
  width: number;
  height: number;
  /** real screen size in pixels (what tap_at needs) */
  screen_width: number;
  screen_height: number;
  hash: string;
  unchanged: boolean;
  /** Only on a marked capture: the numbered list drawn on the picture. */
  marks?: any;
};

export type ScreenCaptureResult = {
  ok: boolean;
  error_code: string | null;
  message: string;
  data: Partial<ScreenFrame>;
};

export type ScreenVisionInfo = {
  supported: boolean;
  connected: boolean;
  capability: boolean;
  action_mode: boolean;
};

export type AnnotationMark = {
  l: number;
  t: number;
  r?: number;
  b?: number;
  label?: string;
  kind?: 'box' | 'point';
};

const NO_FRAME: ScreenCaptureResult = {
  ok: false,
  error_code: 'not_available',
  message: 'Screen vision is not available in this build.',
  data: {},
};

/** One JPEG of the screen. Never throws; failures come back as ok:false + error_code. */
export async function captureScreen(
  maxEdge = 1024,
  quality = 55,
  lastHash?: string,
): Promise<ScreenCaptureResult> {
  if (!A?.captureScreen) return NO_FRAME;
  try {
    const raw = await A.captureScreen(maxEdge, quality, lastHash ?? null);
    const j = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return {
      ok: !!j?.ok,
      error_code: j?.error_code ?? null,
      message: String(j?.message ?? ''),
      data: j?.data ?? {},
    };
  } catch (e: any) {
    return { ...NO_FRAME, error_code: 'bridge_error', message: e?.message ?? 'captureScreen failed' };
  }
}

/**
 * One JPEG with the tappable elements numbered on it (data.marks has the same list).
 * An older native build without it falls back to the plain picture (no numbers).
 */
export async function captureMarkedScreen(maxEdge = 1024, quality = 60): Promise<ScreenCaptureResult> {
  if (!A?.captureMarkedScreen) return captureScreen(maxEdge, quality);
  try {
    const raw = await A.captureMarkedScreen(maxEdge, quality);
    const j = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return {
      ok: !!j?.ok,
      error_code: j?.error_code ?? null,
      message: String(j?.message ?? ''),
      data: j?.data ?? {},
    };
  } catch (e: any) {
    return { ...NO_FRAME, error_code: 'bridge_error', message: e?.message ?? 'captureMarkedScreen failed' };
  }
}

export async function getScreenVisionInfo(): Promise<ScreenVisionInfo | null> {
  if (!A?.screenVisionInfo) return null;
  try {
    return (await A.screenVisionInfo()) as ScreenVisionInfo;
  } catch {
    return null;
  }
}

export const annotateScreen = (marks: AnnotationMark[], durationMs = 4000) =>
  call('annotate_screen', 'annotate', JSON.stringify(marks), durationMs);
export const clearAnnotations = () => call('clear_annotations', 'clearAnnotations');

/* -------------------------------- events --------------------------------- */

const listen = (name: string, cb: (payload: any) => void) => {
  const sub = DeviceEventEmitter.addListener(name, (e: any) => {
    // AssistantBus puts the payload in `json`; older builds may send the map
    // itself, so both shapes are accepted.
    let payload: any = e;
    if (typeof e?.json === 'string') {
      try {
        payload = JSON.parse(e.json);
      } catch {
        payload = null;
      }
    }
    if (payload) cb(payload);
  });
  // Every subscription returns its remover: a screen that unmounts must not be
  // updated by an event that arrives afterwards.
  return () => sub.remove();
};

export const onAutomationState = (cb: (s: AutomationStatus) => void) =>
  listen('AmitAutomationState', cb);

export const onAutomationEvent = (cb: (r: AutomationEnvelope) => void) =>
  listen('AmitAutomationEvent', cb);

export const onAutomationScreen = (cb: (s: AutomationScreen) => void) =>
  listen('AmitAutomationScreen', cb);

export const onAutomationConfirm = (cb: (c: AutomationConfirmRequest) => void) =>
  listen('AmitAutomationConfirm', cb);

export const onAutomationError = (cb: (e: { code: string; message: string }) => void) =>
  listen('AmitAutomationError', cb);
