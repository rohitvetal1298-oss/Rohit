import { NativeModules } from 'react-native';
import {
  GPlace,
  LatLng,
  TravelMode,
  directionsUrl,
  fmtLatLng,
  formatDistance,
  formatDuration,
  haversineKm,
  isHereWord,
  looksLikeMapsKey,
  nearestPlace,
  parseLatLng,
  summarizePlace,
  toTravelMode,
  waypoint,
} from './mapsCore';
import { getLiveLocation } from './location';

/**
 * Google Maps access. No sign-in and no token: the user's own API key, kept in
 * the same private on-device store as the Google tokens (not in Settings, so
 * never in a backup export or chat history).
 *
 * APIs used (enable them in the user's Google Cloud project):
 *   Places API (New), Routes API, Geocoding API.
 */

const native = NativeModules.AmitVoice;
const STORE = 'amitai:google:maps:v1';

let key: string | null = null;
let loaded = false;
const listeners = new Set<() => void>();

export const hasMapsStore = () => !!native?.saveJson && !!native?.loadJson;
export function onMapsChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
const emit = () => listeners.forEach(f => f());

async function load(): Promise<string | null> {
  if (loaded) return key;
  loaded = true;
  try {
    const raw = await native?.loadJson?.(STORE);
    if (raw) key = JSON.parse(raw)?.apiKey ?? null;
  } catch {}
  return key;
}

export async function mapsStatus(): Promise<{ connected: boolean }> {
  return { connected: !!(await load()) };
}
export const mapsLooksConnected = () => !!key;
export const warmMaps = () => load().then(() => emit());

export async function saveMapsKey(k: string): Promise<void> {
  const v = k.trim();
  if (!looksLikeMapsKey(v)) throw new Error('That does not look like a Google API key (starts with AIza…)');
  if (!hasMapsStore()) throw new Error('This build has no secure storage module');
  await native.saveJson(STORE, JSON.stringify({ apiKey: v }));
  key = v;
  loaded = true;
  emit();
}

export async function removeMapsKey(): Promise<void> {
  try {
    await native?.saveJson?.(STORE, '');
  } catch {}
  key = null;
  loaded = true;
  emit();
}

const NOT_CONNECTED = 'Google Maps is not set up. Ask the user to add their API key in Settings › Google Maps.';

async function call(url: string, init: { body?: any; fieldMask?: string } = {}): Promise<any> {
  const k = await load();
  if (!k) throw new Error(NOT_CONNECTED);
  const res = await fetch(url, {
    method: init.body ? 'POST' : 'GET',
    headers: {
      'X-Goog-Api-Key': k,
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init.fieldMask ? { 'X-Goog-FieldMask': init.fieldMask } : {}),
    },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  const j: any = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg: string = j?.error?.message ?? `HTTP ${res.status}`;
    if (res.status === 403 && /not been used|disabled|SERVICE_DISABLED/i.test(msg + JSON.stringify(j))) {
      throw new Error('That Google Maps API is not enabled in the user’s Google Cloud project. Enable Places API (New), Routes API and Geocoding API, then retry.');
    }
    if (res.status === 400 && /API key not valid/i.test(msg)) {
      throw new Error('The Maps API key is not valid. Ask the user to check it in Settings › Google Maps.');
    }
    if (res.status === 403) throw new Error(`Maps permission problem: ${msg} (check the key’s API restrictions)`);
    if (res.status === 429) throw new Error('Maps rate limit reached; try again in a minute.');
    throw new Error(`Maps: ${msg}`);
  }
  return j;
}

/* -------------------------------- actions -------------------------------- */

