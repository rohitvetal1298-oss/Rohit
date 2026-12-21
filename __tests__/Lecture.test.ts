import { GeminiError, generate, type GenOutput } from '../src/lib/docsum/geminiNative';
import {
  friendlyGeminiError,
  generateWithRotation,
  lectureSystem,
  lectureUser,
  parseYouTubeUrl,
  titleFromNotes,
} from '../src/lib/lectureCore';
import { DOCSUM_TOOL_DEFS, DOCSUM_TOOL_NAMES } from '../src/lib/docsum/docSumTools';

const ok = (text = 'नोट्स'): GenOutput => ({ text, promptTokens: 1, outTokens: 1, finishReason: 'STOP' });
const noSleep = async () => {};

describe('parseYouTubeUrl', () => {
  const ID = 'dQw4w9WgXcQ';
  it.each([
    [`https://www.youtube.com/watch?v=${ID}`],
    [`https://youtu.be/${ID}?t=90`],
    [`https://m.youtube.com/watch?v=${ID}&list=PL123`],
    [`https://www.youtube.com/shorts/${ID}`],
    [`https://www.youtube.com/live/${ID}?feature=share`],
    [`https://www.youtube.com/embed/${ID}`],
    [`youtube.com/watch?v=${ID}`],
    [`dekho ye lecture https://youtu.be/${ID} bahut accha hai`],
  ])('reads %s', input => {
    expect(parseYouTubeUrl(input)).toEqual({ id: ID, url: `https://www.youtube.com/watch?v=${ID}` });
  });

  it.each([[''], ['hello'], ['https://example.com/watch?v=dQw4w9WgXcQ'], ['https://www.youtube.com/playlist?list=PL1'], ['https://youtu.be/short'], [undefined as any]])(
    'rejects %s',
    input => {
      expect(parseYouTubeUrl(input)).toBeNull();
    },
  );
});

describe('lecture prompts', () => {
  it('ask for the whole lecture, timestamps, slides and a flashcard section', () => {
    const sys = lectureSystem('Hindi (Devanagari)');
    expect(sys).toContain('Use only what is in this video');
    expect(sys).toContain('[mm:ss]');
    expect(sys).toContain('Write in Hindi (Devanagari)');
    expect(sys).toContain('275 अंक'); // syllabus is attached
    const user = lectureUser('detailed', 'सिर्फ़ संविधान');
    for (const h of ['मुख्य बिंदु (समय के साथ)', 'स्क्रीन और बोर्ड पर दिखी सामग्री', 'प्रीलिम्स के लिए तथ्य', 'मेन्स के लिए बिंदु', 'दोहराने के प्रश्न']) {
      expect(user).toContain(h);
    }
    expect(user).toContain('प्रश्न: ... | उत्तर: ...');
    expect(user).toContain('सिर्फ़ संविधान');
    expect(lectureUser('brief')).toContain('400-600');
  });

  it('title from the first heading, safe for a file name', () => {
    expect(titleFromNotes('intro\n# भारत: संविधान/भाग 3?\nबाक़ी', 'x')).toBe('भारत संविधान भाग 3');
    expect(titleFromNotes('कोई शीर्षक नहीं', 'यूट्यूब लेक्चर')).toBe('यूट्यूब लेक्चर');
  });
});

