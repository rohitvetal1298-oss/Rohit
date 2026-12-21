export type TalkAiVoiceControl = 'pause' | 'resume' | 'stop';

/** Strict short phrases only, to avoid hijacking ordinary task discussion. */
export function parseTalkAiVoiceControl(value: string): TalkAiVoiceControl | null {
  const text = value.toLowerCase()
    .replace(/[.,!?।;:'"“”]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text || text.split(' ').length > 6) return null;
  const patterns: Array<[RegExp, TalkAiVoiceControl]> = [
    [/^(pause|hold|थांब|रुको)$/, 'pause'],
    [/^(resume|continue|जारी|पुन्हा)$/, 'resume'],
    [/^(?:please )?(?:pause|hold)(?: the)? (?:task|work)$/, 'pause'],
    [/^(?:the )?(?:task|work) (?:pause|hold)$/, 'pause'],
    [/^(?:kaam|काम) (?:roko|रोक दो|रोकें|थांबवा|थांबव)$/, 'pause'],
    [/^(?:task|काम) pause karo$/, 'pause'],
    [/^(?:task|काम) थांबव$/, 'pause'],
    [/^(?:please )?(?:resume|continue)(?: the)? (?:task|work)$/, 'resume'],
    [/^(?:the )?(?:task|work) (?:resume|continue)$/, 'resume'],
    [/^(?:kaam|काम) (?:jaari|जारी|पुन्हा|फिर से) (?:rakho|रखो|शुरू करो|चालू करा)?$/, 'resume'],
    [/^(?:task|काम) resume karo$/, 'resume'],
    [/^(?:task|काम) पुन्हा सुरू करा$/, 'resume'],
    [/^(?:please )?stop(?: the)? (?:task|work)$/, 'stop'],
    [/^(?:cancel|terminate)(?: the)? (?:task|work)$/, 'stop'],
    [/^(?:task|work) (?:stop|cancel)$/, 'stop'],
    [/^(?:kaam|काम) (?:band|बंद) (?:karo|करो|कर दो|करा)$/, 'stop'],
    [/^(?:task|काम) stop karo$/, 'stop'],
    [/^(?:task|काम) रद्द करो$/, 'stop'],
  ];
  for (const [pattern, command] of patterns) if (pattern.test(text)) return command;
  return null;
}
