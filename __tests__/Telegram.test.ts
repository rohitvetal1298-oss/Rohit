import {
  cleanPhone,
  looksLikeApiHash,
  looksLikeApiId,
  summarizeDialog,
  summarizeMessage,
  resolveGramJsConstructors,
  isDialogCacheReusable,
  isTelegramLoginAttemptCurrent,
} from '../src/lib/telegramCore';

describe('telegramCore', () => {
  test('only the latest login attempt owns the login state', () => {
    expect(isTelegramLoginAttemptCurrent(7, 7)).toBe(true);
    expect(isTelegramLoginAttemptCurrent(6, 7)).toBe(false);
    expect(isTelegramLoginAttemptCurrent(7, 8)).toBe(false);
    expect(isTelegramLoginAttemptCurrent(Number.NaN, 7)).toBe(false);
  });
  test('api_id / api_hash shape', () => {
    expect(looksLikeApiId('1234567')).toBe(true);
    expect(looksLikeApiId('12ab')).toBe(false);
    expect(looksLikeApiHash('0123456789abcdef0123456789ABCDEF')).toBe(true);
    expect(looksLikeApiHash('short')).toBe(false);
  });
  test('dialog cache cannot cross Telegram client/account boundaries or live past TTL', () => {
    const accountA = {};
    const accountB = {};
    expect(isDialogCacheReusable(accountA, accountA, 1_000, 30_000)).toBe(true);
    expect(isDialogCacheReusable(accountA, accountB, 1_000, 30_000)).toBe(false);
    expect(isDialogCacheReusable(accountA, accountA, 1_000, 61_001)).toBe(false);
    expect(isDialogCacheReusable(null, null, 1_000, 2_000)).toBe(false);
    expect(isDialogCacheReusable(accountA, accountA, 2_000, 1_000)).toBe(false);
  });

  test('phone must be international', () => {
    expect(cleanPhone('+91 98765-43210')).toBe('+919876543210');
    expect(() => cleanPhone('9876543210')).toThrow();
  });
  test('dialog line carries id, kind, unread and last message (Hindi ok)', () => {
    const line = summarizeDialog({
      id: { toString: () => '-100123' },
      title: 'परिवार',
      isGroup: true,
      unreadCount: 3,
      message: { date: 1798000000, message: 'कल आ रहे हो?' },
    });
    expect(line).toContain('chat_id:-100123');
    expect(line).toContain('परिवार');
    expect(line).toContain('group');
    expect(line).toContain('3 unread');
    expect(line).toContain('कल आ रहे हो?');
  });
  test('message line: mine vs theirs, attachments flagged', () => {
    expect(summarizeMessage({ date: 1798000000, out: true, message: 'hi' })).toContain('me: hi');
    expect(summarizeMessage({ date: 1798000000, sender: { firstName: 'Rahul' }, message: '', media: {} })).toContain('Rahul: [attachment]');
  });
});

describe('Telegram React Native runtime compatibility', () => {
  test('provides location.protocol on a separate window object', () => {
    const fakeWindow: any = {};
    const target: any = { window: fakeWindow };
    // Import the implementation through a small isolated module mock-free
    // call; the installer itself has no dependency on the real global object.
    const { installTelegramRuntimeGlobals } = require('../src/lib/polyfills');
    installTelegramRuntimeGlobals(target);
    expect(fakeWindow.location.protocol).toBe('https:');
    expect(target.location).toBe(fakeWindow.location);
  });

  test('preserves an existing window location and event handlers', () => {
    const existingLocation = { protocol: 'http:' };
    const add = jest.fn();
    const remove = jest.fn();
    const fakeWindow: any = {
      location: existingLocation,
      addEventListener: add,
      removeEventListener: remove,
    };
    const target: any = { window: fakeWindow };
    const { installTelegramRuntimeGlobals } = require('../src/lib/polyfills');
    installTelegramRuntimeGlobals(target);
    expect(fakeWindow.location).toBe(existingLocation);
    expect(fakeWindow.addEventListener).toBe(add);
    expect(fakeWindow.removeEventListener).toBe(remove);
  });
});


describe('GramJS export compatibility', () => {
  test('resolves named CommonJS exports', () => {
    class Client {}
    class Session {}
    expect(resolveGramJsConstructors({ TelegramClient: Client }, { StringSession: Session })).toEqual({
      TelegramClient: Client,
      StringSession: Session,
    });
  });

  test('resolves default-wrapped Metro exports', () => {
    class Client {}
    class Session {}
    expect(resolveGramJsConstructors({ default: { TelegramClient: Client } }, { default: { StringSession: Session } })).toEqual({
      TelegramClient: Client,
      StringSession: Session,
    });
  });

  test('fails with a precise diagnostic when a constructor is missing', () => {
    expect(() => resolveGramJsConstructors({}, {})).toThrow(/TelegramClient export is unavailable/);
  });
});


describe('GramJS Android async-mutex compatibility', () => {
  test('exports a working Semaphore constructor for TelegramBaseClient', async () => {
    const { Semaphore } = require('../shims/async-mutex');
    expect(typeof Semaphore).toBe('function');
    const semaphore = new Semaphore(1);
    const [, release] = await semaphore.acquire();
    expect(semaphore.isLocked()).toBe(true);
    release();
    expect(semaphore.isLocked()).toBe(false);
    expect(semaphore.getValue()).toBe(1);
  });

  test('serializes concurrent work and releases after rejection', async () => {
    const { Semaphore } = require('../shims/async-mutex');
    const semaphore = new Semaphore(1);
    const order: number[] = [];
    const first = semaphore.runExclusive(async () => {
      order.push(1);
      await Promise.resolve();
      order.push(2);
    });
    const second = semaphore.runExclusive(async () => { order.push(3); });
    await Promise.all([first, second]);
    expect(order).toEqual([1, 2, 3]);
    await expect(semaphore.runExclusive(async () => { throw new Error('expected'); })).rejects.toThrow('expected');
    expect(semaphore.getValue()).toBe(1);
  });


  test('waitForUnlock resolves once enough capacity is available', async () => {
    const { Semaphore } = require('../shims/async-mutex');
    const semaphore = new Semaphore(2);
    const [, release] = await semaphore.acquire(2);
    let unlocked = false;
    const waiting = semaphore.waitForUnlock(2).then(() => { unlocked = true; });
    await Promise.resolve();
    expect(unlocked).toBe(false);
    release();
    await waiting;
    expect(unlocked).toBe(true);
  });
});

describe('Telegram os shim (GramJS client construction)', () => {
  test('os.type()/os.release() exist, because GramJS calls them in its constructor', () => {
    const os = require('../shims/os');
    expect(String(os.type())).toBeTruthy();
    expect(String(os.release())).toBeTruthy();
  });
  test('metro maps "os" to the shim and not to the empty module', () => {
    const fs = require('fs');
    const src: string = fs.readFileSync(require('path').resolve(__dirname, '../metro.config.js'), 'utf8');
    expect(src).toMatch(/moduleName === 'os'[^\n]*shims\/os\.js/);
    expect(src).not.toMatch(/const EMPTY = \[[^\]]*'os'/);
  });
});
