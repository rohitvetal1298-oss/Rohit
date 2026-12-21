import { parseTalkAiVoiceControl } from '../src/lib/talkAiVoiceCommands';

describe('Talk AI Gemini Live voice controls', () => {
  test.each([
    ['pause task', 'pause'],
    ['pause', 'pause'],
    ['hold the task', 'pause'],
    ['काम रोक दो', 'pause'],
    ['resume task', 'resume'],
    ['resume', 'resume'],
    ['continue the task', 'resume'],
    ['काम जारी रखो', 'resume'],
    ['stop task', 'stop'],
    ['cancel the work', 'stop'],
    ['काम बंद करो', 'stop'],
  ])('parses %s', (input, expected) => {
    expect(parseTalkAiVoiceControl(input)).toBe(expected);
  });

  test.each([
    'please pause the task and tell me why',
    'stop the music on YouTube',
    'stop',
    'resume my previous conversation',
    'काम के बारे में बताओ',
  ])('does not hijack ordinary speech: %s', input => {
    expect(parseTalkAiVoiceControl(input)).toBeNull();
  });
});
