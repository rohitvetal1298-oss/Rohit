import { classifyCommand } from '../src/lib/shizukuPolicy';

const tier = (...argv: string[]) => classifyCommand(argv).tier;

describe('Shizuku risk tiers', () => {
  it('lets harmless work run without a PIN', () => {
    expect(tier('dumpsys', 'cpuinfo')).toBe('safe');
    expect(tier('pm', 'list', 'packages')).toBe('safe');
    expect(tier('svc', 'wifi', 'disable')).toBe('safe');
    expect(tier('am', 'force-stop', 'com.instagram.android')).toBe('safe');
    expect(tier('settings', 'put', 'system', 'screen_brightness', '100')).toBe('safe');
  });

  it('asks for the PIN for anything that can lose data or crash the device', () => {
    expect(tier('pm', 'uninstall', '--user', '0', 'com.foo.bar')).toBe('guarded');
    expect(tier('pm', 'clear', 'com.foo.bar')).toBe('guarded');
    expect(tier('rm', '-rf', '/sdcard/Download/x')).toBe('guarded');
    expect(tier('svc', 'power', 'reboot')).toBe('guarded');
    expect(tier('wm', 'size', '200x200')).toBe('guarded');
    expect(tier('settings', 'put', 'secure', 'location_mode', '0')).toBe('guarded');
  });

  it('never allows the actions that would brick or cut off AmitAI, even with a PIN', () => {
    expect(tier('pm', 'uninstall', 'com.amit.ai')).toBe('blocked');
    expect(tier('am', 'force-stop', 'com.android.systemui')).toBe('blocked');
    expect(tier('settings', 'put', 'secure', 'enabled_accessibility_services', 'x')).toBe('blocked');
    expect(tier('rm', '-rf', '/sdcard')).toBe('blocked');
    expect(tier('rm', '/data/data/x/y')).toBe('blocked');
    expect(tier('svc', 'power', 'reboot', 'recovery')).toBe('blocked');
  });

  it('blocks unknown programs and shells', () => {
    expect(tier('sh', '-c', 'ls')).toBe('blocked');
    expect(tier('find', '/', '-delete')).toBe('blocked');
  });
});
