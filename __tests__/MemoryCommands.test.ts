import { parseMemoryCommand } from '../src/lib/memoryCommands';

test('remember phrases are captured, filler stripped', () => {
  expect(parseMemoryCommand('remember my bike service will be in december')).toEqual({
    kind: 'remember',
    text: 'my bike service will be in december',
  });
  expect(parseMemoryCommand('Please remember that the Wi-Fi is JioFiber-5G.')).toEqual({
    kind: 'remember',
    text: 'the Wi-Fi is JioFiber-5G',
  });
  expect(parseMemoryCommand('  REMEMBER   my locker pin is 4417 ')).toEqual({
    kind: 'remember',
    text: 'my locker pin is 4417',
  });
});

test('recall phrases are recognised', () => {
  for (const q of [
    'what do you know about me',
    'What do you remember about me?',
    "what's in your memory",
    'list your notes',
    'show memory',
  ]) {
    expect(parseMemoryCommand(q)).toEqual({ kind: 'recall' });
  }
});

test('questions about the past are not treated as save commands', () => {
  expect(parseMemoryCommand('remember when we went to Goa?')).toBeNull();
  expect(parseMemoryCommand('remember how the router worked')).toBeNull();
});

test('normal chat is untouched', () => {
  expect(parseMemoryCommand('what is the weather in Nagpur')).toBeNull();
  expect(parseMemoryCommand('remember')).toBeNull();
  expect(parseMemoryCommand('')).toBeNull();
});

test('Hindi and Roman Hindi remember phrases are captured', () => {
  expect(parseMemoryCommand('याद रखना कि मेरी परीक्षा जून में है')).toEqual({
    kind: 'remember',
    text: 'मेरी परीक्षा जून में है',
  });
  expect(parseMemoryCommand('इसे याद रखो कि मेरा लक्ष्य यूपीएससी है')).toEqual({
    kind: 'remember',
    text: 'मेरा लक्ष्य यूपीएससी है',
  });
  expect(parseMemoryCommand('yaad rakhna ki mujhe Hindi me jawab dena')).toEqual({
    kind: 'remember',
    text: 'mujhe Hindi me jawab dena',
  });
});

test('Hindi memory recall phrases are recognised', () => {
  expect(parseMemoryCommand('आपको मेरे बारे में क्या याद है')).toEqual({ kind: 'recall' });
  expect(parseMemoryCommand('मेरी यादें बताओ')).toEqual({ kind: 'recall' });
});