export async function searchPlaces(a: { query: string; max?: number; lat?: number; lng?: number; radius_m?: number }): Promise<string> {
  const q = a.query.trim();
  if (!q) throw new Error('say what to search for (query)');
  let lat = a.lat;
  let lng = a.lng;
  let where = '';
  if (!(Number.isFinite(lat) && Number.isFinite(lng))) {
    // No coordinates given: search around where the user is right now. If the phone
    // cannot say (no permission, GPS off) carry on with the words in the query alone.
    try {
      const me = await getLiveLocation();
      lat = me.lat;
      lng = me.lng;
      where = `Searched around your live location (${fmtLatLng(me)}${me.stale ? ', older fix' : ''}).\n`;
    } catch (e: any) {
      where = `(Live location unavailable: ${e?.message ?? 'unknown'})\n`;
    }
  }
  const body: any = { textQuery: q, maxResultCount: Math.min(Math.max(a.max ?? 5, 1), 10) };
  const hasCenter = Number.isFinite(lat) && Number.isFinite(lng);
  if (hasCenter) {
    // “near me” style asks must stay near: rank by distance and keep the radius tight.
    body.locationBias = {
      circle: {
        center: { latitude: lat, longitude: lng },
        radius: Math.min(Math.max(a.radius_m ?? 5000, 100), 50000),
      },
    };
  }
  const j = await call('https://places.googleapis.com/v1/places:searchText', {
    body,
    fieldMask:
      'places.displayName,places.formattedAddress,places.rating,places.userRatingCount,places.location,places.googleMapsUri,places.nationalPhoneNumber,places.currentOpeningHours.openNow',
  });
  const places: GPlace[] = j.places ?? [];
  if (!places.length) return `${where}No places found for “${q}”.`;
  const here: LatLng | null = hasCenter ? { lat: lat as number, lng: lng as number } : null;
  return (
    where +
    places
      .map(p => {
        const line = summarizePlace(p);
        const pl = p.location;
        if (here && typeof pl?.latitude === 'number' && typeof pl?.longitude === 'number') {
          const km = haversineKm(here, { lat: pl.latitude, lng: pl.longitude });
          return `${line} · ${formatDistance(km * 1000)} from you`;
        }
        return line;
      })
      .join('\n')
  );
}

/** “Where am I?”: coordinates plus the nearest street address. */
export async function myLocation(): Promise<string> {
  const me = await getLiveLocation();
  let addr = '';
  try {
    addr = await reverseGeocode(me);
  } catch {}
  const acc = me.accuracy >= 0 ? `, accurate to about ${Math.round(me.accuracy)} m` : '';
  return `You are at ${fmtLatLng(me)}${acc}${me.stale ? ' (older fix: GPS did not answer in time)' : ''}.${addr ? `\nNearest address: ${addr}` : ''}`;
}

export async function reverseGeocode(p: LatLng): Promise<string> {
  const k = await load();
  if (!k) throw new Error(NOT_CONNECTED);
  const res = await fetch(
    `https://maps.googleapis.com/maps/api/geocode/json?latlng=${p.lat},${p.lng}&language=en&key=${encodeURIComponent(k)}`,
  );
  const j: any = await res.json().catch(() => ({}));
  if (j.status !== 'OK') return '';
  return String(j.results?.[0]?.formatted_address ?? '');
}

export async function geocode(address: string): Promise<string> {
  const a = address.trim();
  if (!a) throw new Error('say which address (address)');
  const k = await load();
  if (!k) throw new Error(NOT_CONNECTED);
  const res = await fetch(
    `https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(a)}&key=${encodeURIComponent(k)}`,
  );
  const j: any = await res.json().catch(() => ({}));
  if (j.status === 'ZERO_RESULTS') return `No location found for “${a}”.`;
  if (j.status !== 'OK') {
    if (j.status === 'REQUEST_DENIED') {
      throw new Error('Geocoding was denied: enable “Geocoding API” for this key (or check its restrictions).');
    }
    throw new Error(`Geocoding: ${j.error_message || j.status || res.status}`);
  }
  return (j.results as any[])
    .slice(0, 3)
    .map(r => `${r.formatted_address} · ${r.geometry?.location?.lat},${r.geometry?.location?.lng}`)
    .join('\n');
}

