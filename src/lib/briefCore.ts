/**
 * सुबह का करेंट अफेयर्स ब्रीफ: शुद्ध (pure) हिस्सा।
 *
 * यहाँ न नेटवर्क है, न React Native, इसलिए पूरा हिस्सा Jest में जाँचा जा सकता है।
 * नेटवर्क, मॉडल, ड्राइव और टेलीग्राम वाला हिस्सा morningBrief.ts में है।
 *
 * रास्ता: स्रोतों की RSS फ़ीड → ताज़ी और नई ख़बरें छाँटना → मॉडल से सिलेबस (सामान्य अध्ययन
 * एक से चार) के हिसाब से बाँटना → ड्राइव में नोट और टेलीग्राम पर संदेश।
 */

import { syllabusText } from './upscCore';

export interface BriefFeed {
  id: string;
  /** देवनागरी नाम, क्योंकि यही नोट और संदेश में दिखता है */
  label: string;
  url: string;
}

/**
 * ख़बरों के स्रोत। हर स्रोत अलग से विफल हो सकता है; एक के बंद होने पर बाक़ी से ब्रीफ बन जाता है।
 * द हिंदू और पीआईबी की फ़ीड के पते उनकी सार्वजनिक RSS सूची के हैं। संसद टीवी (पहले राज्यसभा
 * टीवी) की कोई पक्की ख़बर-फ़ीड नहीं मिली, इसलिए उसके लिए SANSAD_QUERY वाली वेब खोज चलती है।
 */
export const BRIEF_FEEDS: BriefFeed[] = [
  { id: 'hindu-national', label: 'द हिंदू राष्ट्रीय', url: 'https://www.thehindu.com/news/national/feeder/default.rss' },
  { id: 'hindu-editorial', label: 'द हिंदू संपादकीय', url: 'https://www.thehindu.com/opinion/editorial/feeder/default.rss' },
  { id: 'hindu-intl', label: 'द हिंदू अंतरराष्ट्रीय', url: 'https://www.thehindu.com/news/international/feeder/default.rss' },
  { id: 'hindu-economy', label: 'द हिंदू अर्थव्यवस्था', url: 'https://www.thehindu.com/business/Economy/feeder/default.rss' },
  { id: 'hindu-science', label: 'द हिंदू विज्ञान', url: 'https://www.thehindu.com/sci-tech/science/feeder/default.rss' },
  { id: 'hindu-env', label: 'द हिंदू पर्यावरण', url: 'https://www.thehindu.com/sci-tech/energy-and-environment/feeder/default.rss' },
  { id: 'pib', label: 'पीआईबी', url: 'https://pib.gov.in/RssMain.aspx?ModId=6&Lang=1&Regid=3' },
];

export const SANSAD_LABEL = 'संसद टीवी (राज्यसभा टीवी)';
export const SANSAD_QUERY = 'site:sansadtv.nic.in Rajya Sabha discussion special report';

export interface BriefItem {
  source: string;
  title: string;
  link: string;
  /** epoch ms; 0 अगर फ़ीड ने तारीख़ नहीं दी */
  at: number;
  summary: string;
}

/* --------------------------------- RSS ---------------------------------- */

const ENT: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', ndash: '–', mdash: '—', hellip: '…',
};

function decode(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&([a-z]+);/gi, (m, n) => ENT[n.toLowerCase()] ?? m);
}

/** CDATA खोलना, टैग हटाना, इकाइयाँ (entities) सुधारना, खाली जगह समेटना। */
export function cleanText(raw: string): string {
  const noCdata = raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  // एक बार decode करके टैग हटाओ, क्योंकि कई फ़ीड विवरण को &lt;p&gt; की तरह भेजती हैं।
  const once = decode(noCdata);
  const noTags = once.replace(/<[^>]*>/g, ' ');
  return decode(noTags).replace(/\s+/g, ' ').trim();
}

