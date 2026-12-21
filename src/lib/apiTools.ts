import AsyncStorage from '@react-native-async-storage/async-storage';
import type { ExecuteResult, ToolDef } from '../api/openai';

export const IPSTACK_KEY = 'apitools.ipstack';
export const APIS = [
  { id: 'ip', label: 'IP lookup', hint: 'IP address (khali = apna)' },
  { id: 'dictionary', label: 'Dictionary', hint: 'English word' },
  { id: 'books', label: 'Books', hint: 'Book ya author' },
  { id: 'weather', label: 'Weather', hint: 'Shehar' },
];

async function get(url: string): Promise<any> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 8000);
  try {
    const r = await fetch(url, { signal: ctl.signal });
    if (!r.ok) throw new Error(r.status === 404 ? 'Kuch nahi mila.' : `API error ${r.status}`);
    return await r.json();
  } finally { clearTimeout(t); }
}
const enc = encodeURIComponent;

export async function runApi(api: string, query: string): Promise<string> {
  const q = query.trim();
  try {
    if (api === 'ip') {
      const key = await AsyncStorage.getItem(IPSTACK_KEY);
      if (!key) return 'ipstack key Settings › API Tools me daalein.';
      if (q && !/^[0-9a-fA-F.:]+$/.test(q)) return 'Sahi IP address dein.';
      const d = await get(`https://api.ipstack.com/${q || 'check'}?access_key=${enc(key)}`);
      if (d.error) return `ipstack: ${d.error.info ?? d.error.type}`;
      if (!d.country_name) return 'Is IP ki location nahi mili.';
      return `IP ${d.ip} (${d.type})\n${[d.city, d.region_name, d.country_name].filter(Boolean).join(', ')}\nLat/Long: ${d.latitude}, ${d.longitude}\nYe andaazan location hai, exact pata nahi.`;
    }
    if (!q) return 'Kya dhoondhna hai?';
    if (api === 'dictionary') {
      const d = await get(`https://api.dictionaryapi.dev/api/v2/entries/en/${enc(q)}`);
      return d[0].meanings.slice(0, 3).map((m: any) => `${m.partOfSpeech}: ${m.definitions[0].definition}`).join('\n');
    }
    if (api === 'books') {
      const d = await get(`https://openlibrary.org/search.json?q=${enc(q)}&limit=5&fields=title,author_name,first_publish_year`);
      return d.docs.map((b: any) => `${b.title} — ${b.author_name?.[0] ?? '?'} (${b.first_publish_year ?? '?'})`).join('\n') || 'Kuch nahi mila.';
    }
    if (api === 'weather') {
      const p = (await get(`https://geocoding-api.open-meteo.com/v1/search?count=1&name=${enc(q)}`)).results?.[0];
      if (!p) return 'Shehar nahi mila.';
      const c = (await get(`https://api.open-meteo.com/v1/forecast?latitude=${p.latitude}&longitude=${p.longitude}&current=temperature_2m,relative_humidity_2m,wind_speed_10m`)).current;
      return `${p.name}, ${p.country}: ${c.temperature_2m}°C, nami ${c.relative_humidity_2m}%, hawa ${c.wind_speed_10m} km/h (Open-Meteo)`;
    }
    return 'Unknown API.';
  } catch (e: any) { return `Error: ${e?.message ?? e}`; }
}

export const API_TOOL_DEFS = [{ type: 'function', function: {
  name: 'use_api', description: 'IP address geolocation (ip), English dictionary, book search, or current weather.',
  parameters: { type: 'object', properties: { api: { type: 'string', enum: APIS.map(a => a.id) }, query: { type: 'string', description: 'IP, word, book or city. Empty for own IP.' } }, required: ['api'] },
} }] as ToolDef[];
export const executeApiTool = async (args: any): Promise<ExecuteResult> => ({ content: await runApi(String(args?.api ?? ''), String(args?.query ?? '')) });
