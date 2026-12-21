import { parseHoldCommand } from '../src/lib/voiceCommands';

describe('parseHoldCommand', () => {
  it.each([
    ['अभी थोड़ी देर रुक जाओ', 'hold'],
    ['ruko', 'hold'],
    ['ek minute', 'hold'],
    ['wait', 'hold'],
    ['hold on', 'hold'],
    ['चुप रहो', 'hold'],
    ['jarvis ek minute ruko', 'hold'],
    // spellings the server's Whisper uses
    ['थोड़ी देर रुकिये।', 'hold'],
    ['रुक जाइये', 'hold'],
    ['ठहरिए', 'hold'],
  ])('%s -> %s', (text, want) => expect(parseHoldCommand(text)).toBe(want));

  it.each([
    ['बोलो जार्विस', 'resume'],
    ['ab bolo jarvis', 'resume'],
    ['जार्विस अब बोलो', 'resume'],
    ['jarvis', 'resume'],
    ['jarvis kya keh rahe the', 'resume_repeat'],
    ['जार्विस क्या कह रहे थे', 'resume_repeat'],
    ['jarvis phir se bolo', 'resume_repeat'],
  ])('%s -> %s', (text, want) => expect(parseHoldCommand(text)).toBe(want));

  it.each([
    'ruko mat',
    'aaj ka mausam kaisa hai',
    'mujhe ek minute me batao ki UPSC ka syllabus kya hai aur kaise padhu',
    'kya keh rahe the',
  ])('ignores ordinary speech: %s', text => expect(parseHoldCommand(text)).toBeNull());
});
