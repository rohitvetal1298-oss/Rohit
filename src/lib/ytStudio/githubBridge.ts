import { NativeModules } from 'react-native';
import { Buffer } from 'buffer';
import { defaultKv, pausedGuard, registerPauseSync, ytLog } from './ytGuard';
import type { Storyboard } from './scriptGen';
const STORE='amitai:github:v1'; const MAX_BYTES=30*1024;
export interface GithubConfig {gh_owner:string;gh_repo:string;gh_pat:string;gh_workflow?:string}
const native=NativeModules?.AmitVoice;
export const githubHeaders=(pat:string)=>({'Authorization':`Bearer ${pat}`,'Accept':'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28','Content-Type':'application/json'});
export async function saveGithubConfig(c:GithubConfig):Promise<boolean>{
 if(!native?.saveSecureJson){ytLog('[JarvisYT] secure storage unavailable');return false;}
 const clean={gh_owner:String(c.gh_owner||'').trim(),gh_repo:String(c.gh_repo||'').trim(),gh_pat:String(c.gh_pat||'').trim(),gh_workflow:String(c.gh_workflow||'render_short.yml').trim()||'render_short.yml'};
 if(!clean.gh_owner||!clean.gh_repo||!clean.gh_pat)return false;
 try{await native.saveSecureJson(STORE,JSON.stringify(clean));return true;}catch{ytLog('[JarvisYT] secure storage unavailable');return false;}
}
export async function loadGithubConfig():Promise<GithubConfig|null>{try{const raw=await native?.loadSecureJson?.(STORE);if(!raw)return null;const c=JSON.parse(raw);return c.gh_owner&&c.gh_repo&&c.gh_pat?{...c,gh_workflow:c.gh_workflow||'render_short.yml'}:null;}catch{return null;}}
export async function clearGithubConfig():Promise<boolean>{if(!native?.saveSecureJson)return false;try{await native.saveSecureJson(STORE,'');return true;}catch{return false;}}
async function api(url:string,init:any={}){const c=await loadGithubConfig();if(!c)throw new Error('GitHub config missing');return fetch(url,{...init,headers:{...githubHeaders(c.gh_pat),...(init.headers||{})}});}
export async function syncPauseVariable(paused:boolean):Promise<void>{const c=await loadGithubConfig();if(!c)throw new Error('GitHub config missing');const url=`https://api.github.com/repos/${c.gh_owner}/${c.gh_repo}/actions/variables/YT_PAUSED`;const body=JSON.stringify({name:'YT_PAUSED',value:paused?'true':'false'});let r=await api(url,{method:'PATCH',body});if(r.status===404)r=await api(url.replace(/\/YT_PAUSED$/,''),{method:'POST',body});if(!r.ok)throw new Error(`GitHub variable update HTTP ${r.status}`);}
registerPauseSync(syncPauseVariable);
export function matchRenderRun(runs:any[],jobId:string):any|null{return (runs||[]).find((x:any)=>x.display_title===`render-${jobId}`)||null;}
export function withinDispatchLimit(body:string):boolean{return Buffer.byteLength(body,'utf8')<=MAX_BYTES;}
export function compactStoryboard(s:Storyboard):string {const x={job_id:s.job_id,fingerprint:s.fingerprint,caption_mode:s.caption_mode,title:s.title,description:s.description,tags:s.tags,hashtags:s.hashtags,hook_style:s.hook_style,publish_slot:s.publish_slot,criticPassed:s.criticPassed,reveal_scene:s.reveal_scene,scenes:s.scenes};return JSON.stringify(x);}
export async function dispatchRenderJob(s:Storyboard):Promise<{ok:boolean;reason?:string}>{
 if(await pausedGuard('render dispatch'))return {ok:false,reason:'paused'}; if(s.criticPassed!==true)return {ok:false,reason:'critic pass required'};
 const c=await loadGithubConfig();if(!c)return {ok:false,reason:'GitHub config missing'};
 const body=compactStoryboard(s);if(!withinDispatchLimit(body))return {ok:false,reason:'storyboard exceeds 30KB'};
 const kv=defaultKv();const day=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());let count=0;try{const raw=await kv.get('amitai:yt:dispatch-count:v1');const v=raw?JSON.parse(raw):{};count=v.day===day?Number(v.count)||0:0;}catch{}if(count>=2)return {ok:false,reason:'local courtesy cap reached'};
 try{const r=await api(`https://api.github.com/repos/${c.gh_owner}/${c.gh_repo}/actions/workflows/${encodeURIComponent(c.gh_workflow||'render_short.yml')}/dispatches`,{method:'POST',body:JSON.stringify({ref:'main',inputs:{job_id:s.job_id,storyboard:body}})});if(r.status===204){await kv.set('amitai:yt:dispatch-count:v1',JSON.stringify({day,count:count+1}));return {ok:true};}if(r.status===401||r.status===403){ytLog('[JarvisYT] GitHub token invalid or missing Actions write permission');return {ok:false,reason:'GitHub permission denied'};}return {ok:false,reason:`GitHub HTTP ${r.status}`};}catch(e:any){return {ok:false,reason:String(e?.message||e)};}
}
export async function getLatestRenderStatus(jobId:string):Promise<any>{if(await pausedGuard('render status'))return {ok:false,reason:'paused'};const c=await loadGithubConfig();if(!c)return {ok:false,reason:'GitHub config missing'};const r=await api(`https://api.github.com/repos/${c.gh_owner}/${c.gh_repo}/actions/workflows/${encodeURIComponent(c.gh_workflow||'render_short.yml')}/runs?event=workflow_dispatch&per_page=10`);if(!r.ok)return {ok:false,reason:`HTTP ${r.status}`};const j=await r.json();const run=matchRenderRun(j.workflow_runs||[],jobId);return run?{ok:true,run}:{ok:false,reason:'run not found yet'};}
export async function readStateFile(path:string):Promise<any>{if(await pausedGuard('state read'))return null;try{const c=await loadGithubConfig();if(!c)return null;const r=await api(`https://api.github.com/repos/${c.gh_owner}/${c.gh_repo}/contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=yt-state`);if(!r.ok)return null;const j=await r.json();return JSON.parse(Buffer.from(j.content.replace(/\n/g,''),'base64').toString('utf8'));}catch{return null;}}
