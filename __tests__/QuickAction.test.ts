import { parseQuickOpen, toolEnvelopeOk } from '../src/lib/quickAction';

describe('parseQuickOpen', () => {
  test.each([
    ['youtube kholo', 'com.google.android.youtube'],
    ['यूट्यूब खोलो', 'com.google.android.youtube'],
    ['open whatsapp', 'com.whatsapp'],
    ['व्हाट्सएप खोल दो', 'com.whatsapp'],
    ['please instagram khol do', 'com.instagram.android'],
    ['settings open karo', 'com.android.settings'],
  ])('%s', (text, pkg) => {
    expect(parseQuickOpen(text)?.pkg).toBe(pkg);
  });

  test.each([
    'youtube pe arijit ke gaane chala do',
    'aaj mausam kaisa hai',
    'open',
    'unknownapp kholo',
  ])('goes to the model: %s', text => {
    expect(parseQuickOpen(text)).toBeNull();
  });
});

test('toolEnvelopeOk reads the ok flag', () => {
  expect(toolEnvelopeOk('{"ok":true}')).toBe(true);
  expect(toolEnvelopeOk('{"ok":false}')).toBe(false);
  expect(toolEnvelopeOk('nope')).toBe(false);
});
