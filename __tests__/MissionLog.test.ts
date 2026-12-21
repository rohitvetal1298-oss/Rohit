jest.mock('react-native', () => ({ Platform: { OS: 'android' }, NativeModules: {}, DeviceEventEmitter: { addListener: jest.fn(() => ({ remove: jest.fn() })) } }));

import { parseMissions, statusInfo, formatDuration, missionCounts, missionToText, hostOf, loadMissions } from '../src/lib/missionLog';
import { listenForHandoff, HANDOFF_VOICE_LINE } from '../src/lib/webAgentTools';
import { DeviceEventEmitter } from 'react-native';

const raw = JSON.stringify([{
  id: 'm1', startedAt: 1000, finishedAt: 66000, startUrl: 'https://www.a.test/x', goal: 'get the apk', targetType: 'FILE',
  status: 'success', verification: 'passed', finalText: 'File downloaded.\n/f/app.apk',
  events: [
    { ts: 1, kind: 'step', text: 'Step 1 | Action: WAIT(3s)' }, { ts: 2, kind: 'redirect', text: 'Redirect | https://b.test/' },
    { ts: 3, kind: 'model', text: 'Key/model switch | key#0 HTTP 429' }, { ts: 4, kind: 'handoff', text: 'Handoff | paused' },
  ],
}]);

describe('mission log', () => {
  it('parses missions and survives garbage', () => {
    expect(parseMissions(raw)[0].events).toHaveLength(4);
    expect(parseMissions('not json')).toEqual([]);
    expect(parseMissions('{"a":1}')).toEqual([]);
    expect(parseMissions('[null, {"id":"x"}]')[0].status).toBe('failure');
  });
  it('labels status, duration, counts and host', () => {
    const m = parseMissions(raw)[0];
    expect(statusInfo('success').tone).toBe('ok');
    expect(statusInfo('needs_user_input').tone).toBe('warn');
    expect(formatDuration(m)).toBe('1m 5s');
    expect(missionCounts(m)).toEqual({ steps: 1, redirects: 1, switches: 1, handoffs: 1 });
    expect(hostOf(m.startUrl)).toBe('a.test');
  });
  it('exports plain text with every event', () => {
    const t = missionToText(parseMissions(raw)[0]);
    expect(t).toContain('Goal: get the apk');
    expect(t).toContain('[KEY/MODEL] Key/model switch | key#0 HTTP 429');
  });
  it('loads through the native module', async () => {
    expect(await loadMissions({ getMissions: async () => raw })).toHaveLength(1);
    expect(await loadMissions({})).toEqual([]);
  });
});

describe('handoff voice alert', () => {
  it('speaks the handoff line when native announces a pause', () => {
    const announce = jest.fn();
    listenForHandoff({} as any, { startPdfSummary: async () => '', notifyTelegram: async () => false, announceHandoff: announce });
    const handler = (DeviceEventEmitter.addListener as jest.Mock).mock.calls.pop()[1];
    handler(JSON.stringify({ reason: 'captcha', url: 'https://a.test', voice: HANDOFF_VOICE_LINE }));
    expect(announce).toHaveBeenCalledWith({}, 'Sir, verification aa gaya hai, tap karke complete karein');
  });
});