/**
 * A place name that several towns share (Lakhimpur in Uttar Pradesh and in Assam)
 * should mean the one nearest the user. Asks Places for the candidates and keeps
 * the closest; returns null when there is no usable answer.
 */
async function nearestNamed(name: string, from: LatLng): Promise<{ at: LatLng; label: string } | null> {
  try {
    const j = await call('https://places.googleapis.com/v1/places:searchText', {
      body: { textQuery: name, maxResultCount: 10 },
      fieldMask: 'places.displayName,places.formattedAddress,places.location',
    });
    const best = nearestPlace(j.places ?? [], from);
    if (!best?.location) return null;
    const label = [best.displayName?.text, best.formattedAddress].filter(Boolean).join(', ');
    return { at: { lat: best.location.latitude as number, lng: best.location.longitude as number }, label };
  } catch {
    return null;
  }
}

export async function route(a: { origin?: string; destination: string; mode?: string }): Promise<string> {
  const destination = a.destination.trim();
  if (!destination) throw new Error('a route needs a destination');
  const mode: TravelMode = toTravelMode(a.mode);

  // Start: the named place, or (when none / “here”) the phone’s live location.
  let originWp: any;
  let originText: string;
  let from: LatLng | null = null;
  let note = '';
  const rawOrigin = (a.origin ?? '').trim();
  if (isHereWord(rawOrigin)) {
    const me = await getLiveLocation();
    from = { lat: me.lat, lng: me.lng };
    originWp = waypoint(from);
    originText = fmtLatLng(from);
    note = `From your live location (${originText}${me.stale ? ', older fix' : ''}). `;
  } else {
    from = parseLatLng(rawOrigin);
    originWp = waypoint(rawOrigin);
    originText = rawOrigin;
  }

  // End: coordinates as given, else the same-named place nearest the start, else the text.
  let destWp: any;
  let destText = destination;
  const destLL = parseLatLng(destination);
  if (destLL) {
    destWp = waypoint(destLL);
  } else {
    const near = from ? await nearestNamed(destination, from) : null;
    if (near) {
      destWp = waypoint(near.at);
      destText = fmtLatLng(near.at);
      note += `Destination taken as ${near.label}. `;
    } else {
      destWp = waypoint(destination);
    }
  }

  const body: any = {
    origin: originWp,
    destination: destWp,
    travelMode: mode,
    ...(mode === 'DRIVE' || mode === 'TWO_WHEELER' ? { routingPreference: mode === 'DRIVE' ? 'TRAFFIC_AWARE' : 'TRAFFIC_UNAWARE' } : {}),
  };
  const j = await call('https://routes.googleapis.com/directions/v2:computeRoutes', {
    body,
    fieldMask: 'routes.duration,routes.distanceMeters,routes.legs.steps.navigationInstruction.instructions',
  });
  const r = j.routes?.[0];
  if (!r) return `${note}No ${mode.toLowerCase()} route found from “${rawOrigin || 'your location'}” to “${destination}”.`;
  const steps: string[] = (r.legs ?? [])
    .flatMap((l: any) => l.steps ?? [])
    .map((s: any) => s?.navigationInstruction?.instructions)
    .filter(Boolean)
    .slice(0, 12);
  const destLatLng = destLL ?? parseLatLng(destText);
  const crow = from && destLatLng ? ` Straight-line distance ${formatDistance(haversineKm(from, destLatLng) * 1000)}.` : '';
  return [
    `${note}${mode.toLowerCase()}: ${formatDistance(r.distanceMeters)} by road, about ${formatDuration(r.duration)}${mode === 'DRIVE' ? ' with current traffic' : ''}.${crow}`,
    ...steps.map((s, i) => `${i + 1}. ${s}`),
    `Open in Google Maps: ${directionsUrl(originText, destText, mode)}`,
  ].join('\n');
}
