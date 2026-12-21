import { NativeModules, Platform } from 'react-native';

export type ShizukuStatus = {
  installed: boolean;
  binderAlive: boolean;
  permissionGranted: boolean;
  ready: boolean;
  engine: 'shizuku';
};

export type ShizukuCommandResult = {
  output: string;
  error: string;
  exitCode: number;
  success: boolean;
  timedOut: boolean;
  command: string[];
};

export type ScreenReaderItem = {
  text: string;
  viewId?: string | null;
  className?: string | null;
  clickable: boolean;
  left: number;
  top: number;
  right: number;
  bottom: number;
  depth: number;
};

export type ScreenReaderResult = {
  task: 'ReadScreen' | 'FindText';
  query?: string | null;
  items: ScreenReaderItem[];
  count: number;
};

export type HybridFindAndTapResult = {
  success: boolean;
  query: string;
  matchedText: string;
  x: number;
  y: number;
  execution: 'shizuku_input_tap';
  accessibilityRestored: boolean;
  exitCode: number;
};

export type AmitAccessibilityState = {
  globalEnabled: boolean;
  amitServiceEnabled: boolean;
  changed: boolean;
  enabledServices: string[];
  component: string;
};

type ShizukuNativeModule = {
  getStatus: () => Promise<ShizukuStatus>;
  requestPermission: () => Promise<ShizukuStatus>;
  runCommand: (argv: string[], timeoutMs?: number) => Promise<ShizukuCommandResult>;
  tap: (x: number, y: number) => Promise<ShizukuCommandResult>;
  swipe: (x1: number, y1: number, x2: number, y2: number, durationMs?: number) => Promise<ShizukuCommandResult>;
  keyEvent: (keyCode: number) => Promise<ShizukuCommandResult>;
  launchApp: (packageName: string) => Promise<ShizukuCommandResult>;
  forceStop: (packageName: string) => Promise<ShizukuCommandResult>;
  typeText: (text: string) => Promise<ShizukuCommandResult>;
  getAmitAccessibilityState: () => Promise<AmitAccessibilityState>;
  enableAmitAccessibility: () => Promise<AmitAccessibilityState>;
  disableAmitAccessibility: () => Promise<AmitAccessibilityState>;
  readScreen: () => Promise<ScreenReaderResult>;
  findText: (query: string) => Promise<ScreenReaderResult>;
  findAndTap: (query: string) => Promise<HybridFindAndTapResult>;
};

const native = NativeModules.AmitShizuku as ShizukuNativeModule | undefined;

function requireAndroidNative(): ShizukuNativeModule {
  if (Platform.OS !== 'android' || !native) {
    throw new Error('Shizuku automation is available only in the Android app.');
  }
  return native;
}

/** Read Shizuku state without prompting the user or changing system settings. */
export async function getShizukuStatus(): Promise<ShizukuStatus> {
  if (Platform.OS !== 'android' || !native?.getStatus) {
    return { installed: false, binderAlive: false, permissionGranted: false, ready: false, engine: 'shizuku' };
  }
  return native.getStatus();
}

/** Explicitly request Shizuku permission after the user chooses to enable it. */
export async function requestShizukuPermission(): Promise<ShizukuStatus> {
  return requireAndroidNative().requestPermission();
}

/** Execute an allowlisted Android command as argv (never as an interpolated shell string). */
export async function executeShizukuCommand(argv: string[], timeoutMs = 8_000): Promise<ShizukuCommandResult> {
  if (!Array.isArray(argv) || argv.length === 0 || argv.some((part) => typeof part !== 'string')) {
    throw new Error('Shizuku command must be a non-empty string argument array.');
  }
  return requireAndroidNative().runCommand(argv, timeoutMs);
}

export async function shizukuTap(x: number, y: number): Promise<ShizukuCommandResult> {
  return requireAndroidNative().tap(x, y);
}

export async function shizukuSwipe(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  durationMs = 300,
): Promise<ShizukuCommandResult> {
  return requireAndroidNative().swipe(x1, y1, x2, y2, durationMs);
}

export async function shizukuKeyEvent(keyCode: number): Promise<ShizukuCommandResult> {
  return requireAndroidNative().keyEvent(keyCode);
}

export async function shizukuLaunchApp(packageName: string): Promise<ShizukuCommandResult> {
  return requireAndroidNative().launchApp(packageName);
}

export async function shizukuForceStop(packageName: string): Promise<ShizukuCommandResult> {
  return requireAndroidNative().forceStop(packageName);
}

export async function shizukuTypeText(text: string): Promise<ShizukuCommandResult> {
  return requireAndroidNative().typeText(text);
}

/** Read Accessibility state without changing any enabled service. */
export async function getAmitAccessibilityState(): Promise<AmitAccessibilityState> {
  return requireAndroidNative().getAmitAccessibilityState();
}

/** Enable only AmitAI's Accessibility component, preserving all other services. */
export async function enableAmitAccessibility(): Promise<AmitAccessibilityState> {
  return requireAndroidNative().enableAmitAccessibility();
}

/** Disable only AmitAI's component; Android's global switch is turned off only when the list is empty. */
export async function disableAmitAccessibility(): Promise<AmitAccessibilityState> {
  return requireAndroidNative().disableAmitAccessibility();
}

/** Temporarily enables the dedicated read-only service for one screen snapshot. */
export async function readScreenOnDemand(): Promise<ScreenReaderResult> {
  return requireAndroidNative().readScreen();
}

/** Temporarily enables the dedicated read-only service and returns visible text matches. */
export async function findScreenText(query: string): Promise<ScreenReaderResult> {
  if (!query.trim() || query.length > 200) throw new Error('Search text must contain 1–200 characters.');
  return requireAndroidNative().findText(query);
}

/** Find a visible clickable text target using temporary Accessibility, then tap it through Shizuku. */
export async function hybridFindAndTap(query: string): Promise<HybridFindAndTapResult> {
  if (!query.trim() || query.length > 200) throw new Error('Search text must contain 1–200 characters.');
  return requireAndroidNative().findAndTap(query);
}
