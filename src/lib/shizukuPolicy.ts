/**
 * Which Shizuku commands need the owner's PIN.
 *
 * Rule from the owner: ask for the PIN ONLY for things that can hurt the
 * device (lose data, crash it, brick the UI, weaken security). Everything
 * else, reading info, opening apps, toggling Wi-Fi, stopping a normal app,
 * runs without a prompt.
 *
 *   safe     -> run now
 *   guarded  -> run only after the owner types the PIN on the screen
 *   blocked  -> never, even with the PIN (it would cut off AmitAI itself,
 *               Shizuku, SystemUI, or can brick the phone)
 *
 * Unknown sub-commands of a powerful binary are `guarded`; unknown binaries
 * are `blocked`. Fail closed.
 *
 * Pure TypeScript (no React Native) so it can be unit-tested anywhere.
 */

export type RiskTier = 'safe' | 'guarded' | 'blocked';
export type Risk = { tier: RiskTier; reason: string };

const safe = (reason = 'read-only or harmless'): Risk => ({ tier: 'safe', reason });
const guarded = (reason: string): Risk => ({ tier: 'guarded', reason });
const blocked = (reason: string): Risk => ({ tier: 'blocked', reason });

/** Packages whose removal / disabling would cut the phone or AmitAI off. */
export const PROTECTED_PACKAGES = new Set([
  'com.amit.ai',
  'android',
  'com.android.systemui',
  'com.android.phone',
  'com.android.settings',
  'com.android.shell',
  'com.android.providers.settings',
  'com.android.providers.contacts',
  'com.android.providers.telephony',
  'com.android.inputmethod.latin',
  'com.google.android.gms',
  'com.google.android.gsf',
  'com.android.vending',
  'moe.shizuku.privileged.api',
  'com.android.packageinstaller',
  'com.google.android.packageinstaller',
  'com.android.permissioncontroller',
  'com.google.android.permissioncontroller',
]);

export const isProtectedPackage = (pkg: string): boolean => PROTECTED_PACKAGES.has(pkg.trim());

const PACKAGE_RE = /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z0-9_]+)+$/;
export const isPackageName = (s: string): boolean => PACKAGE_RE.test(s);

/** `settings put system <key>` values that are harmless to change. */
const SAFE_SYSTEM_KEYS = new Set([
  'screen_brightness',
  'screen_brightness_mode',
  'screen_off_timeout',
  'font_scale',
  'haptic_feedback_enabled',
  'sound_effects_enabled',
  'accelerometer_rotation',
  'user_rotation',
  'volume_music',
  'volume_ring',
  'volume_alarm',
  'volume_notification',
]);

/** Settings that, if changed, can brick the phone or cut off Shizuku / AmitAI. */
const BLOCKED_SETTING_KEYS = new Set([
  'device_provisioned',
  'user_setup_complete',
  'adb_enabled',
  'adb_wifi_enabled',
  'development_settings_enabled',
  'enabled_accessibility_services',
  'accessibility_enabled',
  'default_input_method',
  'enabled_input_methods',
  'lockscreen.disabled',
  'airplane_mode_on', // use `svc` for radios; a raw flag leaves the phone half-off
]);

/** Where file commands may touch. Never the system, never app-private data. */
const FILE_ROOTS = ['/sdcard/', '/storage/emulated/0/', '/data/local/tmp/'];
const FILE_ROOT_EXACT = new Set(['/sdcard', '/sdcard/', '/storage/emulated/0', '/storage/emulated/0/', '/data/local/tmp', '/data/local/tmp/']);

const pathProblem = (p: string): string | null => {
  if (!p.startsWith('/')) return 'file paths must be absolute';
  if (p.includes('..') || p.includes('\0')) return 'path may not contain ..';
  if (FILE_ROOT_EXACT.has(p)) return 'refusing to touch a whole storage root';
  if (!FILE_ROOTS.some(r => p.startsWith(r))) return 'only /sdcard, /storage/emulated/0 and /data/local/tmp may be changed';
  return null;
};

const base = (s: string) => s.substring(s.lastIndexOf('/') + 1);

