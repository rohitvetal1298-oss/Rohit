import { ExecuteResult, ToolDef } from '../api/openai';
import { Settings } from '../types';
import { hasYouTubeApiKey, hasYouTubeOAuth, youtubeMyChannel, youtubeMyRecentVideos, youtubePublicSearch } from './youtube';

export const YOUTUBE_TOOL_DEFS: ToolDef[] = [
  { type: 'function', function: { name: 'youtube_search_videos', description: 'Search public YouTube videos by topic or title. Uses the separate YouTube Data API key; does not access private account data.', parameters: { type: 'object', properties: { query: { type: 'string', description: 'Video search query.' } }, required: ['query'] } } },
  { type: 'function', function: { name: 'youtube_my_channel', description: 'Read the signed-in user’s own YouTube channel name and public statistics. Requires the separate YouTube read-only OAuth connection.', parameters: { type: 'object', properties: {}, required: [] } } },
  { type: 'function', function: { name: 'youtube_my_recent_videos', description: 'List recent uploads from the signed-in user’s YouTube channel. Read-only; requires the separate YouTube OAuth connection.', parameters: { type: 'object', properties: { max_results: { type: 'integer', description: '1–10, default 5.' } }, required: [] } } },
];
export const YOUTUBE_TOOL_NAMES = new Set(YOUTUBE_TOOL_DEFS.map(t => t.function.name));
export const youtubeToolsEnabled = (s: Settings) => !!s.toolsYouTube && (hasYouTubeApiKey() || hasYouTubeOAuth());
export function youtubeToolDefs(): ToolDef[] {
  return YOUTUBE_TOOL_DEFS.filter(t => {
    if (t.function.name === 'youtube_search_videos') return hasYouTubeApiKey();
    return hasYouTubeOAuth();
  });
}
export function youtubeLabel(name: string): string {
  if (name === 'youtube_search_videos') return 'Searching YouTube videos';
  if (name === 'youtube_my_channel') return 'Reading your YouTube channel';
  if (name === 'youtube_my_recent_videos') return 'Reading recent YouTube uploads';
  return name;
}
const clean = (v: any) => String(v ?? '').replace(/[\\\n\r]/g, ' ').trim();
export async function executeYouTubeTool(name: string, args: any, settings: Settings): Promise<ExecuteResult> {
  if (!settings.toolsYouTube) throw new Error('YouTube tools are switched off in प्रथम Settings.');
  if (name === 'youtube_search_videos') {
    if (!hasYouTubeApiKey()) throw new Error('Save a separate YouTube Data API key in Settings › YouTube first.');
    const query = clean(args?.query); if (!query) throw new Error('Enter a YouTube search query.');
    const items = await youtubePublicSearch(query);
    if (!items.length) return { content: `No public YouTube videos found for “${query}”.` };
    const content = items.map((x: any, i: number) => `${i + 1}. ${clean(x.snippet?.title)}\nChannel: ${clean(x.snippet?.channelTitle)}\nPublished: ${clean(x.snippet?.publishedAt)}\nhttps://www.youtube.com/watch?v=${encodeURIComponent(x.id?.videoId ?? '')}`).join('\n\n');
    return { content: `Public YouTube search results for “${query}” (not private account data):\n${content}`, sources: items.map((x: any) => ({ title: clean(x.snippet?.title) || 'YouTube video', url: `https://www.youtube.com/watch?v=${encodeURIComponent(x.id?.videoId ?? '')}` })) };
  }
  if (name === 'youtube_my_channel') {
    if (!hasYouTubeOAuth()) throw new Error('Connect the separate YouTube OAuth account in Settings › YouTube first.');
    const c = await youtubeMyChannel();
    return { content: `Signed-in YouTube channel:\nName: ${clean(c.snippet?.title)}\nDescription: ${clean(c.snippet?.description)}\nSubscribers: ${clean(c.statistics?.subscriberCount)}\nVideos: ${clean(c.statistics?.videoCount)}\nViews: ${clean(c.statistics?.viewCount)}` };
  }
  if (name === 'youtube_my_recent_videos') {
    if (!hasYouTubeOAuth()) throw new Error('Connect the separate YouTube OAuth account in Settings › YouTube first.');
    const n = Number(args?.max_results); const items = await youtubeMyRecentVideos(Number.isFinite(n) ? n : 5);
    if (!items.length) return { content: 'No recent uploads were returned for this YouTube channel.' };
    return { content: 'Recent YouTube uploads:\n' + items.map((x: any, i: number) => `${i + 1}. ${clean(x.snippet?.title)}\nPublished: ${clean(x.snippet?.publishedAt)}\nhttps://www.youtube.com/watch?v=${encodeURIComponent(x.contentDetails?.videoId ?? '')}`).join('\n\n') };
  }
  throw new Error(`Unknown YouTube tool: ${name}`);
}
