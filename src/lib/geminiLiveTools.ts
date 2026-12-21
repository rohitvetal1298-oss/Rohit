import type { ToolDef, ExecuteResult } from '../api/openai';

/** Translate AmitAI's permission-filtered OpenAI-style registry into Gemini Live declarations. */
export function toGeminiFunctionDeclarations(tools: ToolDef[]): Array<Record<string, unknown>> {
  const functionDeclarations = tools.map(tool => ({
    name: tool.function.name,
    description: tool.function.description,
    parameters: tool.function.parameters,
  }));
  return functionDeclarations.length ? [{ functionDeclarations }] : [];
}

export function parseGeminiFunctionArgs(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }
  return {};
}

export function toGeminiFunctionResponse(
  call: { id: string; name: string },
  result: ExecuteResult | { error: string },
  /**
   * Only for models with asynchronous tool calls (Gemini 3.8 Live): when the model
   * should take this answer in. It goes inside `response`, next to `result`.
   */
  scheduling?: 'INTERRUPT' | 'WHEN_IDLE' | 'SILENT',
): Record<string, unknown> {
  const content = 'content' in result ? result.content : `कार्य पूरा नहीं हुआ: ${result.error}`;
  return {
    id: call.id,
    name: call.name,
    response: scheduling ? { result: content, scheduling } : { result: content },
  };
}
