import { generate } from '../docsum/geminiNative';
import { backgroundAdmit, keysFor, pickKey, reportKeyOutcome, nextLadderModel } from '../keyPool';
import { LANE_BACKGROUND } from '../laneScheduler';
import { parseModelLadder } from '../modelLadder';
import type { Settings } from '../../types';
import { pausedGuard } from './ytGuard';
import { validateStoryboard, revealStartFraction, REVEAL_FRACTION, type Storyboard } from './scriptGen';
import type { TopicCandidate } from './topicScout';
const prompts = require('./prompts.json') as {writer:string;critic:string};
export function revealThreshold(durations:number[]):number { return durations.reduce((a,b)=>a+b,0)*0.7; }
export function parseVerdict(text:string):any { const t=text.trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,''); return JSON.parse(t); }
export async function criticStoryboard(storyboard:Storyboard, topic:TopicCandidate, writer:{key:string;model:string}, settings:Settings):Promise<Storyboard>{
 if(await pausedGuard('story critic')) throw new Error('paused');
 const keys=keysFor(settings), ladder=parseModelLadder(settings.webAgentModels), triedByModel=new Map<string,Set<string>>([[writer.model,new Set([writer.key])]]); let candidate:any=storyboard;
 for(let retry=0;retry<=2;retry++){
  let accepted:any=null, last:any=null;
  for(const model of ladder){const tried=triedByModel.get(model)||new Set<string>();triedByModel.set(model,tried);const adm=await backgroundAdmit(keys,model);if(!adm.ok)continue;let key=await pickKey(keys,model,tried,LANE_BACKGROUND); if(!key)continue; tried.add(key);
   try{const v=await generate({key,model,system:prompts.critic,parts:[{text:`Grounding:\n${topic.grounding.extract}\n\nStoryboard:\n${JSON.stringify(candidate)}\n\nReturn verdict JSON only.`}],maxOutputTokens:2500,temperature:0.1}); const verdict=parseVerdict(v.text); const local=validateStoryboard(candidate); const failed=[...(Array.isArray(verdict.failed_checks)?verdict.failed_checks:[]),...local.errors]; const at=Number(verdict.first_reveal_scene); const spoiler=!Number.isInteger(at)||revealStartFraction((candidate.scenes||[]).map((x:any)=>Number(x.dur)||0),at)<REVEAL_FRACTION; if(spoiler)failed.push('reveal is before 70% or first_reveal_scene missing'); if(verdict.pass===true&&!failed.length){accepted={...candidate,reveal_scene:at};break;} last=failed.join('; ')||'critic rejected'; candidate={...candidate,_criticFixes:[...(Array.isArray(verdict.fixes)?verdict.fixes:[]),...local.errors,...(spoiler?['Move the reveal so it starts after 75% of the video']:[])]}; break;
   }catch(e:any){last=e; await reportKeyOutcome(model,key,Number(e?.status)||0,String(e?.raw||e?.message||e)); await nextLadderModel(ladder,model,keys);}
  }
  if(accepted){accepted.criticPassed=true; delete accepted._criticFixes; return accepted;}
  if(retry===2)break;
  if(!candidate._criticFixes?.length) throw new Error(`[JarvisYT] critic unavailable or rejected: ${String(last||'no different healthy key/model')}`);
  const fixModel=ladder.find(m=>{const set=triedByModel.get(m)||new Set<string>();return set.size<keys.length;}); if(!fixModel)break;
  const tried=triedByModel.get(fixModel)||new Set<string>();triedByModel.set(fixModel,tried);const key=await pickKey(keys,fixModel,tried,LANE_BACKGROUND); if(!key)break; tried.add(key);
  const regen=await generate({key,model:fixModel,system:prompts.writer,parts:[{text:`Revise this storyboard according to fixes. Ground only in extract. Fixes: ${candidate._criticFixes.join('; ')}\nExtract: ${topic.grounding.extract}\nStoryboard: ${JSON.stringify(candidate)}`}],maxOutputTokens:7000,temperature:0.5}); candidate=parseVerdict(regen.text); candidate.job_id=storyboard.job_id; candidate.fingerprint=storyboard.fingerprint; candidate.scenes=(candidate.scenes||[]).map((x:any)=>({...x,image_prompt:String(x.image_prompt||'').includes('vertical 9:16')?x.image_prompt:`${x.image_prompt||''}, low-poly 3D historical/sci-fi world with expressive 2D paper-cutout cartoon characters, bold dark outlines, dramatic lighting, vertical 9:16, no text`}));
 }
 throw new Error('[JarvisYT] critic rejected after retries');
}
