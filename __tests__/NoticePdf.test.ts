import { getNotice, saveNotice, prefersNative, noteNative } from '../src/lib/noticeMemory';

test('each notice keeps its own deadline and event', async () => {
  await saveNotice('a', '2027-01-10', 'e1');
  await saveNotice('b', '2027-02-10', 'e2');
  await saveNotice('a', '2027-01-20');
  expect(await getNotice('a')).toMatchObject({ date: '2027-01-20', eventId: 'e1' });
  expect(await getNotice('b')).toMatchObject({ eventId: 'e2' });
});

test('blocked sites use the real browser until it fails', async () => {
  await noteNative('https://x.in/a', true);
  expect(await prefersNative('https://www.x.in/b')).toBe(true);
  await noteNative('https://x.in/a', false);
  expect(await prefersNative('https://x.in/b')).toBe(false);
});
