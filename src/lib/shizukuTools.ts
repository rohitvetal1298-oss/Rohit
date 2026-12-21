import { AppState, NativeModules, Platform } from 'react-native';
import type { ExecuteResult, ToolDef } from '../api/openai';
import type { Settings } from '../types';
import { executeShizukuCommand, getShizukuStatus, shizukuLaunchApp, ShizukuCommandResult } from './shizuku';
import { parseBattery, parseCpuInfo, parseCrashLog, parseDf, parseMemInfo } from './shizukuCore';
import { classifyCommand, describeCommand, isPackageName } from './shizukuPolicy';
import { requireSystemPin } from './systemGate';

/**
 * Shizuku system tools: what only the ADB-level shell can see or do.
 *
 * Every command goes through ONE door (`runCommand`):
 *   classifyCommand -> blocked: refused | guarded: owner's PIN on screen | safe: runs.
 * The PIN is typed on the phone and checked in code (systemGate.ts); the model
 * never hears it and cannot approve it. Harmless work never asks.
 */

export const SHIZUKU_TOOL_DEFS: ToolDef[] = [
  {
    type: 'function',
    function: {
      name: 'get_cpu_usage',
      description:
        'Which apps / background processes use the most CPU right now (Android system stats through Shizuku). ALWAYS call this for: "background me kaun si app CPU kha rahi hai", "phone slow / garam kyu hai", "which app is using CPU". Never say you cannot.',
      parameters: { type: 'object', properties: { limit: { type: 'number', description: 'Top N processes (1-15, default 8).' } }, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_memory_usage',
      description: 'RAM total / free / used and which apps hold the most RAM. Use for "RAM kaun kha raha hai", "phone hang kyu ho raha hai".',
      parameters: { type: 'object', properties: { limit: { type: 'number', description: 'Top N apps (1-15, default 8).' } }, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_device_health',
      description: 'Battery level, temperature, charging and health, plus free storage. Use for "phone garam kyu hai", "battery kaisi hai", "storage kitni bachi hai".',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_recent_crashes',
      description: 'Which apps crashed recently and why (Android crash log). Use for "kaun si app crash ho rahi hai", "app baar baar band ho jaati hai".',
      parameters: { type: 'object', properties: { limit: { type: 'number', description: 'How many crashes (1-15, default 5).' } }, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'force_stop_app',
      description:
        'Force-stop (close) a normal running app by package name, e.g. a heavy app found with get_cpu_usage. Needs no PIN. System apps and AmitAI itself are refused.',
      parameters: { type: 'object', properties: { package_name: { type: 'string', description: 'e.g. com.instagram.android' } }, required: ['package_name'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'manage_app',
      description:
        'Uninstall an app, clear its data, or disable / enable it. These can lose data, so the OWNER must type their PIN on the phone screen first (the app shows the PIN box itself). Before calling, say in one short sentence that the PIN box is about to appear. If the result says the PIN was wrong, cancelled or timed out, STOP: do not retry and do not do it another way.',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', description: 'uninstall | clear_data | disable | enable' },
          package_name: { type: 'string', description: 'e.g. com.example.app' },
        },
        required: ['action', 'package_name'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'shizuku_shell',
      description:
        'Run one Android shell command through Shizuku as an argument list (no shell, no pipes). Allowed programs: dumpsys, getprop, settings, pm, am, cmd, svc, wm, input, appops, content, logcat, top, ps, df, du, ls, cat, ip, screencap, monkey, rm, mv, cp, reboot. Harmless commands run at once. Commands that can lose data, crash or reconfigure the device (uninstall, clear data, delete files, reboot, change secure/global settings, screen size) make the app ask the OWNER for their PIN on the screen; say so first. Some commands are always refused. If refused or the PIN fails, STOP and tell the owner; never try another route to the same effect.',
      parameters: {
        type: 'object',
        properties: {
          argv: { type: 'array', items: { type: 'string' }, description: 'Program and arguments, e.g. ["dumpsys","battery"].' },
          timeout_seconds: { type: 'number', description: '1-30, default 10.' },
        },
        required: ['argv'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'shizuku_status',
      description: 'Is Shizuku installed, running and allowed for AmitAI? Call when a Shizuku tool fails, then tell the owner what to do.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
];

export const SHIZUKU_TOOL_NAMES = new Set(SHIZUKU_TOOL_DEFS.map(t => t.function.name));

/** The native module exists only in the Android build. */
export const shizukuToolsEnabled = (): boolean => Platform.OS === 'android' && !!NativeModules.AmitShizuku;

export function shizukuLabel(name: string, args: any): string {
  switch (name) {
    case 'get_cpu_usage':
      return 'Checking CPU usage';
    case 'get_memory_usage':
      return 'Checking RAM usage';
    case 'get_device_health':
      return 'Checking battery and storage';
    case 'get_recent_crashes':
      return 'Reading crash log';
    case 'force_stop_app':
      return `Stopping ${String(args?.package_name ?? 'app').split('.').pop()}`;
    case 'manage_app':
      return `${String(args?.action ?? 'Managing')} ${String(args?.package_name ?? 'app').split('.').pop()}`;
    case 'shizuku_shell':
      return `Shizuku: ${(Array.isArray(args?.argv) ? args.argv.slice(0, 2).join(' ') : 'command').slice(0, 40)}`;
    default:
      return 'Checking Shizuku';
  }
}

/** Added to the live / voice system prompt when the Android build has Shizuku. */
export const SHIZUKU_SYSTEM_PROMPT = `
SHIZUKU (you have ADB-level access to this phone).
- CPU, RAM, battery, storage and crash questions are answered by calling get_cpu_usage, get_memory_usage, get_device_health, get_recent_crashes. NEVER say you cannot see background apps or system usage: call the tool, then give the top few results in plain words and offer force_stop_app.
- System-level work that can hurt the device (uninstall, clear app data, delete files, reboot, change secure/global settings, screen size) needs the OWNER'S PIN. The app opens a PIN box on the phone screen by itself when you call manage_app or shizuku_shell. Say one short sentence first ("PIN screen par aayega, daal dijiye"), then call the tool. NEVER ask the owner to say the PIN aloud, never ask for it in chat, never try to guess or fill it.
- If a result says blocked, wrong_pin, cancelled, timeout, locked or cooldown: STOP that task. Tell the owner in one sentence. Do NOT retry, do NOT reach the same effect another way (for example by tapping through Settings screens). The owner must ask again themselves.
- Everything harmless (reading info, opening apps, Wi-Fi / Bluetooth toggles, stopping a normal app, brightness) needs NO PIN: just do it. Do not ask for a PIN for those.
- If a Shizuku tool says Shizuku is not ready, tell the owner in one sentence (open the Shizuku app, start it, allow AmitAI) and call shizuku_status if needed.
- Taps, swipes, Back and Home go through Shizuku automatically when it is running; Accessibility is only the eyes. Never ask the owner to enable accessibility for tapping.
`.trim();

/* -------------------------------- helpers --------------------------------- */

const json = (obj: Record<string, unknown>): ExecuteResult => ({ content: JSON.stringify(obj) });
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

const NOT_READY =
  'Shizuku is not ready. Ask the owner to open the Shizuku app and start it (Wireless debugging), then open AmitAI Settings > Shizuku and tap Allow.';
const STOP_NOTE = 'Stop this task and tell the owner. Do not retry and do not do the same thing another way.';

const clampLimit = (v: unknown, dflt = 8): number => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n >= 1 ? Math.min(15, n) : dflt;
};

/** The PIN box lives inside AmitAI: make sure the owner can see it. */
async function bringAppToFront(): Promise<void> {
  if (AppState.currentState === 'active') return;
  try {
    await shizukuLaunchApp('com.amit.ai');
    await sleep(900);
  } catch {
    // best effort: the dialog still waits for the owner
  }
}

type Outcome =
  | { kind: 'refused'; result: ExecuteResult }
  | { kind: 'ran'; res: ShizukuCommandResult; guarded: boolean };

/** The ONE door: classify, ask for the PIN when it can hurt the device, then run. */
async function runCommand(tool: string, argv: string[], settings: Settings | undefined, timeoutMs: number): Promise<Outcome> {
  const risk = classifyCommand(argv);
  if (risk.tier === 'blocked') {
    return {
      kind: 'refused',
      result: json({
        ok: false,
        status: 'blocked',
        error_code: 'blocked_by_policy',
        tool,
        message: `Not allowed: ${risk.reason}. This is refused even with the PIN. ${STOP_NOTE}`,
      }),
    };
  }
  if (risk.tier === 'guarded') {
    await bringAppToFront();
    const gate = await requireSystemPin(describeCommand(argv, risk.reason), {
      salt: settings?.pinSalt ?? '',
      hash: settings?.pinHash ?? '',
    });
    if (!gate.allowed) {
      return {
        kind: 'refused',
        result: json({ ok: false, status: 'blocked', error_code: gate.code, tool, message: `${gate.message} ${STOP_NOTE}` }),
      };
    }
  }
  const res = await executeShizukuCommand(argv, timeoutMs);
  return { kind: 'ran', res, guarded: risk.tier === 'guarded' };
}

const cap = (s: string, n = 6000) => (s.length > n ? `${s.slice(0, n)}\n[cut at ${n} characters]` : s);

/* -------------------------------- executor -------------------------------- */

export async function executeShizukuTool(name: string, args: any, settings?: Settings): Promise<ExecuteResult> {
  let status;
  try {
    status = await getShizukuStatus();
  } catch (e: any) {
    return json({ ok: false, tool: name, error: e?.message ?? 'Could not read Shizuku status.', hint: NOT_READY });
  }

  if (name === 'shizuku_status') {
    return json({
      ok: true,
      tool: name,
      installed: status.installed,
      running: status.binderAlive,
      permission_granted: status.permissionGranted,
      ready: status.ready,
      hint: status.ready ? 'Shizuku is ready.' : NOT_READY,
    });
  }
  if (!status.ready) return json({ ok: false, tool: name, error: 'shizuku_not_ready', hint: NOT_READY });

  switch (name) {
    case 'get_cpu_usage': {
      const o = await runCommand(name, ['dumpsys', 'cpuinfo'], settings, 10_000);
      if (o.kind === 'refused') return o.result;
      if (!o.res.success && !o.res.output) return json({ ok: false, tool: name, error: o.res.error || `dumpsys failed (exit ${o.res.exitCode})` });
      const report = parseCpuInfo(o.res.output, clampLimit(args?.limit));
      if (!report.apps.length) {
        return json({ ok: false, tool: name, error: 'This Android version returned no per-app CPU lines.', raw_head: o.res.output.slice(0, 600) });
      }
      return json({
        ok: true,
        tool: name,
        total_cpu_percent: report.totalPercent,
        load_average: report.load,
        measured: report.window,
        top: report.apps.map(a => ({ app: a.package, cpu_percent: a.percent, user_percent: a.user, kernel_percent: a.kernel })),
        note: 'Percent of the whole device over the short window in "measured".',
      });
    }

    case 'get_memory_usage': {
      const o = await runCommand(name, ['dumpsys', 'meminfo', '-s'], settings, 12_000);
      if (o.kind === 'refused') return o.result;
      if (!o.res.success && !o.res.output) return json({ ok: false, tool: name, error: o.res.error || `dumpsys failed (exit ${o.res.exitCode})` });
      const r = parseMemInfo(o.res.output, clampLimit(args?.limit));
      return json({
        ok: r.apps.length > 0 || r.totalRamMb != null,
        tool: name,
        total_ram_mb: r.totalRamMb,
        free_ram_mb: r.freeRamMb,
        used_ram_mb: r.usedRamMb,
        top: r.apps.map(a => ({ app: a.package, memory_mb: a.memoryMb })),
      });
    }

    case 'get_device_health': {
      const battery = await runCommand(name, ['dumpsys', 'battery'], settings, 6_000);
      if (battery.kind === 'refused') return battery.result;
      const df = await runCommand(name, ['df', '/data'], settings, 6_000);
      const b = parseBattery(battery.res.output);
      const storage = df.kind === 'ran' ? parseDf(df.res.output) : null;
      return json({
        ok: b.levelPercent != null || !!storage,
        tool: name,
        battery_percent: b.levelPercent,
        battery_temperature_c: b.temperatureC,
        charging: b.charging,
        plugged_in: b.pluggedIn,
        battery_health: b.health,
        storage,
        note: b.temperatureC != null && b.temperatureC >= 42 ? 'The battery is hot (42°C or more).' : undefined,
      });
    }

    case 'get_recent_crashes': {
      const o = await runCommand(name, ['logcat', '-b', 'crash', '-d', '-t', '300'], settings, 10_000);
      if (o.kind === 'refused') return o.result;
      const crashes = parseCrashLog(o.res.output, clampLimit(args?.limit, 5));
      return json({
        ok: o.res.success || !!o.res.output,
        tool: name,
        count: crashes.length,
        crashes,
        note: crashes.length ? undefined : 'No recent crashes are recorded in the log.',
      });
    }

    case 'force_stop_app': {
      const pkg = String(args?.package_name ?? '').trim();
      if (!isPackageName(pkg)) return json({ ok: false, tool: name, error: `“${pkg}” is not an Android package name.` });
      const o = await runCommand(name, ['am', 'force-stop', pkg], settings, 6_000);
      if (o.kind === 'refused') return o.result;
      return json({
        ok: o.res.success,
        tool: name,
        package: pkg,
        message: o.res.success ? `${pkg} was force-stopped.` : o.res.error || `force-stop failed (exit ${o.res.exitCode})`,
      });
    }

    case 'manage_app': {
      const pkg = String(args?.package_name ?? '').trim();
      const action = String(args?.action ?? '').trim().toLowerCase();
      if (!isPackageName(pkg)) return json({ ok: false, tool: name, error: `“${pkg}” is not an Android package name.` });
      const argvByAction: Record<string, string[]> = {
        uninstall: ['pm', 'uninstall', '--user', '0', pkg],
        clear_data: ['pm', 'clear', pkg],
        disable: ['pm', 'disable-user', '--user', '0', pkg],
        enable: ['pm', 'enable', pkg],
      };
      const argv = argvByAction[action];
      if (!argv) return json({ ok: false, tool: name, error: 'action must be uninstall, clear_data, disable or enable.' });
      const o = await runCommand(name, argv, settings, 20_000);
      if (o.kind === 'refused') return o.result;
      const out = `${o.res.output} ${o.res.error}`.trim();
      const worked = o.res.success && !/failure|exception|error/i.test(out);
      return json({ ok: worked, tool: name, action, package: pkg, message: cap(out || (worked ? 'Done.' : 'Failed.'), 400) });
    }

    case 'shizuku_shell': {
      const argv = args?.argv;
      if (!Array.isArray(argv) || !argv.length || argv.some((x: unknown) => typeof x !== 'string')) {
        return json({ ok: false, tool: name, error: 'argv must be a non-empty list of strings, e.g. ["dumpsys","battery"].' });
      }
      const secs = Number(args?.timeout_seconds);
      const timeoutMs = Number.isFinite(secs) && secs > 0 ? Math.min(30, Math.max(1, secs)) * 1000 : 10_000;
      const o = await runCommand(name, argv as string[], settings, timeoutMs);
      if (o.kind === 'refused') return o.result;
      return json({
        ok: o.res.success,
        tool: name,
        pin_checked: o.guarded,
        exit_code: o.res.exitCode,
        timed_out: o.res.timedOut,
        output: cap(o.res.output),
        error: o.res.error ? cap(o.res.error, 1500) : undefined,
      });
    }

    default:
      return json({ ok: false, tool: name, error: `Unknown Shizuku tool ${name}` });
  }
}