describe('generateWithRotation', () => {
  it('moves to the next key on a limit and reports the spent key', async () => {
    const limited: string[] = [];
    const out = await generateWithRotation(['k1', 'k2'], {
      gen: async key => {
        if (key === 'k1') throw new GeminiError('quota', 429, 'RESOURCE_EXHAUSTED retry in 30s');
        return ok('बन गया');
      },
      onLimited: key => void limited.push(key),
      sleep: noSleep,
    });
    expect(out.text).toBe('बन गया');
    expect(limited).toEqual(['k1']);
  });

  it('retries a transient failure on the same key', async () => {
    let n = 0;
    const out = await generateWithRotation(['k1'], {
      gen: async () => {
        if (++n < 3) throw new GeminiError('Network error', 0);
        return ok();
      },
      sleep: noSleep,
    });
    expect(n).toBe(3);
    expect(out.text).toBe('नोट्स');
  });

  it('does not burn other keys on a 400 (bad video), and says why', async () => {
    const seen: string[] = [];
    await expect(
      generateWithRotation(['k1', 'k2'], {
        gen: async key => {
          seen.push(key);
          throw new GeminiError('Failed to fetch video', 400, 'Failed to fetch video');
        },
        sleep: noSleep,
      }),
    ).rejects.toMatchObject({ status: 400 });
    expect(seen).toEqual(['k1']);
  });

  it('stops at once when the user pressed stop', async () => {
    let n = 0;
    await expect(
      generateWithRotation(['k1', 'k2'], {
        gen: async () => {
          n++;
          throw new GeminiError('Stopped', -1);
        },
        sleep: noSleep,
      }),
    ).rejects.toMatchObject({ status: -1 });
    expect(n).toBe(1);
  });

  it('throws the last error when every key is spent, and rejects blocked or empty answers', async () => {
    await expect(
      generateWithRotation(['k1', 'k2'], { gen: async () => { throw new GeminiError('q', 429, 'quota'); }, sleep: noSleep }),
    ).rejects.toMatchObject({ status: 429 });
    await expect(generateWithRotation(['k1'], { gen: async () => ({ ...ok(), blocked: 'SAFETY' }), sleep: noSleep })).rejects.toThrow();
    await expect(generateWithRotation(['k1'], { gen: async () => ok('   '), sleep: noSleep })).rejects.toThrow();
    await expect(generateWithRotation([], { gen: async () => ok() })).rejects.toThrow();
  });
});

describe('friendlyGeminiError', () => {
  it('explains the common failures in Hindi', () => {
    expect(friendlyGeminiError(new GeminiError('x', 400, 'input token count exceeds the maximum number of tokens'))).toContain('बहुत लंबा');
    expect(friendlyGeminiError(new GeminiError('x', 400, 'Failed to fetch video: private'))).toContain('सार्वजनिक');
    expect(friendlyGeminiError(new GeminiError('x', 429, 'quota'))).toContain('सीमा');
    expect(friendlyGeminiError(new GeminiError('x', 403, 'forbidden'))).toContain('कुंजी');
    expect(friendlyGeminiError(new GeminiError('boom', 500, 'boom'))).toBe('boom');
  });
});

describe('Gemini request for a video', () => {
  it('sends the YouTube link as file_data and the low media resolution', async () => {
    let body: any;
    const fetchImpl: any = async (_u: string, init: any) => {
      body = JSON.parse(init.body);
      return { ok: true, status: 200, text: async () => JSON.stringify({ candidates: [{ content: { parts: [{ text: 'ठीक' }] }, finishReason: 'STOP' }] }) };
    };
    const r = await generate({
      key: 'k',
      model: 'gemini-3.5-flash',
      parts: [{ file_data: { file_uri: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' } }, { text: 'notes' }],
      maxOutputTokens: 100,
      mediaResolution: 'low',
      fetchImpl,
    });
    expect(r.text).toBe('ठीक');
    expect(body.contents[0].parts[0].file_data.file_uri).toContain('dQw4w9WgXcQ');
    expect(body.generationConfig.mediaResolution).toBe('MEDIA_RESOLUTION_LOW');
  });

  it('leaves the request unchanged when no resolution is asked for (PDF path)', async () => {
    let body: any;
    const fetchImpl: any = async (_u: string, init: any) => {
      body = JSON.parse(init.body);
      return { ok: true, status: 200, text: async () => JSON.stringify({ candidates: [{ content: { parts: [{ text: 'a' }] } }] }) };
    };
    await generate({ key: 'k', model: 'm', parts: [{ text: 'x' }], maxOutputTokens: 5, fetchImpl });
    expect(body.generationConfig.mediaResolution).toBeUndefined();
  });
});

describe('chat tool', () => {
  it('is registered next to the document tools', () => {
    expect(DOCSUM_TOOL_NAMES.has('youtube_lecture_notes')).toBe(true);
    const def = DOCSUM_TOOL_DEFS.find(t => t.function.name === 'youtube_lecture_notes')!;
    expect((def.function.parameters as any).required).toEqual(['url']);
  });
});
