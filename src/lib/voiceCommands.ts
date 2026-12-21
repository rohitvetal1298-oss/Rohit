/** Explicit spoken commands that switch the active voice transport to Gemini Live. */
export function isGeminiLiveSwitchCommand(value: string): boolean {
  const text = value.toLowerCase()
    .replace(/[.,!?।;:]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const mentionsGemini = /gemini\s*live|जेमिनी\s*(लाइव|लाईव्ह)/.test(text);
  if (!mentionsGemini) return false;
  const englishAction = /\b(?:switch|change|go|move)\s+(?:to\s+)?(?:gemini\s*live)\b/.test(text)
    || /\b(?:start|activate)\s+(?:gemini\s*live)\b/.test(text);
  const romanHindiAction = /\b(par|pe|mein|me)\b.*\b(switch|jao|chalo|chalu|shuru|start|on|karo|kar\s*do)\b/.test(text)
    || /\bgemini\s*live\b.*\b(chalu|shuru|start|on)\b/.test(text);
  const devanagariAction = /(पर|पे|में|वर).*(स्विच|जाओ|जा|चलो|चालू|शुरू|करो|करा|कर दो|करा)/.test(text)
    || /जेमिनी\s*(लाइव|लाईव्ह).*(चालू|शुरू|स्विच)/.test(text)
    || /(स्विच|चालू|शुरू).*(जेमिनी\s*(लाइव|लाईव्ह))/.test(text);
  return englishAction || romanHindiAction || devanagariAction;
}

export type VoiceEngineName = 'standard' | 'gemini' | 'jarvis';

// "Gemini" as speech recognisers spell it in English, Roman Hindi and Devanagari.
const GEMINI_NAME = /\b(gemini|gemni|jemini|jaimini|geminai|jiminy|jemni)\b|जेमिनी|जैमिनी|जमीनी|जमिनी|जेमनी|जेमिनाई|जेमिनाय|जैमनी|जेमिनि/;
// "call / hand over to / bring up" in English and Hindi.
const CALL_VERBS =
  /\b(call|open|bring|get|hand\s*over|handover|pass|give|transfer|connect|put|bulao|bula|bulaao|bulana|bulalo|kholo|khol|lagao|laga|lao|laao|de\s*do|dedo|do|saunp|saump|sompo|uthao|utha|chalao|chala|chalu|shuru|start|on|karo|kar\s*do|kar\s*de|karde)\b|बुलाओ|बुला|बुलाइए|खोलो|खोल|लगाओ|लगा|लाओ|ला\s*दो|दे\s*दो|दे\s*दीजिए|दो|सौंप|सौंपो|हैंड\s*ओवर|हैंडओवर|उठाओ|चलाओ|चालू|शुरू|ऑन|करो|कर\s*दो|कर\s*दे/;
const LIVE_WORD = /\blive\b|लाइव|लाईव|लाईव्ह/;

/** "Gemini Live ko bulao", "jamini live ko hand over karo", "gemini ko de do"... */
export function isGeminiHandOverCommand(value: string): boolean {
  const text = value.toLowerCase()
    .replace(/\u093c/g, '')
    .replace(/[.,!?।;:'"“”]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text || text.split(' ').length > 14) return false;
  if (!GEMINI_NAME.test(text)) return false;
  // "Gemini Live connect nahi ho raha" / "kya hai" are questions or complaints, not commands.
  if (/\b(nahi|nahin|kya|kyu|kyun|kaise|kaun|why|what|how|not|isn't|doesn't)\b|नहीं|क्या|क्यों|कैसे/.test(text)) return false;
  return CALL_VERBS.test(text) && (LIVE_WORD.test(text) || /\b(ko|ke|ko\s*hi)\b|को|के/.test(text));
}

// "Jarvis live" / "GPT live" as a recogniser may spell it. The name must sit right next to
// the word live (optionally with vali/wala), so "Jarvis, Gemini live ko bulao" - where Jarvis
// only addresses the assistant - still means Gemini.
const JARVIS_LIVE_NAME =
  /(?:\b(?:jarvis|jarvish|jarwis|jarvice|jarviz|garvis|gpt|chat\s*gpt|chatgpt)\b|जार्विस|जारविस|जर्विस|जार्विश|ज़ार्विस|जार्वीस|जार्विज|जीपीटी|जी\s*पी\s*टी)\s+(?:(?:vali|wali|wala|wale|ki|ka|ke|वाली|वाला|वाले|की|का|के)\s+)?(?:live|लाइव|लाईव|लाईव्ह)/;
const LIVE_THEN_JARVIS =
  /(?:\blive|लाइव|लाईव)\s+(?:mode\s+|मोड\s+)?(?:\b(?:jarvis|jarvish|jarwis|jarvice|jarviz|garvis|gpt)\b|जार्विस|जारविस|जर्विस|जार्विश|जीपीटी)/;

/**
 * "Jarvis live ko bulao", "jarvis live par jao", "gpt wali live chalu karo"...
 * Same safety rules as the Gemini hand-over: short sentence, a real do-it verb, and
 * never a question or complaint ("Jarvis live kya hai", "jarvis live nahi chal raha").
 */
export function isJarvisLiveCommand(value: string): boolean {
  const text = clean(value);
  if (!text || text.split(' ').length > 14) return false;
  const named = JARVIS_LIVE_NAME.test(text) || (!GEMINI_NAME.test(text) && LIVE_THEN_JARVIS.test(text));
  if (!named) return false;
  if (/\b(nahi|nahin|kya|kyu|kyun|kaise|kaun|why|what|how|not|isn't|doesn't)\b|नहीं|क्या|क्यों|कैसे/.test(text)) return false;
  return CALL_VERBS.test(text) || SWITCH_VERBS.test(text);
}

const clean = (value: string): string =>
  value.toLowerCase()
    .replace(/\u093c/g, '') // nukta: ज़ -> ज, so spelling variants match
    .replace(/[.,!?।;:'"“”]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

// The Android recogniser path, however a speech recogniser happens to spell it.
const STANDARD_WORDS =
  /\b(standard|stander|normal|regular|android|andriod|recogni[sz]er|google\s*(voice|stt|speech))\b|स्टैंडर्ड|स्टैन्डर्ड|स्टेंडर्ड|स्टैंडर्ट|नॉर्मल|नार्मल|एंड्रॉइड|एंड्रॉयड|एन्ड्रॉइड|एंड्रोइड|एंड्राइड|रिकग्नाइजर|रिकॉग्नाइजर|रेकग्नाइजर|रिकग्नाइसर|गूगल\s*(वॉइस|वॉयस|वोइस|स्टे?ट)|सामान्य|नॉर्मल/;
const OTHER_WORDS =
  /\b(other|another|second|different|doosr[ae]|doosri|dusr[ae]|dusri|duje)\b|दूसर[ेीा]|दुसर[ेीा]|दुसऱ्या|अन्य|दूजे/;
const MODE_WORDS = /\b(mode|live|voice)\b|मोड|लाइव|लाईव|वॉइस|वॉयस|वोइस/;
// A real "do it now" verb. Bare particles such as पर / on are not enough here,
// so a sentence that merely mentions a mode does not switch it.
const SWITCH_VERBS =
  /\b(switch|change|go|move|jao|jaao|jana|chalo|chalu|shuru|start|karo|kar\s*do|kar\s*lo|badlo|badal|ho\s*ja[oy]o?)\b|स्विच|बदल|चेंज|जाओ|जायो|जाइए|जाना|चलो|चालू|शुरू|करो|कर\s*दो|कर\s*लो|कर\s*ले|करा|हो\s*जा|हो\s*जाओ|हो\s*जायो/;

/**
 * Which voice engine did the person ask for in this sentence?
 *  - "Gemini Live par switch karo"            -> 'gemini'
 *  - "Standard voice / Android recognizer par jao" -> 'standard'
 *  - "dusre live mode par switch ho jao"      -> the one that is not active now
 * Returns null for ordinary speech. Long sentences are ignored on purpose, so
 * a normal question that happens to contain these words is never hijacked.
 */
export function parseVoiceEngineSwitch(value: string, current: VoiceEngineName): VoiceEngineName | null {
  const text = clean(value);
  if (!text || text.split(' ').length > 14) return null;
  if (isJarvisLiveCommand(value)) return 'jarvis';
  if (isGeminiLiveSwitchCommand(value) || isGeminiHandOverCommand(value)) return 'gemini';
  const mentionsGemini = GEMINI_NAME.test(text);
  if (!SWITCH_VERBS.test(text)) return null;
  if (!mentionsGemini && STANDARD_WORDS.test(text)) return 'standard';
  if (OTHER_WORDS.test(text) && MODE_WORDS.test(text)) {
    // Between the two original modes, as before; from Jarvis go back to Gemini Live.
    return current === 'gemini' ? 'standard' : 'gemini';
  }
  return null;
}

/* ------------------------------ hold / resume ------------------------------ */

export type HoldCommand = 'hold' | 'resume' | 'resume_repeat';

// How a recogniser may spell the assistant's name.
const JARVIS_NAME =
  /\b(jarvis|jarvish|jarwis|jarvice|jarviz|garvis)\b|जार्विस|जारविस|जर्विस|जार्विश|जारविश|ज़ार्विस|जार्वीस|जार्विज|प्रथम|\bpratham\b/;
// "wait a bit / stay quiet": the assistant keeps the call open but stops answering.
const HOLD_WORDS =
  /\b(ruko|ruk\s*jao|ruk\s*ja|rukiye|ruk\s*jaiye|ruk\s*jaye|ruk\s*jana|ek\s*(minute|min|second|sec|minat)|thodi\s*der|thoda\s*ruko|chup|chup\s*raho|shant|abhi\s*mat\s*bolo|mat\s*bolo|wait|hold\s*on|hold|be\s*quiet|stay\s*quiet|quiet|pause|stop\s*talking)\b|रुको|रुक\s*जाओ|रुक\s*जा|रुकिए|रुकिये|रुक\s*जाइए|रुक\s*जाइये|रुक\s*जाना|ठहरो|ठहरिए|ठहरिये|ठहर\s*जाओ|इंतजार\s*करो|एक\s*(मिनट|मिनिट|सेकंड|सेकण्ड)|थोड़ी\s*देर|थोड़ा\s*रुको|चुप|चुप\s*रहो|शांत|अभी\s*मत\s*बोलो|मत\s*बोलो/;
// "do not stop": must never be taken as a hold.
const NOT_HOLD = /\b(ruko\s*mat|mat\s*ruko|rukna\s*mat|mat\s*ruk|don'?t\s*(stop|wait))\b|रुको\s*मत|मत\s*रुको|रुकना\s*मत/;
const RESUME_WORDS =
  /\b(bolo|bol|boliye|bolna|kaho|kahiye|batao|aao|aa\s*jao|wapas|vapas|resume|continue|start|suno|sun|haan|han|ji|ab|kya|hello|jaago|uth|speak|talk|go\s*ahead|back|sunai|sun\s*rahe)\b|बोलो|बोल|बोलिए|कहो|कहिए|बताओ|आओ|आ\s*जाओ|वापस|सुनो|हाँ|हां|जी|अब|क्या|जागो|उठो|सुनाई/;
// "what were you saying": the assistant should pick up its last answer again.
const REPEAT_WORDS =
  /\b(kya\s*(keh|kah|kaha|kahe|bol|bola|bole)\s*(rahe|raha|rahi)?\s*(the|thi|ho)?|kya\s*kaha|kahan\s*tak|phir\s*se|dobara|dubara|repeat|what\s*were\s*you\s*saying|you\s*were\s*saying|continue)\b|क्या\s*(कह|कहा|बोल|बोला)|कहाँ\s*तक|फिर\s*से|दोबारा|दुबारा/;

/**
 * Hold / resume by voice, for Standard and Gemini Live alike.
 *
 *  - "ruko", "thodi der ruk jao", "ek minute", "wait", "chup raho"   -> 'hold'
 *  - "bolo Jarvis", "ab bolo Jarvis", "Jarvis suno", "Jarvis wapas aao" -> 'resume'
 *  - "Jarvis kya keh rahe the", "Jarvis phir se bolo"                -> 'resume_repeat'
 *
 * Only short sentences count, so a normal question that happens to contain
 * "wait" or "ek minute" is never hijacked. A resume always needs the name.
 */
export function parseHoldCommand(value: string): HoldCommand | null {
  const text = clean(value);
  if (!text || text.split(' ').length > 8) return null;
  // "Jarvis live start karo" is a mode switch, never a resume.
  if (isJarvisLiveCommand(value)) return null;
  const hasName = JARVIS_NAME.test(text);
  const hold = HOLD_WORDS.test(text) && !NOT_HOLD.test(text);
  if (hasName && !hold && RESUME_WORDS.test(text)) {
    return REPEAT_WORDS.test(text) ? 'resume_repeat' : 'resume';
  }
  if (hasName && !hold && text.split(' ').length <= 3) return 'resume'; // just "Jarvis?"
  if (hold) return 'hold';
  return null;
}


/**
 * "Stop" as a command to LEAVE: close live mode and the app, so the wake word can
 * start it again. Only a short utterance made of nothing but the command counts,
 * so "stop the music on YouTube" or "bas ek minute" never closes the app.
 * "Ruko" / "wait" stay a hold (see parseHoldCommand).
 */
const EXIT_CORE =
  /^(?:(?:ok|okay|ab|abhi|please|plz|bas|jarvis|प्रथम|ओके|अब|अभी|प्लीज)\s+)*(?:stop|exit|quit|close|goodbye|bye|स्टॉप|स्टाप|स्टोप|एग्जिट|बाहर\s*निकलो|बस|बस\s*करो|बस\s*कर\s*दो|बंद\s*करो|बंद\s*कर\s*दो|बंद|band\s*karo|band\s*kar\s*do|band|bas\s*karo|bas\s*kar\s*do|bas|bahar\s*nikalo|bahar\s*niklo|app\s*band\s*karo|ऐप\s*बंद\s*करो|एप\s*बंद\s*करो)(?:\s+(?:it|now|please|karo|kar\s*do|करो|कर\s*दो|अब|प्लीज|jarvis|जार्विस))*$/;

export function isExitCommand(value: string): boolean {
  // "stop stop" is still one command
  const text = clean(value).split(' ').filter((w, i, a) => i === 0 || w !== a[i - 1]).join(' ');
  if (!text || text.split(' ').length > 5) return false;
  return EXIT_CORE.test(text);
}
