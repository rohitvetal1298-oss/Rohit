import { readKey, writeKey, loadSettings } from '../storage/store';
import { Settings } from '../types';
import { httpGet, webSearch } from '../api/tools';
import { runAgent } from '../api/openai';
import { keysFor } from './keyPool';
import { driveLooksConnected, warmDrive } from './drive';
import { createDriveNote } from './driveNotes';
import { sendText, telegramLooksConnected, warmTelegram } from './telegram';
import { upscNoteTitle } from './upscCore';
import { addSchedule, loadSchedules, parseWhen, removeSchedule, Schedule } from './schedules';
import {
  BRIEF_DAYS_KEY,
  BRIEF_FEEDS,
  BRIEF_SCHEDULE_PROMPT,
  BRIEF_SCHEDULE_TITLE,
  BRIEF_SYSTEM,
  BriefItem,
  LAST_BRIEF_KEY,
  SANSAD_LABEL,
  SANSAD_QUERY,
  SEEN_KEY,
  appendSources,
  buildBriefPrompt,
  dateLabel,
  fallbackBrief,
  parseRss,
  pickFresh,
  splitForTelegram,
  trimSeen,
} from './briefCore';

/**
 * सुबह का करेंट अफेयर्स ब्रीफ: पूरा रास्ता।
 *
 * 1. द हिंदू और पीआईबी की फ़ीड, और संसद टीवी की खोज, से ख़बरें लाना। हर स्रोत अलग से
 *    विफल हो सकता है।
 * 2. ताज़ी और पहले न भेजी गई ख़बरें छाँटना।
 * 3. एक ही मॉडल-कॉल से सामान्य अध्ययन एक से चार के हिसाब से बाँटना।
 * 4. ड्राइव ("Prathama Notes" फ़ोल्डर) में नोट और टेलीग्राम के "Saved Messages" में संदेश।
 *
 * शेड्यूल की गई सेटिंग में यह बिना ऐप खोले चलता है (scheduleTask.ts इसे बुलाता है), और
 * "अभी बनाओ" बटन से हाथ से भी। लौटाया गया छोटा सार नोटिफ़िकेशन में जाता है।
 */

export interface BriefResult {
  ok: boolean;
  /** नोटिफ़िकेशन और स्क्रीन के लिए एक छोटा सार */
  summary: string;
  items: number;
  driveSaved: boolean;
  telegramSent: boolean;
  problems: string[];
  text?: string;
}

