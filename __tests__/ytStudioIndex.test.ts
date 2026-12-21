jest.mock('../src/lib/ytStudio/ytGuard',()=>({pausedGuard:jest.fn().mockResolvedValue(false)}));
jest.mock('../src/lib/ytStudio/topicScout',()=>({scoutTopics:jest.fn().mockResolvedValue({candidates:[{fingerprint:'f',title:'topic',coreAction:'action',grounding:{extract:'grounded'}}]}),markTopicUsed:jest.fn().mockResolvedValue(true),loadUsedFingerprints:jest.fn().mockResolvedValue([]),saveUsedFingerprints:jest.fn().mockResolvedValue(true),mergeUsedFingerprints:jest.fn((a,b)=>[...a,...b])}));
jest.mock('../src/lib/ytStudio/githubBridge',()=>({readStateFile:jest.fn().mockResolvedValue(null),dispatchRenderJob:jest.fn().mockResolvedValue({ok:true})}));
jest.mock('../src/lib/ytStudio/scriptGen',()=>({generateStoryboard:jest.fn().mockResolvedValue({storyboard:{job_id:'j',title:'story'},writer:{key:'k',model:'m'}})}));
jest.mock('../src/lib/ytStudio/ytCritic',()=>({criticStoryboard:jest.fn().mockResolvedValue({job_id:'j',title:'story',criticPassed:true})}));
jest.mock('../src/lib/ytStudio/notify',()=>({notify:jest.fn().mockResolvedValue(true)}));
import { runStudioOnce } from '../src/lib/ytStudio';
test('runStudioOnce follows scout -> writer -> critic -> dispatch',async()=>{const r=await runStudioOnce({} as any);expect(r.ok).toBe(true);expect(r.jobId).toBeTruthy();});
