import { mergeLearning, emptyLearning } from '../src/lib/ytStudio/ytLearning';
test('cloud analytics feedback merges into learning store',()=>{const x=mergeLearning(emptyLearning(),{avoidHookStyles:['weak'],sharpenBeat1:true,followUpQueue:['topic']},100);expect(x.avoidHookStyles).toContain('weak');expect(x.sharpenBeat1).toBe(true);expect(x.followUpQueue).toContain('topic');});
