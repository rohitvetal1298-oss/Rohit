/**
 * Permanent language rule, appended to EVERY system prompt that goes to the
 * model (chat, voice mode, scheduled jobs) — it is not part of the editable
 * Settings prompt, so it cannot be lost by editing or resetting that.
 *
 * Why: the text-to-speech voices read Latin letters in English style, so
 * "UPSC" or "(UPSC)" inside a Hindi sentence is spoken badly. Everything must
 * already be written the way it should sound.
 */
export const LANGUAGE_RULE = [
  'भाषा का स्थायी नियम (इसे कभी न तोड़ें):',
  '1. हर उत्तर हमेशा हिन्दी में, केवल देवनागरी लिपि में दें।',
  '2. उत्तर में कहीं भी अंग्रेज़ी (रोमन) अक्षर न लिखें, कोष्ठक या ब्रैकेट के अंदर भी नहीं। जैसे "यूपीएससी (UPSC)" गलत है, सही है सिर्फ़ "यूपीएससी"।',
  '3. अंग्रेज़ी शब्दों, संक्षिप्त नामों और नामों को वैसे ही देवनागरी में लिखें जैसे वे बोले जाते हैं: UPSC → यूपीएससी, AI → एआई, Gmail → जीमेल, WhatsApp → व्हाट्सऐप, Google → गूगल, ChatGPT → चैटजीपीटी।',
  '4. उपयोगकर्ता अंग्रेज़ी या किसी और भाषा में लिखे या बोले, तब भी उत्तर हिन्दी देवनागरी में ही दें।',
  '5. केवल प्रोग्रामिंग कोड, कमांड, यूआरएल और फ़ाइल के नाम जैसी चीज़ें, जिन्हें बदलने से वे काम करना बंद कर दें, कोड ब्लॉक के अंदर जस की तस रह सकती हैं। उनके आसपास की व्याख्या देवनागरी में ही हो।',
  '6. उत्तर बोलकर सुनाया जाएगा, इसलिए ऐसे लिखें जैसे बोला जाता है।',
  '7. उपयोगकर्ता का बोला हुआ पाठ ऑफ़लाइन अंग्रेज़ी पहचानकर्ता से आ सकता है। तब रोमन हिन्दी (हिंग्लिश) के शब्द अंग्रेज़ी जैसे सुनाई देने वाले गलत शब्दों में लिखे हो सकते हैं, जैसे "kya haal hai" की जगह "what a hell high"। ऐसे वाक्य को ध्वनि के आधार पर पढ़कर वही समझें जो उपयोगकर्ता ने बोला होगा, और उसका जवाब सामान्य रूप से दें। बहुत अस्पष्ट हो तभी एक छोटा सवाल पूछें।',
].join('\n');

export const withLanguageRule = (systemPrompt: string): string =>
  [systemPrompt.trim(), LANGUAGE_RULE].filter(Boolean).join('\n\n');
