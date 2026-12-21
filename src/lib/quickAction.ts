/**
 * Instant path for the simplest spoken action: "YouTube kholo", "open WhatsApp".
 * No model round-trip is needed to open a well-known app, so it is done in well
 * under a second. Anything more than "open <known app>" returns null and goes
 * to the model as usual.
 */

const APPS: Record<string, string> = {
  youtube: 'com.google.android.youtube',
  'you tube': 'com.google.android.youtube',
  यूट्यूब: 'com.google.android.youtube',
  यूटयूब: 'com.google.android.youtube',
  whatsapp: 'com.whatsapp',
  'whats app': 'com.whatsapp',
  व्हाट्सएप: 'com.whatsapp',
  व्हाट्सऐप: 'com.whatsapp',
  वॉट्सएप: 'com.whatsapp',
  instagram: 'com.instagram.android',
  इंस्टाग्राम: 'com.instagram.android',
  chrome: 'com.android.chrome',
  क्रोम: 'com.android.chrome',
  gmail: 'com.google.android.gm',
  जीमेल: 'com.google.android.gm',
  maps: 'com.google.android.apps.maps',
  'google maps': 'com.google.android.apps.maps',
  मैप्स: 'com.google.android.apps.maps',
  photos: 'com.google.android.apps.photos',
  'google photos': 'com.google.android.apps.photos',
  फोटोज: 'com.google.android.apps.photos',
  telegram: 'org.telegram.messenger',
  टेलीग्राम: 'org.telegram.messenger',
  facebook: 'com.facebook.katana',
  फेसबुक: 'com.facebook.katana',
  settings: 'com.android.settings',
  सेटिंग: 'com.android.settings',
  सेटिंग्स: 'com.android.settings',
  'play store': 'com.android.vending',
  'प्ले स्टोर': 'com.android.vending',
  spotify: 'com.spotify.music',
  स्पॉटिफाई: 'com.spotify.music',
};

const OPEN_VERB = /(^|\s)(kholo|khol|kholna|open|launch|chalu|start|chalao|chala|खोलो|खोल|ओपन|चालू|चलाओ|चला)(?=\s|$)/i;

const FILLER = new Set([
  'please', 'plz', 'zara', 'jara', 'mujhe', 'ek', 'baar', 'karo', 'kar', 'do', 'de', 'dena', 'dijiye',
  'kijiye', 'kariye', 'ko', 'ka', 'app', 'application', 'abhi', 'ji', 'the', 'my', 'me',
  'एप', 'ऐप', 'ऐप्प', 'करो', 'कर', 'दो', 'दीजिए', 'कीजिए', 'को', 'जरा', 'ज़रा', 'प्लीज', 'मुझे', 'अभी', 'जी', 'एक', 'बार',
]);

export function parseQuickOpen(text: string): { pkg: string; name: string } | null {
  const cleaned = text
    .toLowerCase()
    .replace(/[.,!?।"'“”]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned || cleaned.split(' ').length > 8) return null;
  if (!OPEN_VERB.test(` ${cleaned}`)) return null;

  const rest = cleaned
    .replace(new RegExp(OPEN_VERB.source, 'gi'), ' ')
    .split(' ')
    .filter(w => w && !FILLER.has(w))
    .join(' ')
    .trim();
  const pkg = APPS[rest];
  return pkg ? { pkg, name: rest } : null;
}

/** True when an automation tool's JSON envelope says it worked. */
export function toolEnvelopeOk(content: string): boolean {
  try {
    return JSON.parse(content)?.ok === true;
  } catch {
    return false;
  }
}
