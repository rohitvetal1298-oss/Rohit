import { validateStoryboard, revealStartFraction, STYLE_LOCK } from '../src/lib/ytStudio/scriptGen';

const story = (n = 12) => ({
  fingerprint: 'a'.repeat(64), title: 'test', hook_style: 'paradox', publish_slot: '18:00', caption_mode: 'devanagari',
  scenes: Array.from({ length: n }, (_, i) => ({ beat: i >= n - 2 ? 5 : 2, dur: 4, narration: 'एक दो तीन चार पाँच छह सात आठ', image_prompt: STYLE_LOCK })),
});

test('accepts 12 valid scenes', () => expect(validateStoryboard(story()).errors).toEqual([]));
test('rejects short scene count and missing style lock', () => { const s: any = story(11); s.scenes[0].image_prompt = 'no'; expect(validateStoryboard(s).ok).toBe(false); });
test('rejects oversized storyboard', () => { const s: any = story(); s.extra = 'x'.repeat(31 * 1024); expect(validateStoryboard(s).errors).toContain('storyboard exceeds 30KB'); });
test('rejects a scene with too much narration', () => { const s: any = story(); s.scenes[0].narration = 'शब्द '.repeat(12); expect(validateStoryboard(s).errors).toContain('scene 1 narration has 12 words, max 11'); });
test('rejects an early reveal', () => { const s: any = story(); s.scenes[5].beat = 5; expect(validateStoryboard(s).errors).toContain('beat 5 reveal starts before 70% of the video'); });
test('reveal fraction is the time played before that scene', () => expect(revealStartFraction([4, 4, 4, 4], 4)).toBe(0.75));
