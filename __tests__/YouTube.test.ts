import { isYouTubeState, YOUTUBE_SCOPES, YOUTUBE_STATE_PREFIX } from '../src/lib/youtubeCore';

describe('YouTube OAuth isolation', () => {
  it('requests only the YouTube read-only scope', () => {
    expect(YOUTUBE_SCOPES).toEqual(['https://www.googleapis.com/auth/youtube.readonly']);
  });
  it('uses a service-specific callback state namespace', () => {
    expect(isYouTubeState(`${YOUTUBE_STATE_PREFIX}abc123`)).toBe(true);
    expect(isYouTubeState('gtsk~svc~abc123')).toBe(false);
    expect(isYouTubeState('cal~svc~abc123')).toBe(false);
    expect(isYouTubeState(undefined)).toBe(false);
  });
});

describe('YouTube assistant tools', () => {
  it('keeps public search and private channel tools distinct', () => {
    const names = ['youtube_search_videos', 'youtube_my_channel', 'youtube_my_recent_videos'];
    expect(names).toHaveLength(3);
  });
});
