/** “Jarvis, yahan se X kitni door hai” must start from the phone location with no place name. */

const fix = { lat: 26.8467, lng: 80.9462, accuracy: 12, time: Date.now(), provider: 'gps' };

function setup(opts: { granted?: boolean; fix?: any; err?: any } = {}) {
  jest.resetModules();
  const rn = require('react-native');
  Object.defineProperty(rn.Platform, 'OS', { get: () => 'android', configurable: true });
  const NativeModules = rn.NativeModules;
  NativeModules.AmitLocation = {
    hasPermission: jest.fn().mockResolvedValue(opts.granted ?? true),
    getCurrent: jest.fn(() => (opts.err ? Promise.reject(opts.err) : Promise.resolve(opts.fix === undefined ? fix : opts.fix))),
  };
  NativeModules.AmitVoice = {
    loadJson: jest.fn().mockResolvedValue(JSON.stringify({ apiKey: 'AIzaSyA1234567890abcdefghijklmnopqrstuv' })),
    saveJson: jest.fn(),
  };
}

const jsonRes = (body: any) => ({ ok: true, status: 200, json: async () => body });

describe('live location', () => {
  afterEach(() => {
    delete (globalThis as any).fetch;
  });

  test('route with no origin starts from GPS and picks the nearest same-named town', async () => {
    setup();
    const calls: any[] = [];
    (globalThis as any).fetch = jest.fn(async (url: string, init: any) => {
      calls.push({ url, body: init?.body ? JSON.parse(init.body) : null });
      if (url.includes('places:searchText')) {
        return jsonRes({
          places: [
            { displayName: { text: 'North Lakhimpur' }, formattedAddress: 'Assam', location: { latitude: 27.23, longitude: 94.1 } },
            { displayName: { text: 'Lakhimpur' }, formattedAddress: 'Uttar Pradesh', location: { latitude: 27.9456, longitude: 80.7821 } },
          ],
        });
      }
      return jsonRes({ routes: [{ distanceMeters: 136000, duration: '9000s', legs: [] }] });
    });
    const { route } = require('../src/lib/maps');
    const out: string = await route({ destination: 'लखीमपुर' });
    const routeCall = calls.find(c => c.url.includes('computeRoutes'));
    expect(routeCall.body.origin).toEqual({ location: { latLng: { latitude: fix.lat, longitude: fix.lng } } });
    expect(routeCall.body.destination).toEqual({ location: { latLng: { latitude: 27.9456, longitude: 80.7821 } } });
    expect(out).toContain('136 km by road');
    expect(out).toContain('live location');
    expect(out).toContain('Uttar Pradesh');
  });

  test('place search with no coordinates is centred on GPS and reports distance', async () => {
    setup();
    let body: any;
    (globalThis as any).fetch = jest.fn(async (_u: string, init: any) => {
      body = JSON.parse(init.body);
      return jsonRes({
        places: [{ displayName: { text: 'Hotel Raj' }, location: { latitude: 26.85, longitude: 80.95 } }],
      });
    });
    const { searchPlaces } = require('../src/lib/maps');
    const out: string = await searchPlaces({ query: 'hotel' });
    expect(body.locationBias.circle.center).toEqual({ latitude: fix.lat, longitude: fix.lng });
    expect(out).toContain('Hotel Raj');
    expect(out).toContain('from you');
  });

  test('explicit origin is left alone', async () => {
    setup();
    let body: any;
    (globalThis as any).fetch = jest.fn(async (url: string, init: any) => {
      if (url.includes('computeRoutes')) body = JSON.parse(init.body);
      return jsonRes(url.includes('places:') ? { places: [] } : { routes: [{ distanceMeters: 1000, duration: '60s', legs: [] }] });
    });
    const { route } = require('../src/lib/maps');
    await route({ origin: 'Pune', destination: 'Mumbai' });
    expect(body.origin).toEqual({ address: 'Pune' });
    expect(body.destination).toEqual({ address: 'Mumbai' });
  });

  test('no permission gives a message the assistant can read to the user', async () => {
    setup({ granted: false });
    jest.spyOn(require('react-native').PermissionsAndroid, 'requestMultiple').mockResolvedValue({
      'android.permission.ACCESS_FINE_LOCATION': 'denied',
      'android.permission.ACCESS_COARSE_LOCATION': 'denied',
    } as any);
    const { getLiveLocation } = require('../src/lib/location');
    await expect(getLiveLocation()).rejects.toThrow(/Allow location/);
  });

  test('GPS switched off is reported plainly', async () => {
    setup({ err: { code: 'location_off' } });
    const { getLiveLocation } = require('../src/lib/location');
    await expect(getLiveLocation()).rejects.toThrow(/switched off/);
  });

  test('tool list: origin optional, my-location tool present', () => {
    setup();
    const { MAPS_TOOL_DEFS } = require('../src/lib/mapsTools');
    const names = MAPS_TOOL_DEFS.map((t: any) => t.function.name);
    expect(names).toContain('maps_my_location');
    const r = MAPS_TOOL_DEFS.find((t: any) => t.function.name === 'maps_route');
    expect(r.function.parameters.required).toEqual(['destination']);
  });
});
