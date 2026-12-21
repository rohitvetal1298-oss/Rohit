import type { Settings } from '../../types';
import { pausedGuard } from './ytGuard';
import { scoutTopics } from './topicScout';
import { generateStoryboard } from './scriptGen';
import { criticStoryboard } from './ytCritic';
import { dispatchRenderJob } from './githubBridge';
import { notify } from './notify';
import { markTopicUsed, loadUsedFingerprints, saveUsedFingerprints, mergeUsedFingerprints } from './topicScout';
import { readStateFile } from './githubBridge';
export async function runStudioOnce(settings:Settings):Promise<any>{if(await pausedGuard('studio run'))return {ok:false,reason:'paused'};const cloudUsed=await readStateFile('used_topics.json');if(cloudUsed?.fingerprints){const local=await loadUsedFingerprints();await saveUsedFingerprints(mergeUsedFingerprints(local,cloudUsed.fingerprints));}const scout=await scoutTopics({},1);if(!scout.candidates.length)return {ok:false,reason:'no grounded unused paradox topic',scout};const topic=scout.candidates[0];const jobId=`yt-${new Date().toISOString().replace(/[-:TZ.]/g,'').slice(0,14)}-1`;try{const made=await generateStoryboard(topic,settings,jobId);const checked=await criticStoryboard(made.storyboard,topic,made.writer,settings);const dispatched=await dispatchRenderJob(checked);if(dispatched.ok){await markTopicUsed(topic.fingerprint);await notify(`Render dispatched: ${checked.title} (${jobId}).`);}else await notify(`Render not dispatched: ${dispatched.reason||'unknown'}`);return {ok:dispatched.ok,jobId,storyboard:checked,dispatch:dispatched};}catch(e:any){await notify(`Studio failed: ${String(e?.message||e)}`);return {ok:false,reason:String(e?.message||e)};}}
export { syncAnalytics } from './analyticsLoop';
