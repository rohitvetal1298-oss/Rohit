/**
 * Link helpers that work with no screen and no browser.
 *
 * Telegram is read through its API (GramJS), so a link in a chat never has to
 * be "clicked": it only has to be found in the message and then fetched over
 * HTTP. Two things used to get in the way:
 *   1. a link hidden behind words ("click here") lives in the message's
 *      `entities`, not in its text, so it was never shown to the model;
 *   2. t.me post links are a JavaScript shell; the plain-HTML copy is /s/.
 */

const URL_RE = /https?:\/\/[^\s<>"')\]]+/gi;
const TRAILING = /[.,;:!?)\]}»”’]+$/;

export interface TgEntityLike {
  /** GramJS: MessageEntityTextUrl carries `url`; MessageEntityUrl has offset+length only. */
  url?: string;
  offset?: number;
  length?: number;
  className?: string;
}

function clean(u: string): string {
  return u.replace(TRAILING, '');
}

/** All http(s) links in a message: those in the text, then those hidden behind words. */
export function extractUrls(text: string | undefined, entities?: TgEntityLike[] | null): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (u: string | undefined) => {
    if (!u) return;
    const c = clean(u.trim());
    if (!/^https?:\/\//i.test(c) || seen.has(c)) return;
    seen.add(c);
    out.push(c);
  };

  const t = text ?? '';
  for (const m of t.matchAll(URL_RE)) add(m[0]);

  for (const e of entities ?? []) {
    if (e?.url) {
      add(e.url); // hidden link behind text
    } else if (
      typeof e?.offset === 'number' &&
      typeof e?.length === 'number' &&
      /Url$/.test(e.className ?? '')
    ) {
      const piece = t.slice(e.offset, e.offset + e.length);
      add(/^https?:\/\//i.test(piece) ? piece : undefined);
    }
  }
  return out;
}

/**
 * https://t.me/<channel>/<id>  ->  https://t.me/s/<channel>/<id>
 * The /s/ form is plain server-rendered HTML for PUBLIC channels, so a normal
 * HTTP GET reads it even when the screen is locked. Private links (t.me/c/…,
 * invite links t.me/+…, t.me/joinchat/…) cannot be read this way.
 */
export function readableUrl(url: string): string {
  const m = url.match(/^https?:\/\/(?:t\.me|telegram\.me)\/([A-Za-z0-9_]{4,32})\/(\d+)(?:[/?#].*)?$/i);
  if (m && !/^(s|c|joinchat|addstickers|share|proxy|socks|iv)$/i.test(m[1])) {
    return `https://t.me/s/${m[1]}/${m[2]}`;
  }
  return url;
}

/** True for Telegram links that need the user's own account (cannot be fetched anonymously). */
export function isPrivateTelegramLink(url: string): boolean {
  return /^https?:\/\/(?:t\.me|telegram\.me)\/(?:c\/|\+|joinchat\/)/i.test(url);
}
