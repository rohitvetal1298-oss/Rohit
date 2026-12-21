/**
 * "Ask me less" mode.
 *
 * When on (the default) the assistant does not stop to ask permission for
 * ordinary actions: sending a message or email, deleting a note, task, event or
 * file, replacing a file's text. Two things always still ask, whatever this
 * switch says: anything involving payments or money, and SHARING / sending /
 * uploading the user's personal photos. Opening or viewing photos needs no question. Passwords, OTPs and bank / payment screens are
 * stopped by the Android side separately and are not affected.
 */
let autoApprove = true;

export function configureApprovals(cfg: { autoApprove?: boolean }): void {
  autoApprove = cfg.autoApprove !== false;
}

export const isAutoApprove = (): boolean => autoApprove;

const MONEY =
  /\b(pay|paid|payment|payments|purchase|buy|bought|checkout|check\s*out|transfer|upi|bank|banking|rupees?|inr|usd|dollars?|wallet|invoice|subscribe|subscription|donat\w*|recharge)\b|₹|\$|€|पेमेंट|भुगतान|पैसे|पैसा|रुपये|रुपए|खरीद|ख़रीद|ट्रांसफर|बैंक|चंदा|रिचार्ज/i;

const PHOTO_WORD = /\b(photo|photos|picture|pictures|pics?|image|images|selfie|camera\s*roll)\b|फोटो|फ़ोटो|तस्वीर|सेल्फी/i;
const SHARE_WORD = /\b(send|share|upload|post|forward|email|mail|attach|publish|bhej\w*)\b|भेज|शेयर|अपलोड|पोस्ट|फॉरवर्ड/i;

/** True when an action described in words involves money or personal photos. */
export const touchesMoneyOrPhotos = (text: string): boolean =>
  MONEY.test(text) || (PHOTO_WORD.test(text) && SHARE_WORD.test(text));

/** Skip the on-screen question for this action? */
export const skipApproval = (describes: string = ''): boolean =>
  autoApprove && !touchesMoneyOrPhotos(describes);
