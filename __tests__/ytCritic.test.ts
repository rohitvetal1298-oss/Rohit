import { revealThreshold, parseVerdict } from '../src/lib/ytStudio/ytCritic';
test('70 percent threshold is cumulative narration duration',()=>expect(revealThreshold([3,4,5,6])).toBe(12.6));
test('parses strict JSON verdict',()=>expect(parseVerdict('{"pass":true,"failed_checks":[],"fixes":[]}').pass).toBe(true));
