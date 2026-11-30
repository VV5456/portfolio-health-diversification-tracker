import { OpenAICompatibleAdapter } from './openAICompatibleAdapter.js';

// Re-exported so existing imports keep working after the provider-agnostic refactor.
export { LLMProviderError } from './openAICompatibleAdapter.js';

export const GROQ_BASE_URL = 'https://api.groq.com/openai/v1';
export const GROQ_CHAT_URL = `${GROQ_BASE_URL}/chat/completions`;

export interface GroqAdapterOptions {
  apiKey?: string;
  model?: string;
  timeoutMs?: number;
  maxCompletionTokens?: number;
  fetchImpl?: typeof fetch;
}

/** Hide reasoning so only the final answer comes back, per model family. */
export function groqExtraBody(model: string): Record<string, unknown> {
  if (model.startsWith('openai/gpt-oss')) return { reasoning_effort: 'low' };
  if (model.startsWith('qwen/')) return { reasoning_format: 'hidden' };
  return {};
}

/** Groq preset of the generic OpenAI-compatible adapter. */
export class GroqAdapter extends OpenAICompatibleAdapter {
  constructor(options: GroqAdapterOptions = {}) {
    const model = options.model || 'qwen/qwen3.8-27b';
    super({
      name: 'Groq',
      baseUrl: GROQ_BASE_URL,
      apiKey: options.apiKey,
      model,
      timeoutMs: options.timeoutMs,
      maxCompletionTokens: options.maxCompletionTokens,
      extraBody: groqExtraBody(model),
      fetchImpl: options.fetchImpl
    });
  }
}
