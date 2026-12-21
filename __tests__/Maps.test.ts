import {
  directionsUrl,
  formatDistance,
  formatDuration,
  looksLikeMapsKey,
  summarizePlace,
  toTravelMode,
} from '../src/lib/mapsCore';

describe('mapsCore', () => {
  test('key shape', () => {
    expect(looksLikeMapsKey('AIzaSyA1234567890abcdefghijklmnopqrstuv')).toBe(true);
    expect(looksLikeMapsKey('1234.apps.googleusercontent.com')).toBe(false);
  });
  test('travel mode words, Hindi included', () => {
    expect(toTravelMode('walking')).toBe('WALK');
    expect(toTravelMode('पैदल')).toBe('WALK');
    expect(toTravelMode('bus')).toBe('TRANSIT');
    expect(toTravelMode('bike')).toBe('BICYCLE');
    expect(toTravelMode('motorbike')).toBe('TWO_WHEELER');
    expect(toTravelMode(undefined)).toBe('DRIVE');
  });
  test('duration and distance', () => {
    expect(formatDuration('4500s')).toBe('1 hr 15 min');
    expect(formatDuration('90s')).toBe('2 min');
    expect(formatDistance(850)).toBe('850 m');
    expect(formatDistance(12400)).toBe('12 km');
  });
  test('place line and directions link', () => {
    expect(summarizePlace({ displayName: { text: 'Cafe' }, rating: 4.5, userRatingCount: 10 })).toContain('★4.5 (10)');
    expect(directionsUrl('A B', 'C', 'WALK')).toBe(
      'https://www.google.com/maps/dir/?api=1&origin=A%20B&destination=C&travelmode=walking',
    );
  });
});

import { fmtLatLng, haversineKm, isHereWord, nearestPlace, parseLatLng, waypoint } from '../src/lib/mapsCore';

describe('live location helpers', () => {
  test('lat,lng parsing', () => {
    expect(parseLatLng('27.9456,80.7821')).toEqual({ lat: 27.9456, lng: 80.7821 });
    expect(parseLatLng(' -33.8 , 151.2 ')).toEqual({ lat: -33.8, lng: 151.2 });
    expect(parseLatLng('Lakhimpur')).toBeNull();
    expect(parseLatLng('95,10')).toBeNull();
  });
  test('“here” words, Hindi and Hinglish', () => {
    for (const w of ['', undefined, 'here', 'Current location', 'yahan se', 'यहाँ से', 'मेरी लोकेशन', 'mere paas']) {
      expect(isHereWord(w)).toBe(true);
    }
    for (const w of ['Lucknow', 'लखीमपुर', 'Delhi Airport']) expect(isHereWord(w)).toBe(false);
  });
  test('distance', () => {
    // Lucknow → Lakhimpur Kheri is roughly 120 km in a straight line
    const km = haversineKm({ lat: 26.8467, lng: 80.9462 }, { lat: 27.9456, lng: 80.7821 });
    expect(km).toBeGreaterThan(115);
    expect(km).toBeLessThan(130);
  });
  test('same-named towns: nearest wins', () => {
    const up = { displayName: { text: 'Lakhimpur' }, location: { latitude: 27.9456, longitude: 80.7821 } };
    const assam = { displayName: { text: 'North Lakhimpur' }, location: { latitude: 27.2361, longitude: 94.1017 } };
    expect(nearestPlace([assam, up], { lat: 26.85, lng: 80.95 })).toBe(up);
    expect(nearestPlace([up, assam], { lat: 26.9, lng: 93.8 })).toBe(assam);
    expect(nearestPlace([], { lat: 0, lng: 0 })).toBeNull();
  });
  test('route waypoints', () => {
    expect(waypoint({ lat: 1.5, lng: 2.5 })).toEqual({ location: { latLng: { latitude: 1.5, longitude: 2.5 } } });
    expect(waypoint('12.5,77.5')).toEqual({ location: { latLng: { latitude: 12.5, longitude: 77.5 } } });
    expect(waypoint('Pune')).toEqual({ address: 'Pune' });
    expect(fmtLatLng({ lat: 1.5, lng: 2.5 })).toBe('1.50000,2.50000');
  });
});