async function loadSeen(): Promise<string[]> {
  try {
    const raw = await readKey(SEEN_KEY);
    const v = raw ? JSON.parse(raw) : [];
    return Array.isArray(v) ? v.filter(x => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

async function gather(problems: string[]): Promise<BriefItem[]> {
  const all: BriefItem[] = [];

  await Promise.all(
    BRIEF_FEEDS.map(async f => {
      try {
        const xml = await httpGet(f.url, 15000);
        const items = parseRss(xml, f.label);
        if (!items.length) problems.push(`${f.label}: फ़ीड खाली मिली`);
        all.push(...items);
      } catch (e: any) {
        problems.push(`${f.label}: ${e?.message ?? 'नहीं खुली'}`);
      }
    }),
  );

  try {
    const hits = await webSearch(SANSAD_QUERY, 6);
    for (const h of hits) {
      if (!/sansadtv\.nic\.in/i.test(h.url)) continue;
      all.push({ source: SANSAD_LABEL, title: h.title, link: h.url, at: 0, summary: (h.snippet ?? '').slice(0, 260) });
    }
  } catch (e: any) {
    problems.push(`${SANSAD_LABEL}: ${e?.message ?? 'खोज नहीं चली'}`);
  }

  return all;
}

/** एक बार मॉडल से पूछना, बिना औज़ारों के; जवाब का पाठ लौटाता है। */
function askModel(settings: Settings, userText: string): Promise<string> {
  return new Promise((resolve, reject) => {
    let answer = '';
    runAgent(
      {
        baseUrl: settings.baseUrl,
        apiKey: settings.apiKey,
        apiKeys: keysFor(settings),
        model: settings.model,
        messages: [{ id: 'brief', role: 'user', content: userText, createdAt: Date.now() }],
        systemPrompt: BRIEF_SYSTEM,
        temperature: 0.3,
        maxTokens: Math.max(settings.maxTokens, 6000),
        stream: false,
        reasoningEffort: 'low',
      },
      {
        onDelta: t => {
          answer += t;
        },
        onDone: text => resolve((text || answer).trim()),
        onError: err => reject(err instanceof Error ? err : new Error(String(err))),
      },
    );
  });
}

export const PRESTAGED_BRIEF_KEY = 'amitai:brief:prestage:v1';

/**
 * Nightly, read-only pre-stage for tomorrow's brief. Fetches and filters source headlines only;
 * it does not call the model, save to Drive, send Telegram, or mark links as seen.
 */
export async function prestageMorningBrief(now: number = Date.now()): Promise<{ date: string; items: number }> {
  const problems: string[] = [];
  const date = dateLabel(new Date(now + 86_400_000));
  const seen = await loadSeen();
  const raw = await gather(problems);
  const items = pickFresh(raw, now, { seen }).slice(0, 30);
  const payload = { date, stagedAt: now, items, problems: problems.slice(0, 8) };
  try { await writeKey(PRESTAGED_BRIEF_KEY, JSON.stringify(payload)); } catch { /* optional cache */ }
  return { date, items: items.length };
}

export async function runMorningBrief(settingsIn?: Settings, now: number = Date.now()): Promise<BriefResult> {
  const settings = settingsIn ?? (await loadSettings());
  const problems: string[] = [];
  const dateStr = dateLabel(new Date(now));

  await Promise.all([warmDrive().catch(() => {}), warmTelegram().catch(() => {})]);

  const seen = await loadSeen();
  let items: BriefItem[] = [];
  try {
    const stagedRaw = await readKey(PRESTAGED_BRIEF_KEY);
    const staged = stagedRaw ? JSON.parse(stagedRaw) : null;
    if (staged?.date === dateStr && Array.isArray(staged.items) && now - Number(staged.stagedAt) >= 0 && now - Number(staged.stagedAt) <= 36 * 3_600_000) {
      items = pickFresh(staged.items, now, { seen });
    }
  } catch { /* stale or malformed cache falls back to live sources */ }
  if (!items.length) {
    const raw = await gather(problems);
    items = pickFresh(raw, now, { seen });
  }
  if (!items.length) {
    return {
      ok: false,
      summary: `आज के लिए कोई नई ख़बर नहीं मिली।${problems.length ? ` ${problems.slice(0, 3).join('; ')}` : ''}`,
      items: 0,
      driveSaved: false,
      telegramSent: false,
      problems,
    };
  }

  let body: string;
  try {
    const needsKey = !settings.apiKey && !settings.baseUrl.includes('11434');
    if (needsKey) throw new Error('एपीआई कुंजी नहीं है');
    const text = await askModel(settings, buildBriefPrompt(items, dateStr));
    if (text.length < 200) throw new Error('उत्तर बहुत छोटा आया');
    body = `करेंट अफेयर्स ${dateStr}\n\n${appendSources(text, items)}`;
  } catch (e: any) {
    problems.push(`छँटाई: ${e?.message ?? 'विफल'}`);
    body = fallbackBrief(items, dateStr, e?.message ?? 'विफल');
  }

  let driveSaved = false;
  if (settings.toolsDrive && driveLooksConnected()) {
    try {
      await createDriveNote({ title: upscNoteTitle(dateStr, 'करेंट अफेयर्स ब्रीफ', 'सामान्य अध्ययन एक से चार'), text: body });
      driveSaved = true;
    } catch (e: any) {
      problems.push(`ड्राइव: ${e?.message ?? 'नोट नहीं बना'}`);
    }
  } else {
    problems.push('ड्राइव: जुड़ा नहीं है या सेटिंग में बंद है');
  }

  let telegramSent = false;
  if (settings.toolsTelegram && telegramLooksConnected()) {
    try {
      for (const part of splitForTelegram(body)) await sendText('me', part);
      telegramSent = true;
    } catch (e: any) {
      problems.push(`टेलीग्राम: ${e?.message ?? 'संदेश नहीं गया'}`);
    }
  } else {
    problems.push('टेलीग्राम: जुड़ा नहीं है या सेटिंग में बंद है');
  }

  // लिंक तभी "देखे हुए" गिने जाएँ जब ब्रीफ कहीं पहुँच गया हो, वरना कल दोबारा मौक़ा मिले।
  if (driveSaved || telegramSent) {
    try {
      await writeKey(SEEN_KEY, JSON.stringify(trimSeen(seen, items.map(i => i.link))));
    } catch {
      /* याद रखने में गड़बड़ ब्रीफ को नहीं रोकती */
    }
  }

  const where = [driveSaved ? 'ड्राइव में नोट' : '', telegramSent ? 'टेलीग्राम पर संदेश' : ''].filter(Boolean).join(' और ');
  const result: BriefResult = {
    ok: driveSaved || telegramSent,
    summary: where
      ? `${items.length} ख़बरें छाँटीं। ${where} तैयार।${problems.length ? ` कमियाँ: ${problems.slice(0, 2).join('; ')}` : ''}`
      : `ब्रीफ बना पर कहीं पहुँचा नहीं। ${problems.slice(0, 3).join('; ')}`,
    items: items.length,
    driveSaved,
    telegramSent,
    problems,
    text: body,
  };
  if (result.ok) {
    // hafte ki report ke "ब्रीफ किन दिनों बना" ke liye
    try {
      const raw = await readKey(BRIEF_DAYS_KEY);
      const days: string[] = raw ? JSON.parse(raw) : [];
      if (!days.includes(dateStr)) await writeKey(BRIEF_DAYS_KEY, JSON.stringify([...days, dateStr].slice(-120)));
    } catch {
      /* ignore */
    }
  }
  try {
    await writeKey(LAST_BRIEF_KEY, JSON.stringify({ at: now, ok: result.ok, summary: result.summary }));
  } catch {
    /* ignore */
  }
  return result;
}

export async function lastBriefStatus(): Promise<{ at: number; ok: boolean; summary: string } | null> {
  try {
    const raw = await readKey(LAST_BRIEF_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

/** अभी चालू "सुबह का ब्रीफ" शेड्यूल, अगर है। */
export async function findBriefSchedule(): Promise<Schedule | undefined> {
  return (await loadSchedules()).find(s => s.kind === 'brief');
}

/**
 * रोज़ाना `time` ("06:30") पर ब्रीफ चालू करना। पहले से हो तो उसे नए समय से बदल देता है,
 * ताकि दो ब्रीफ न बनें।
 */
export async function enableBriefSchedule(time: string, now: number = Date.now()): Promise<Schedule> {
  const t = time.trim();
  if (!/^\d{1,2}:\d{2}$/.test(t)) throw new Error('समय 06:30 की तरह लिखें');
  const parsed = parseWhen(`every day at ${t}`, now);
  if (!parsed.ok) throw new Error(parsed.error ?? 'समय समझ नहीं आया');
  const old = await findBriefSchedule();
  if (old) await removeSchedule(old.id);
  return addSchedule({
    title: BRIEF_SCHEDULE_TITLE,
    prompt: BRIEF_SCHEDULE_PROMPT,
    when: `every day at ${t}`,
    parsed,
    kind: 'brief',
    now,
  });
}

export async function disableBriefSchedule(): Promise<void> {
  const old = await findBriefSchedule();
  if (old) await removeSchedule(old.id);
}
