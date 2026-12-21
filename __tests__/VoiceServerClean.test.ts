import { cleanServerTranscript } from '../src/lib/voiceServer';
import { parseHoldCommand } from '../src/lib/voiceCommands';

describe('cleanServerTranscript', () => {
  it.each([
    'मैं देवनागरी में ही बोलूंगा',
    'मैं देवनागरी में ही बोलूँगा।',
    'मै देवनागरी मे ही बोलूंगा',
    'देवनागरी में ही बोलूँगा',
    'मैं देवनागरी में ही बोलूंगा। मैं देवनागरी में ही बोलूंगा।',
    'Thank you for watching',
    'you',
    '   ',
    '',
    'हाँ हाँ हाँ हाँ',
  ])('treats %j as silence', raw => expect(cleanServerTranscript(raw).junk).toBe(true));

  it('keeps real words when the prompt is glued on', () => {
    const r = cleanServerTranscript('थोड़ी देर रुको। मैं देवनागरी में ही बोलूँगा');
    expect(r.junk).toBe(false);
    expect(parseHoldCommand(r.text)).toBe('hold');
  });

  it('leaves ordinary questions alone', () => {
    const q = 'आज का करंट अफेयर्स बताओ';
    expect(cleanServerTranscript(q)).toEqual({ text: q, junk: false });
  });
});