function tag(block: string, name: string): string {
  const m = block.match(new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`, 'i'));
  return m ? m[1] : '';
}

/** RSS 2.0 और Atom दोनों पढ़ता है। ख़राब या खाली पाठ पर खाली सूची लौटाता है, गिरता नहीं। */
export function parseRss(xml: string, source: string): BriefItem[] {
  if (!xml || typeof xml !== 'string') return [];
  const out: BriefItem[] = [];
  const blocks = xml.match(/<item\b[\s\S]*?<\/item>|<entry\b[\s\S]*?<\/entry>/gi) ?? [];
  for (const b of blocks) {
    const title = cleanText(tag(b, 'title'));
    let link = cleanText(tag(b, 'link'));
    if (!link) {
      const href = b.match(/<link\b[^>]*href=["']([^"']+)["']/i);
      link = href ? decode(href[1]).trim() : cleanText(tag(b, 'guid'));
    }
    if (!title || !/^https?:\/\//i.test(link)) continue;
    const dateRaw = cleanText(tag(b, 'pubDate') || tag(b, 'published') || tag(b, 'updated') || tag(b, 'dc:date'));
    const t = dateRaw ? Date.parse(dateRaw) : NaN;
    const summary = cleanText(tag(b, 'description') || tag(b, 'summary') || tag(b, 'content:encoded')).slice(0, 260);
    out.push({ source, title: title.slice(0, 220), link, at: Number.isFinite(t) ? t : 0, summary });
  }
  return out;
}

/* ------------------------- छाँटना, दोहराव हटाना --------------------------- */

const normTitle = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/**
 * ताज़ी ख़बरें: पिछले `hours` घंटे की (बिना तारीख़ वाली रखी जाती हैं), पहले देखे जा चुके
 * लिंक हटाकर, एक ही शीर्षक की दोहराई हुई प्रविष्टि हटाकर, नई से पुरानी क्रम में।
 */
export function pickFresh(
  items: BriefItem[],
  now: number,
  opts: { hours?: number; seen?: Iterable<string>; perSource?: number; max?: number } = {},
): BriefItem[] {
  const horizon = now - (opts.hours ?? 30) * 3_600_000;
  const seen = new Set(opts.seen ?? []);
  const titles = new Set<string>();
  const perSource = opts.perSource ?? 14;
  const count: Record<string, number> = {};
  const sorted = [...items].sort((a, b) => (b.at || now) - (a.at || now));
  const out: BriefItem[] = [];
  for (const it of sorted) {
    if (it.at && it.at < horizon) continue;
    if (seen.has(it.link)) continue;
    const key = normTitle(it.title);
    if (!key || titles.has(key)) continue;
    if ((count[it.source] ?? 0) >= perSource) continue;
    titles.add(key);
    count[it.source] = (count[it.source] ?? 0) + 1;
    out.push(it);
    if (out.length >= (opts.max ?? 60)) break;
  }
  return out;
}

/* --------------------------------- मॉडल ---------------------------------- */

export const BRIEF_SYSTEM = [
  'आप यूपीएससी सिविल सेवा के करेंट अफेयर्स के शिक्षक हैं। आपको सुबह की ख़बरों की एक क्रमांकित सूची मिलेगी। आपका काम उसमें से परीक्षा के काम की ख़बरें छाँटकर सामान्य अध्ययन एक से चार के हिसाब से बाँटना है।',
  '',
  'सिलेबस (इसी से मिलान करें):',
  syllabusText(),
].join('\n');

export function dateLabel(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** मॉडल को जाने वाला संदेश: निर्देश और क्रमांकित ख़बरें। */
export function buildBriefPrompt(items: BriefItem[], dateStr: string): string {
  const list = items
    .map((it, i) => `[${i + 1}] ${it.source} | ${it.title}${it.summary ? ` | ${it.summary}` : ''}`)
    .join('\n');
  return [
    `आज की तारीख़: ${dateStr}. नीचे ताज़ी ख़बरों की सूची है। सिर्फ़ इसी सूची से काम करें।`,
    '',
    'ब्रीफ का ढाँचा:',
    '1. चार हिस्से, इसी क्रम में: "सामान्य अध्ययन एक", "सामान्य अध्ययन दो", "सामान्य अध्ययन तीन", "सामान्य अध्ययन चार"। जिस हिस्से की कोई ख़बर न हो उसमें लिखें "आज कुछ नहीं"।',
    '2. हर ख़बर के लिए: एक पंक्ति की सुर्ख़ी, उसके अंत में स्रोत का क्रमांक चौकोर कोष्ठक में जैसे [3]; फिर "क्या हुआ" दो वाक्य में; "सिलेबस से संबंध" में ऊपर के सिलेबस की असली पंक्ति; "प्रीलिम्स तथ्य" छोटे बिंदुओं में; "मेन्स कोण" एक या दो वाक्य।',
    '3. कुल आठ से बारह ख़बरें चुनें। खेल, फ़िल्म, अपराध की ख़बरें और अटकलें छोड़ दें। सरकारी योजना, क़ानून, फ़ैसले, रिपोर्ट, सूचकांक, अंतरराष्ट्रीय समझौते, विज्ञान और पर्यावरण को प्राथमिकता दें।',
    '4. आख़िर में "आज का अभ्यास": एक प्रीलिम्स शैली का वस्तुनिष्ठ प्रश्न चार विकल्पों के साथ और एक मेन्स शैली का प्रश्न शब्द सीमा के साथ। उत्तर अलग से, सबसे नीचे।',
    '',
    'नियम:',
    '- तथ्य, तारीख़, आँकड़े और नाम सिर्फ़ सूची में लिखी बातों से लें। जो सूची में नहीं है वह अपनी याद से न जोड़ें। पक्का न हो तो लिखें "मूल स्रोत से मिला लें"।',
    '- सिर्फ़ सुर्ख़ी से जो साफ़ न हो, उसके बारे में अंदाज़ा न लगाएँ; वहाँ "विवरण के लिए स्रोत देखें" लिखें।',
    '- राजनीतिक मुद्दों पर किसी दल का पक्ष न लें।',
    '- कोई यूआरएल न लिखें, स्रोत की सूची अलग से जुड़ेगी।',
    '- पूरा उत्तर देवनागरी में, कोई रोमन अक्षर नहीं (क्रमांक के अंक और चौकोर कोष्ठक ठीक हैं)।',
    '',
    'ख़बरें:',
    list,
  ].join('\n');
}

/** मॉडल के उत्तर में जिन क्रमांकों का ज़िक्र है, उनके स्रोत नीचे जोड़ना। */
export function appendSources(text: string, items: BriefItem[]): string {
  const cited = new Set<number>();
  for (const m of text.matchAll(/\[(\d{1,3})\]/g)) {
    const n = Number(m[1]);
    if (n >= 1 && n <= items.length) cited.add(n);
  }
  if (!cited.size) return text.trim();
  const lines = [...cited]
    .sort((a, b) => a - b)
    .map(n => `[${n}] ${items[n - 1].source}: ${items[n - 1].link}`);
  return `${text.trim()}\n\nस्रोत\n${lines.join('\n')}`;
}

/** मॉडल न चले तो भी कुछ काम का मिले: स्रोत के हिसाब से सिर्फ़ सुर्ख़ियाँ। */
export function fallbackBrief(items: BriefItem[], dateStr: string, reason: string): string {
  const groups = new Map<string, BriefItem[]>();
  for (const it of items) groups.set(it.source, [...(groups.get(it.source) ?? []), it]);
  const body = [...groups.entries()]
    .map(([src, list]) => `${src}\n${list.slice(0, 8).map(i => `- ${i.title}\n  ${i.link}`).join('\n')}`)
    .join('\n\n');
  return [
    `करेंट अफेयर्स ${dateStr}`,
    `ध्यान दें: मॉडल से छँटाई नहीं हो पाई (${reason}), इसलिए सिर्फ़ सुर्ख़ियाँ हैं, सामान्य अध्ययन के हिसाब से बँटी नहीं।`,
    '',
    body,
  ].join('\n');
}

/* ------------------------------- टेलीग्राम ------------------------------- */

export const TG_LIMIT = 4000; // टेलीग्राम की सीमा 4096 है, थोड़ी जगह छोड़ी

/** लंबे पाठ को पैराग्राफ़ की सीमा पर टुकड़ों में काटना, हर टुकड़ा सीमा के भीतर। */
export function splitForTelegram(text: string, limit: number = TG_LIMIT): string[] {
  const t = text.trim();
  if (!t) return [];
  if (t.length <= limit) return [t];
  const parts: string[] = [];
  let cur = '';
  const push = () => {
    if (cur.trim()) parts.push(cur.trim());
    cur = '';
  };
  for (const para of t.split(/\n{2,}/)) {
    if (para.length > limit) {
      // बहुत लंबा पैराग्राफ़: पंक्तियों पर, फिर भी लंबा हो तो सीधे काट दो
      for (const line of para.split('\n')) {
        let rest = line;
        while (rest.length > limit) {
          if (cur.length) push();
          parts.push(rest.slice(0, limit));
          rest = rest.slice(limit);
        }
        if (cur.length + rest.length + 1 > limit) push();
        cur += (cur ? '\n' : '') + rest;
      }
      continue;
    }
    if (cur.length + para.length + 2 > limit) push();
    cur += (cur ? '\n\n' : '') + para;
  }
  push();
  return parts.length > 1 ? parts.map((p, i) => `(${i + 1}/${parts.length})\n${p}`).map(p => p.slice(0, 4096)) : parts;
}

export const SEEN_KEY = 'amitai:brief:seen:v1';
export const BRIEF_DAYS_KEY = 'amitai:brief:days:v1';
export const LAST_BRIEF_KEY = 'amitai:brief:last:v1';
export const BRIEF_SCHEDULE_TITLE = 'सुबह का करेंट अफेयर्स ब्रीफ';
export const BRIEF_SCHEDULE_PROMPT = 'सुबह का करेंट अफेयर्स ब्रीफ बनाओ (द हिंदू, पीआईबी, संसद टीवी)';

/** याद रखे हुए लिंक की सूची बढ़ती न जाए। */
export function trimSeen(prev: string[], added: string[], cap = 500): string[] {
  const merged = [...prev, ...added.filter(l => !prev.includes(l))];
  return merged.slice(-cap);
}