export function classifyCommand(argv: string[]): Risk {
  if (!Array.isArray(argv) || argv.length === 0) return blocked('empty command');
  const exe = base(argv[0]);
  const a = argv.slice(1);
  const sub = (a[0] ?? '').toLowerCase();

  switch (exe) {
    /* ---- always harmless ---- */
    case 'dumpsys':
    case 'getprop':
    case 'top':
    case 'ps':
    case 'df':
    case 'du':
    case 'uptime':
    case 'ls':
    case 'cat':
    case 'id':
    case 'input':
      return safe();

    case 'logcat':
      return a.some(x => /^-(c|f|G|r|n)$/.test(x) || x === '--clear') ? guarded('changes or clears the system log') : safe();

    case 'screencap': {
      const out = a.find(x => x.startsWith('/'));
      if (!out) return guarded('screencap must write to a file under /sdcard');
      return pathProblem(out) ? guarded('screencap target is outside /sdcard') : safe();
    }

    case 'ip':
      return ['addr', 'address', 'route', 'neigh', 'link'].includes(sub) && !a.some(x => ['set', 'add', 'del', 'delete', 'flush', 'replace', 'change'].includes(x.toLowerCase()))
        ? safe()
        : guarded('changes network configuration');

    /* ---- activity manager ---- */
    case 'am': {
      if (['start', 'start-activity', 'startservice', 'start-service', 'start-foreground-service'].includes(sub)) return safe();
      if (sub === 'force-stop') {
        const pkg = a[a.length - 1] ?? '';
        if (isProtectedPackage(pkg)) return blocked(`${pkg} is protected`);
        return safe('stops a normal app; it can restart');
      }
      if (['stack', 'task', 'get-current-user', 'get-config', 'display'].includes(sub)) return safe();
      if (sub === 'crash' || sub === 'hang' || sub === 'bug-report') return blocked('deliberately crashes or freezes the system');
      return guarded(`am ${sub || '?'} can disturb running apps`);
    }

    case 'monkey':
      // Only the "launch this app once" form is harmless.
      return a.includes('-p') && a[a.length - 1] === '1' && a.length <= 6 ? safe('launches an app') : guarded('monkey can flood the phone with random input');

    /* ---- package manager ---- */
    case 'pm': {
      if (['list', 'path', 'dump', 'resolve-activity', 'query-activities', 'get-install-location', 'get-max-users'].includes(sub)) return safe();
      const pkg = a.filter(x => !x.startsWith('-') && isPackageName(x)).pop() ?? '';
      if (['uninstall', 'clear', 'disable', 'disable-user', 'disable-until-used', 'hide', 'suspend', 'enable', 'unhide', 'unsuspend', 'revoke', 'grant', 'reset-permissions', 'install', 'install-create', 'install-write', 'install-commit', 'trim-caches', 'set-home-activity', 'set-installer'].includes(sub)) {
        if (pkg && isProtectedPackage(pkg) && !['enable', 'unhide', 'unsuspend', 'grant'].includes(sub)) return blocked(`${pkg} is protected`);
        if (['install', 'install-create', 'install-write', 'install-commit'].includes(sub)) return blocked('installing packages is not allowed from the assistant');
        if (['enable', 'unhide', 'unsuspend'].includes(sub)) return guarded('re-enables a package');
        return guarded(`pm ${sub} ${pkg}`.trim() + ' changes or removes an app');
      }
      return guarded(`pm ${sub || '?'} changes the app database`);
    }

    /* ---- settings ---- */
    case 'settings': {
      if (sub === 'get' || sub === 'list') return safe();
      if (sub === 'put' || sub === 'delete') {
        const ns = (a[1] ?? '').toLowerCase();
        const key = (a[2] ?? '').toLowerCase();
        if (BLOCKED_SETTING_KEYS.has(key)) return blocked(`setting “${key}” can brick the phone or cut off AmitAI / Shizuku`);
        if (ns === 'system' && SAFE_SYSTEM_KEYS.has(key)) return safe('harmless display / sound preference');
        return guarded(`changes the ${ns || 'system'} setting “${key}”`);
      }
      return guarded('changes system settings');
    }

    /* ---- window manager ---- */
    case 'wm': {
      if (!sub || ['size', 'density', 'overscan'].includes(sub)) {
        const arg = (a[1] ?? '').toLowerCase();
        if (!arg) return safe('reads the screen size');
        if (arg === 'reset') return safe('restores the default screen size');
        return guarded('a wrong screen size or density can make the phone unusable');
      }
      return guarded(`wm ${sub} can change the display`);
    }

    /* ---- service / cmd / appops / content ---- */
    case 'svc': {
      if (['wifi', 'data', 'bluetooth', 'nfc'].includes(sub) && ['enable', 'disable'].includes((a[1] ?? '').toLowerCase())) return safe('normal radio toggle');
      if (sub === 'power') {
        const what = (a[1] ?? '').toLowerCase();
        if (what === 'stayon') return safe();
        if (what === 'reboot') return a.length > 2 ? blocked('reboot into recovery / bootloader is not allowed') : guarded('reboots the phone');
        if (what === 'shutdown') return guarded('powers the phone off');
      }
      return guarded(`svc ${sub || '?'} changes a system service`);
    }

    case 'reboot':
      return a.length ? blocked('reboot into recovery / bootloader is not allowed') : guarded('reboots the phone');

    case 'cmd': {
      if (['statusbar', 'media_session', 'notification', 'battery', 'connectivity'].includes(sub) && !a.some(x => ['set', 'reset', 'disable', 'unplug'].includes(x.toLowerCase()))) return safe();
      if (sub === 'appops' && ['get', 'query-op'].includes((a[1] ?? '').toLowerCase())) return safe();
      if (sub === 'package' && ['list', 'path', 'dump', 'resolve-activity'].includes((a[1] ?? '').toLowerCase())) return safe();
      return guarded(`cmd ${sub || '?'} changes system behaviour`);
    }

    case 'appops':
      return ['get', 'query-op'].includes(sub) ? safe() : guarded('changes app permissions');

    case 'content':
      return sub === 'query' ? safe() : guarded('writes to a content provider (contacts, media, settings)');

    /* ---- files ---- */
    case 'rm':
    case 'mv':
    case 'cp': {
      const paths = a.filter(x => !x.startsWith('-'));
      if (!paths.length) return blocked('no path given');
      for (const p of paths) {
        const problem = pathProblem(p);
        if (problem) return blocked(problem);
      }
      return exe === 'cp' ? guarded('copies / overwrites files') : guarded(exe === 'rm' ? 'deletes files permanently' : 'moves or overwrites files');
    }

    default:
      return blocked(`${exe} is not an allowed command`);
  }
}

/** A short line for the PIN dialog. Built from the real command, never from the model's wording. */
export function describeCommand(argv: string[], reason: string): string {
  const line = argv.join(' ');
  return `${line.length > 140 ? `${line.slice(0, 137)}…` : line}\n\nWhy a PIN: ${reason}.`;
}
