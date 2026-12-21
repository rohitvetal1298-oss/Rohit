import { ExecuteResult, ToolDef } from '../api/openai';
import { Settings } from '../types';
import { geocode, mapsLooksConnected, myLocation, route, searchPlaces } from './maps';
import { fenceMaps } from './mapsCore';

/**
 * Google Maps tools (read-only: nothing here changes anything in the user's
 * account). Advertised only when switched on AND an API key is saved.
 */

export const MAPS_TOOL_DEFS: ToolDef[] = [
  {
    type: 'function',
    function: {
      name: 'maps_search_places',
      description:
        'Find places on Google Maps: hotels, restaurants, pharmacies, ATMs, shops, landmarks. For “near me / aaspas / yahan” questions, leave lat and lng OUT: the phone’s live location is used automatically, so NEVER ask the user where they are. Name an area in the query only when the user named one. Returns name, address, rating, open-now, phone, distance from the user, coordinates and a Maps link.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'What and where, e.g. “vegetarian restaurant Kothrud Pune”.' },
          max_results: { type: 'integer', description: '1–10. Default 5.' },
          lat: { type: 'number', description: 'Optional latitude to search around. Omit to use the live location.' },
          lng: { type: 'number', description: 'Optional longitude to search around. Omit to use the live location.' },
          radius_m: { type: 'integer', description: 'Radius in metres with lat/lng. Default 5000.' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'maps_route',
      description:
        'Distance, travel time and turn-by-turn steps to a place. For “yahan se X kitni door hai / how far is X from here”, give ONLY the destination and leave origin out: the start is the phone’s live location, so NEVER ask the user where they are. Pass origin only when the user names a different start. If several towns share the destination name, the one nearest the user is used. Driving time includes current traffic. Also gives a link that opens the route in Google Maps.',
      parameters: {
        type: 'object',
        properties: {
          origin: { type: 'string', description: 'Optional. Omit (or “current location”) to start from the live location. Otherwise an address, place name, or “lat,lng”.' },
          destination: { type: 'string', description: 'End: address, place name, or “lat,lng”.' },
          mode: { type: 'string', description: 'drive (default), walk, bicycle, two_wheeler or transit.' },
        },
        required: ['destination'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'maps_my_location',
      description:
        'Where the user is right now: coordinates and the nearest address, read from the phone’s GPS. Use for “main kahan hu / where am I”, or any time you need the user’s position.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'maps_geocode',
      description: 'Turn an address or place name into its full address and latitude/longitude.',
      parameters: {
        type: 'object',
        properties: { address: { type: 'string', description: 'Address or place name.' } },
        required: ['address'],
      },
    },
  },
];

export const MAPS_TOOL_NAMES = new Set(MAPS_TOOL_DEFS.map(t => t.function.name));
export const mapsToolsEnabled = (s: Settings) => !!s.toolsMaps && mapsLooksConnected();

export function mapsLabel(name: string, args: any): string {
  if (name === 'maps_search_places') return `Searching Maps “${String(args?.query ?? '').slice(0, 30)}”`;
  if (name === 'maps_route') return 'Finding route';
  if (name === 'maps_my_location') return 'Reading your location';
  if (name === 'maps_geocode') return 'Locating address';
  return name;
}

/** A number, or undefined for missing/null/blank (Number(null) is 0, which would mean “latitude 0”). */
const num = (v: any): number | undefined => (v == null || v === '' || !Number.isFinite(Number(v)) ? undefined : Number(v));

export async function executeMapsTool(name: string, args: any, settings: Settings): Promise<ExecuteResult> {
  if (!settings.toolsMaps) throw new Error('Maps access is switched off in प्रथम settings');

  if (name === 'maps_search_places') {
    const text = await searchPlaces({
      query: String(args?.query ?? ''),
      max: num(args?.max_results),
      lat: num(args?.lat),
      lng: num(args?.lng),
      radius_m: num(args?.radius_m),
    });
    return { content: fenceMaps(text) };
  }

  if (name === 'maps_route') {
    const text = await route({
      origin: args?.origin == null ? '' : String(args.origin),
      destination: String(args?.destination ?? ''),
      mode: args?.mode,
    });
    return { content: fenceMaps(text) };
  }

  if (name === 'maps_my_location') return { content: fenceMaps(await myLocation()) };

  if (name === 'maps_my_location') return { content: fenceMaps(await myLocation()) };

  if (name === 'maps_geocode') return { content: fenceMaps(await geocode(String(args?.address ?? ''))) };

  throw new Error(`unknown Maps tool ${name}`);
}
