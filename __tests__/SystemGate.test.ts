import { makePinRecord } from '../src/lib/lock';
import {
  __resetGate,
  __setClock,
  cancelSystemPin,
  hasPendingPin,
  onSystemPinRequest,
  PinRequest,
  requireSystemPin,
  submitSystemPin,
} from '../src/lib/systemGate';

const record = makePinRecord('2580');
let shown: PinRequest | null = null;
let now = 1_000_000;

beforeEach(() => {
  __resetGate();
  now = 1_000_000;
  __setClock(() => now);
  shown = null;
  onSystemPinRequest(r => {
    if (r) shown = r;
  });
});

describe('system PIN gate', () => {
  it('allows the action only after the right PIN', async () => {
    const p = requireSystemPin('Uninstall com.foo.bar', record);
    expect(shown?.description).toBe('Uninstall com.foo.bar');
    expect(submitSystemPin(shown!.id, '2580')).toBe('ok');
    expect(await p).toEqual({ allowed: true });
    expect(hasPendingPin()).toBe(false);
  });

  it('a wrong PIN keeps the dialog open, three wrong stop the task and lock for 5 minutes', async () => {
    const p = requireSystemPin('Delete files', record);
    expect(submitSystemPin(shown!.id, '1111')).toBe('wrong');
    expect(submitSystemPin(shown!.id, '2222')).toBe('wrong');
    expect(submitSystemPin(shown!.id, '3333')).toBe('locked');
    const r: any = await p;
    expect(r.allowed).toBe(false);
    expect(r.code).toBe('wrong_pin');
    const again: any = await requireSystemPin('Delete files', record);
    expect(again.code).toBe('locked');
    now += 5 * 60_000 + 1;
    const later = requireSystemPin('Delete files', record);
    expect(submitSystemPin(shown!.id, '2580')).toBe('ok');
    expect(await later).toEqual({ allowed: true });
  });

  it('cancel stops the task and cools down so the model cannot loop dialogs', async () => {
    const p = requireSystemPin('Reboot', record);
    cancelSystemPin(shown!.id);
    expect(((await p) as any).code).toBe('cancelled');
    expect(((await requireSystemPin('Reboot', record)) as any).code).toBe('cooldown');
    now += 21_000;
    const next = requireSystemPin('Reboot', record);
    expect(hasPendingPin()).toBe(true);
    cancelSystemPin(shown!.id);
    await next;
  });

  it('times out without running the action', async () => {
    jest.useFakeTimers();
    const p = requireSystemPin('Clear data', record, 1000);
    jest.advanceTimersByTime(1001);
    expect(((await p) as any).code).toBe('timeout');
    jest.useRealTimers();
  });

  it('refuses when no PIN has ever been set', async () => {
    expect(((await requireSystemPin('x', { salt: '', hash: '' })) as any).code).toBe('no_pin');
    expect(((await requireSystemPin('x', null)) as any).code).toBe('no_pin');
  });

  it('refuses when there is no screen to type the PIN on', async () => {
    __resetGate();
    expect(((await requireSystemPin('x', record)) as any).code).toBe('no_ui');
  });

  it('ignores a stale id', () => {
    expect(submitSystemPin('pin-999', '2580')).toBe('stale');
  });
});
