import { runAgent } from '../api/openai';
import { loadSettings } from '../storage/store';
import { keysFor } from './keyPool';
import {
  DIRECTOR_SYSTEM,
  DirectorDecision,
  DirectorTurn,
  buildDirectorPrompt,
  parseDirectorDecision,
} from './talkAiDirectorCore';

/** True when the app has a model it can use to read replies and choose the next step. */
export async function directorAvailable(): Promise<boolean> {
  try {
    const s = await loadSettings();
    // Extra provider keys are valid director credentials too; do not silently
    // disable independent progress decisions when the primary key is empty.
    return keysFor(s).length > 0 || s.baseUrl.includes('11434');
  } catch {
    return false;
  }
}

function ask(userText: string): Promise<string> {
  return loadSettings().then(settings => new Promise<string>((resolve, reject) => {
    let answer = '';
    runAgent(
      {
        baseUrl: settings.baseUrl,
        apiKey: settings.apiKey,
        apiKeys: keysFor(settings),
        model: settings.model,
        messages: [{ id: 'talkai-director', role: 'user', content: userText, createdAt: Date.now() }],
        systemPrompt: DIRECTOR_SYSTEM,
        temperature: 0.2,
        maxTokens: Math.max(settings.maxTokens, 1500),
        stream: false,
        reasoningEffort: 'low',
      },
      {
        onDelta: t => { answer += t; },
        onDone: text => resolve((text || answer).trim()),
        onError: err => reject(err instanceof Error ? err : new Error(String(err))),
      },
    );
  }));
}

/** Read the latest ChatGPT reply and decide the next move. Retries once on unusable output. */
export async function askDirector(input: {
  goal: string; round: number; maxRounds: number; history: DirectorTurn[];
}): Promise<DirectorDecision> {
  const prompt = buildDirectorPrompt({ ...input, nextStep: input.round + 1 });
  let lastError = 'The director returned no usable decision.';
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const decision = parseDirectorDecision(await ask(attempt === 0 ? prompt
        // The full reply may be too big for a small model: retry with a shorter one.
        : `${buildDirectorPrompt({ ...input, nextStep: input.round + 1, replyLimit: 12000 })}\n\nReturn ONLY the JSON object.`));
      if (decision) return decision;
    } catch (e: any) {
      lastError = String(e?.message || lastError);
    }
  }
  throw new Error(lastError);
}
