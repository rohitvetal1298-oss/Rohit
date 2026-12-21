import { generate } from '../docsum/geminiNative';
import { Buffer } from 'buffer';
import { backgroundAdmit, keysFor, pickKey, reportKeyOutcome, nextLadderModel } from '../keyPool';
import { LANE_BACKGROUND } from '../laneScheduler';
import { parseModelLadder } from '../modelLadder';
import type { Settings } from '../../types';
import { pausedGuard } from './ytGuard';
import { loadLearning, learningPromptHint } from './ytLearning';
import type { TopicCandidate } from './topicScout';
const prompts = require('./prompts.json') as {writer:string;critic:string};

export const STYLE_LOCK = 'low-poly 3D historical/sci-fi world with expressive 2D paper-cutout cartoon characters, bold dark outlines, dramatic lighting, vertical 9:16, no text';
export interface StoryScene { i:number; beat:number; dur:number; narration:string; image_prompt:string; hud:Array<{text:string;from:number;to:number}> }
export interface Storyboard { job_id:string; fingerprint:string; caption_mode:'devanagari'|'hinglish'; title:string; description:string; tags:string[]; hashtags:string[]; hook_style:string; publish_slot:'18:00'|'20:30'; scenes:StoryScene[]; criticPassed?:boolean; reveal_scene?:number }
export const MAX_WORDS_PER_SCENE=11, MIN_WORDS=85, MAX_WORDS=130, REVEAL_FRACTION=0.7;
export const wordCount=(t:unknown):number=>String(t??'').trim().split(/\s+/).filter(Boolean).length;
/** Code-side spoiler gate: fraction of the video that has played before scene `n` (1-based) starts. */
export function revealStartFraction(durations:number[],n:number):number { const total=durations.reduce((a,b)=>a+b,0); return total>0&&n>=1&&n<=durations.length?durations.slice(0,n-1).reduce((a,b)=>a+b,0)/total:0; }
export function validateStoryboard(s: any): {ok:boolean;errors:string[]} {
 const e:string[]=[]; if(!s||typeof s!=='object') return {ok:false,errors:['not an object']};
 if(!Array.isArray(s.scenes)||s.scenes.length<12||s.scenes.length>16)e.push('scene count must be 12-16');
 const scenes=Array.isArray(s.scenes)?s.scenes:[]; let total=0;
 scenes.forEach((x:any,i:number)=>{const d=Number(x?.dur); if(!(d>=3&&d<=5))e.push(`scene ${i+1} duration must be 3-5s`); total+=Number.isFinite(d)?d:0; if(!String(x?.narration||'').trim())e.push(`scene ${i+1} narration missing`); if(!String(x?.image_prompt||'').includes(STYLE_LOCK))e.push(`scene ${i+1} style lock missing`);});
 const counts=scenes.map((x:any)=>wordCount(x?.narration)); counts.forEach((n:number,i:number)=>{if(n>MAX_WORDS_PER_SCENE)e.push(`scene ${i+1} narration has ${n} words, max ${MAX_WORDS_PER_SCENE}`);}); const words=counts.reduce((a:number,b:number)=>a+b,0); if(words<MIN_WORDS||words>MAX_WORDS)e.push(`total narration must be ${MIN_WORDS}-${MAX_WORDS} words (has ${words})`);
 const durs=scenes.map((x:any)=>Number(x?.dur)||0); const reveal=scenes.findIndex((x:any)=>Number(x?.beat)===5); if(reveal<0)e.push('no beat 5 (reveal) scene'); else if(revealStartFraction(durs,reveal+1)<REVEAL_FRACTION)e.push('beat 5 reveal starts before 70% of the video');
 if(total<45||total>60)e.push('total duration must be 45-60s'); if(Buffer.byteLength(JSON.stringify(s),'utf8')>30*1024)e.push('storyboard exceeds 30KB');
 if(!s.fingerprint||!s.title||!s.hook_style)e.push('required metadata missing'); if(String(s.title||'').length>=60)e.push('title must be under 60 characters'); if(!['18:00','20:30'].includes(s.publish_slot))e.push('publish_slot must be 18:00 or 20:30'); if(!['devanagari','hinglish'].includes(s.caption_mode))e.push('caption_mode invalid'); return {ok:!e.length,errors:e};
}
function parseJson(text:string):any { const clean=text.trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,''); return JSON.parse(clean); }
export async function generateStoryboard(topic:TopicCandidate, settings:Settings, jobId:string):Promise<{storyboard:Storyboard;writer:{key:string;model:string}}> {
 if(await pausedGuard('script generation')) throw new Error('paused');
 const learning=await loadLearning(); const keys=keysFor(settings); const ladder=parseModelLadder(settings.webAgentModels); const triedByModel=new Map<string,Set<string>>();
 let last:unknown; let feedback=''; let invalid=0;
 for(const initial of ladder){ let model=initial; for(let attempt=0;attempt<keys.length+1;attempt++){
   const admission=await backgroundAdmit(keys,model); if(!admission.ok) throw new Error(`[JarvisYT] background admission denied: ${admission.reason||'busy'}`);
   const tried=triedByModel.get(model)||new Set<string>(); triedByModel.set(model,tried); const key=await pickKey(keys,model,tried,LANE_BACKGROUND); if(!key) break; tried.add(key);
   let out:{text:string};
   try { out=await generate({key,model,system:prompts.writer,parts:[{text:`Grounding extract (only factual source):\n${topic.grounding.extract}\n\nTopic: ${topic.title}\nCore action: ${topic.coreAction}\n${learningPromptHint(learning)}\n${feedback}\n\nReturn JSON matching schema: {job_id,fingerprint,caption_mode,title,description,tags,hashtags,hook_style,publish_slot,scenes:[{i,beat,dur,narration,image_prompt,hud:[{text,from,to}]}]}.` }],maxOutputTokens:7000,temperature:0.8});
   } catch(e:any){last=e; const status=Number(e?.status)||0; await reportKeyOutcome(model,key,status,String(e?.raw||e?.message||e)); const next=await nextLadderModel(ladder,model,keys); if(next) model=next; else break; continue; }
   // A script that breaks the rules is not a key or model failure: feed the errors back and try again.
   try { const raw=parseJson(out.text); raw.job_id=jobId; raw.fingerprint=topic.fingerprint; raw.scenes=(raw.scenes||[]).map((x:any)=>({...x,image_prompt:String(x.image_prompt||'').includes(STYLE_LOCK)?x.image_prompt:`${x.image_prompt||''}, ${STYLE_LOCK}`}));
     const check=validateStoryboard(raw); if(!check.ok) throw new Error(check.errors.join('; ')); return {storyboard:raw,writer:{key,model}};
   } catch(e:any){ last=e; if(++invalid>2) throw new Error(`[JarvisYT] writer kept breaking the rules: ${String(e?.message||e)}`); feedback=`Your previous draft was rejected. Fix: ${String(e?.message||e)}`; }
 }}
 throw last instanceof Error?last:new Error('No healthy Gemini key/model pair available');
}
