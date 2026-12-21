/** Minimal YouTube OAuth scope: read-only access to the signed-in channel. */
export const YOUTUBE_SCOPES = ['https://www.googleapis.com/auth/youtube.readonly'];
/** Unique state namespace so the YouTube callback cannot consume another service's OAuth response. */
export const YOUTUBE_STATE_PREFIX = 'ytube~svc~';
export const isYouTubeState = (state?: string) => !!state && state.startsWith(YOUTUBE_STATE_PREFIX);
