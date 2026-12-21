import { createNarrationGate, looksLikeActionRequest } from '../src/lib/voiceAction';

describe('looksLikeActionRequest', () => {
  test.each(['youtube kholo', 'WhatsApp pe message bhej do', 'यूट्यूब खोलो', 'गाना चला दो', 'open settings'])(
    'action: %s',
    t => expect(looksLikeActionRequest(t)).toBe(true),
  );
  test.each(['aaj mausam kaisa hai', 'भारत की राजधानी क्या है'])('plain question: %s', t =>
    expect(looksLikeActionRequest(t)).toBe(false),
  );
});

describe('createNarrationGate', () => {
  test('without hold every delta streams straight through', () => {
    const out: string[] = [];
    const g = createNarrationGate(false, d => out.push(d));
    g.delta('ab ');
    g.delta('batata hoon');
    g.done();
    expect(out).toEqual(['ab ', 'batata hoon']);
  });

  test('with hold, narration before a tool call is never spoken', () => {
    const out: string[] = [];
    const g = createNarrationGate(true, d => out.push(d));
    g.delta('main YouTube khol raha hoon');
    g.toolStart();
    g.delta('हाँ, हो गया।');
    g.done();
    expect(out).toEqual(['हाँ, हो गया।']);
  });

  test('tools ran but the model was silent: a short confirmation is spoken', () => {
    const out: string[] = [];
    const g = createNarrationGate(true, d => out.push(d));
    g.toolStart();
    g.done();
    expect(out).toEqual(['हो गया।']);
  });

  test('no tools and no text stays silent', () => {
    const out: string[] = [];
    createNarrationGate(true, d => out.push(d)).done();
    expect(out).toEqual([]);
  });
});

describe('new action phrases hold narration too', () => {
  test.each(['youtube pe gaana lagao aur ad skip kar do', 'chatgpt se pucho ki AI kya hai', 'जीपीटी से पूछो और बताओ'])(
    '%s',
    t => expect(looksLikeActionRequest(t)).toBe(true),
  );
});
