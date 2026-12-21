import { Settings } from '../types';
import { generate, nativeBaseFrom } from './docsum/geminiNative';
import { docSumToolsEnabled, summaryKeys } from './docsum/runtime';
import { isRotatable, markLimited } from './keyPool';
import { driveLooksConnected, warmDrive } from './drive';
import { createDriveNote } from './driveNotes';
import { sendText, telegramLooksConnected, warmTelegram } from './telegram';
import { splitForTelegram } from './briefCore';
import { upscNoteTitle } from './upscCore';
import {
  LectureDetail,
  friendlyGeminiError,
  generateWithRotation,
  lectureSystem,
  lectureUser,
  parseYouTubeUrl,
  titleFromNotes,
} from './lectureCore';

export interface LectureOptions {
  detail?: LectureDetail;
  /** "हिन्दी (देवनागरी)", "English", "Hinglish" ... */
  language?: string;
  focus?: string;
}

export interface LectureResult {
  title: string;
  text: string;
  url: string;
}

const todayLocal = () => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

/**
 * YouTube lecture ko Gemini se dekhwa kar notes banana.
 * Gemini link ko khud kholta hai (awaaz, slide, board), isliye video download nahi hota.
 * Kunjiyan baari-baari se aazmayi jaati hain, seema wali kunji ko aaram milta hai.
 */
export async function lectureNotesFromYouTube(
  settings: Settings,
  link: string,
  o: LectureOptions = {},
): Promise<LectureResult> {
  const ref = parseYouTubeUrl(link);
  if (!ref) throw new Error('यह यूट्यूब का वीडियो लिंक नहीं लगता। watch, youtu.be या shorts वाला लिंक दें।');
  if (!docSumToolsEnabled(settings)) {
    throw new Error('वीडियो नोट्स के लिए जेमिनी प्रोवाइडर और कम से कम एक एपीआई कुंजी चाहिए (सेटिंग में)।');
  }
  const keys = summaryKeys(settings);
  const language = o.language && !/same/i.test(o.language) ? o.language : 'Hindi (Devanagari script only, no Roman letters)';
  try {
    const out = await generateWithRotation(keys, {
      gen: key =>
        generate({
          key,
          model: settings.model,
          baseUrl: nativeBaseFrom(settings.baseUrl),
          system: lectureSystem(language),
          parts: [{ file_data: { file_uri: ref.url } }, { text: lectureUser(o.detail ?? 'standard', o.focus) }],
          maxOutputTokens: 16000,
          temperature: 0.2,
          mediaResolution: 'low',
          timeoutMs: 600_000,
        }),
      onLimited: (key, status, raw) => markLimited(settings.model, key, status, raw),
      isRotatable,
    });
    return { title: titleFromNotes(out.text, 'यूट्यूब लेक्चर'), text: out.text.trim(), url: ref.url };
  } catch (e: any) {
    throw new Error(friendlyGeminiError(e));
  }
}

export interface PublishResult {
  drive: 'saved' | 'skipped' | string;
  telegram: 'sent' | 'skipped' | string;
}

/**
 * Taiyar notes ko Drive ke "Prathama Notes" me note aur/ya Telegram ke Saved Messages me bhejna.
 * Video aur PDF dono ke notes ke liye. Har manzil alag se fail ho sakti hai.
 */
export async function publishNotes(a: {
  title: string;
  text: string;
  source?: string;
  drive?: boolean;
  telegram?: boolean;
}): Promise<PublishResult> {
  const res: PublishResult = { drive: 'skipped', telegram: 'skipped' };
  const body = a.source ? `${a.text.trim()}\n\nस्रोत: ${a.source}` : a.text.trim();
  await Promise.all([warmDrive().catch(() => {}), warmTelegram().catch(() => {})]);

  if (a.drive) {
    if (!driveLooksConnected()) res.drive = 'ड्राइव जुड़ा नहीं है';
    else {
      try {
        await createDriveNote({ title: upscNoteTitle(todayLocal(), a.title, 'नोट्स'), text: body });
        res.drive = 'saved';
      } catch (e: any) {
        res.drive = e?.message ?? 'ड्राइव में नहीं बना';
      }
    }
  }
  if (a.telegram) {
    if (!telegramLooksConnected()) res.telegram = 'टेलीग्राम जुड़ा नहीं है';
    else {
      try {
        for (const part of splitForTelegram(`${a.title}\n\n${body}`)) await sendText('me', part);
        res.telegram = 'sent';
      } catch (e: any) {
        res.telegram = e?.message ?? 'टेलीग्राम पर नहीं गया';
      }
    }
  }
  return res;
}

export const publishLine = (r: PublishResult): string =>
  [
    r.drive === 'saved' ? 'ड्राइव में नोट बना' : r.drive !== 'skipped' ? `ड्राइव: ${r.drive}` : '',
    r.telegram === 'sent' ? 'टेलीग्राम पर भेजा' : r.telegram !== 'skipped' ? `टेलीग्राम: ${r.telegram}` : '',
  ]
    .filter(Boolean)
    .join(' · ');
