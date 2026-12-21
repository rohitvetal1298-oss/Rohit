import { NativeModules, Platform } from 'react-native';

/**
 * Website logins for the background web agent (Settings -> Web access -> Website logins).
 * The password goes to the native Android Keystore vault once and never comes back: the list only returns host + username.
 * Jarvis types a saved login only on an https page of EXACTLY that host, never sends it to Gemini, never logs it.
 */
export interface SavedWebLogin { host: string; username: string; updatedAt: number }

const native = () => (NativeModules as any).AmitWebAgent;

export const webLoginsAvailable = (): boolean => Platform.OS === 'android' && !!native()?.saveLogin;

/** `https://www.Example.com/login?x=1`, `example.com/path` -> `example.com`; anything that is not a website -> null. */
export function normalizeLoginHost(input: string): string | null {
  let s = String(input ?? '').trim();
  if (!s) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = `https://${s}`;
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    const h = u.hostname.toLowerCase().replace(/^www\./, '');
    return h.includes('.') && !/\s/.test(h) ? h : null;
  } catch { return null; }
}

/** Plain-language problem with the form values, or null when they can be saved. */
export function validateLoginForm(site: string, username: string, password: string): string | null {
  if (!normalizeLoginHost(site)) return 'Enter the website address, e.g. example.com';
  if (!username.trim()) return 'Enter the username or e-mail';
  if (!password) return 'Enter the password';
  return null;
}

export async function listWebLogins(): Promise<SavedWebLogin[]> {
  if (!webLoginsAvailable()) return [];
  try {
    const arr = JSON.parse(await native().listLogins());
    return Array.isArray(arr) ? arr.map((o: any) => ({ host: String(o.host), username: String(o.username), updatedAt: Number(o.updatedAt) || 0 })) : [];
  } catch { return []; }
}

/** Saves (or replaces) the login of a website. Resolves the host it was saved for. */
export async function saveWebLogin(site: string, username: string, password: string): Promise<string> {
  const problem = validateLoginForm(site, username, password);
  if (problem) throw new Error(problem);
  if (!webLoginsAvailable()) throw new Error('Website logins work only in the Android app.');
  return String(await native().saveLogin(normalizeLoginHost(site), username.trim(), password));
}

export async function removeWebLogin(site: string): Promise<boolean> {
  if (!webLoginsAvailable()) return false;
  try { return !!(await native().removeLogin(site)); } catch { return false; }
}
