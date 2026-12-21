/**
 * Voice mode + Action Mode: the owner asks the phone to DO something
 * ("YouTube kholo", "WhatsApp pe bhej do"). The spoken part should be as short as
 * Gemini Live's: nothing while the phone works, then a tiny "haan, ho gaya".
 */

/** Appended after AUTOMATION_SYSTEM_PROMPT, so it wins over rules 11 and 12 for speech. */
export const VOICE_ACTION_PROMPT =
  'VOICE + ACTION (overrides rules 11 and 12 for what you SAY): while you are working, write NO text, only tool calls. ' +
  'When the task is done, reply with ONLY a tiny spoken confirmation of 2 to 5 words in the user\'s language, ' +
  'for example "हाँ, हो गया।", "खुल गया।", "भेज दिया।". Never list the steps, apps or screens you used. ' +
  'If it failed or you need the user, say that in one short sentence (under 12 words). ' +
  'EXCEPTION: when the user asked you to find out or report something (what ChatGPT or another app said, a value on screen), ' +
  'say that result in 1-3 short sentences in your own words instead of the tiny confirmation. ' +
  'When you have started ad skipping, say only that the song is playing and ads will be skipped. ' +
  'For an ordinary question that needs no phone action, answer normally in 1-3 short sentences.';

const ACTION_REQUEST_RE =
  /\b(open|khol|kholo|khol do|chalu|launch|start|play|chala|chalao|type|likh|likho|tap|click|scroll|search|dhund|dhundo|send|bhej|bhejo|pucho|puch|poocho|lagao|laga|call|band|install|delete|hata|hatao|download|turn on|turn off|on kar|off kar)\b|ओपन|पूछ|लगा|खोल|खुल|चालू|चला|लिख|क्लिक|टैप|स्क्रॉल|सर्च|ढूं|भेज|बंद|डिलीट|इंस्टॉल|कॉल|डाउनलोड|हटा/i;

/** Does this spoken request ask the phone to perform an action? */
export function looksLikeActionRequest(text: string): boolean {
  return ACTION_REQUEST_RE.test(text);
}

/**
 * Between tool calls the model may still produce a few words. Spoken aloud they
 * are noise ("ab main YouTube khol raha hoon…"). With `hold` on, text is kept back;
 * a tool call throws it away, and only the text of the final round is released.
 * With `hold` off every delta passes straight through (normal streaming speech).
 */
export function createNarrationGate(hold: boolean, emit: (delta: string) => void) {
  let buffered = '';
  let toolsRan = false;
  return {
    delta(d: string) {
      if (!hold) emit(d);
      else buffered += d;
    },
    toolStart() {
      buffered = '';
      toolsRan = true;
    },
    done() {
      const out = buffered;
      buffered = '';
      if (!hold) return;
      // Tools ran but the model said nothing: do not leave the owner in silence.
      if (out) emit(out);
      else if (toolsRan) emit('हो गया।');
    },
  };
}
