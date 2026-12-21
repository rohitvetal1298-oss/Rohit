import { centerOf, isProtectedPackage, parseCpuInfo, parseMemInfo, swipeFor, validBounds } from '../src/lib/shizukuCore';

const CPU = `Load: 4.5 / 4.2 / 3.9
CPU usage from 12345ms to 6789ms ago:
  23% 1234/com.instagram.android: 15% user + 8.2% kernel / faults: 1234 minor
  +0.5% 888/system_server: 0.3% user + 0.2% kernel / faults: 10 minor
  41% 4321/com.google.android.gms.persistent: 30% user + 11% kernel
  35% TOTAL: 20% user + 12% kernel + 0.1% iowait`;

const MEM = `Total PSS by process:
    812,345K: com.whatsapp (pid 4000 / activities)
    1,200,000K: system (pid 900)

Total PSS by OOM adjustment:
    9,999K: Native

Total RAM: 5,871,428K (status normal)
 Free RAM: 2,000,000K
 Used RAM: 3,500,000K`;

describe('Shizuku CPU / RAM parsing', () => {
  it('sorts processes by CPU and reads the total', () => {
    const r = parseCpuInfo(CPU, 2);
    expect(r.totalPercent).toBe(35);
    expect(r.apps.map(a => a.process)).toEqual(['com.google.android.gms.persistent', 'com.instagram.android']);
    expect(r.apps[1].kernel).toBe(8.2);
  });

  it('returns no apps (not a crash) for empty output', () => {
    expect(parseCpuInfo('', 5).apps).toEqual([]);
  });

  it('reads RAM totals and only the process section', () => {
    const r = parseMemInfo(MEM, 5);
    expect(r.totalRamMb).toBeCloseTo(5733.8, 1);
    expect(r.apps.map(a => a.package)).toEqual(['system', 'com.whatsapp']);
  });
});

describe('Shizuku tap helpers', () => {
  it('finds the centre of valid bounds and rejects empty ones', () => {
    expect(centerOf({ l: 0, t: 0, r: 101, b: 51 })).toEqual({ x: 51, y: 26 });
    expect(validBounds({ l: 5, t: 5, r: 5, b: 9 })).toBe(false);
  });

  it('scrolls vertically with the finger moving opposite to the content', () => {
    const down = swipeFor('down', 1000, 2000)!;
    expect(down.y1).toBeGreaterThan(down.y2);
    expect(swipeFor('left', 1000, 2000)).toBeNull();
  });

  it('never force-stops AmitAI or core system packages', () => {
    expect(isProtectedPackage('com.amit.ai')).toBe(true);
    expect(isProtectedPackage('com.instagram.android')).toBe(false);
  });
});

import { parseBattery, parseCrashLog, parseDf } from '../src/lib/shizukuCore';

describe('Shizuku device health parsing', () => {
  it('reads battery level, temperature and charging', () => {
    const r = parseBattery('Current Battery Service state:\n  AC powered: false\n  USB powered: true\n  status: 2\n  health: 2\n  level: 83\n  temperature: 372\n');
    expect(r.levelPercent).toBe(83);
    expect(r.temperatureC).toBe(37.2);
    expect(r.charging).toBe(true);
    expect(r.pluggedIn).toBe(true);
    expect(r.health).toBe('good');
  });

  it('reads storage from df', () => {
    const r = parseDf('Filesystem 1K-blocks Used Available Use% Mounted on\n/dev/block/dm-9 125829120 62914560 62914560 50% /data\n');
    expect(r?.totalGb).toBe(120);
    expect(r?.usedPercent).toBe(50);
    expect(parseDf('')).toBeNull();
  });

  it('lists recent crashes, newest first', () => {
    const log = [
      '12-18 10:00:01.1  100  100 E AndroidRuntime: FATAL EXCEPTION: main',
      '12-18 10:00:01.1  100  100 E AndroidRuntime: Process: com.foo.app, PID: 100',
      '12-18 10:00:01.1  100  100 E AndroidRuntime: java.lang.NullPointerException: x was null',
      '12-18 10:05:00.0  200  200 F libc    : Fatal signal 11 (SIGSEGV), code 1, fault addr 0x0 in tid 200 (RenderThread), pid 200 (com.bar.game)',
    ].join('\n');
    const r = parseCrashLog(log, 5);
    expect(r[0]).toEqual({ process: 'com.bar.game', problem: 'native crash, signal SIGSEGV' });
    expect(r[1]).toEqual({ process: 'com.foo.app', problem: 'java.lang.NullPointerException: x was null' });
  });
});
