import { OpenAICompatibleAdapter } from './openAICompatibleAdapter.js';

/** Google Gemini through its OpenAI-compatible endpoint (same request/response shape). */
export const GEMINI_OPENAI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/openai';

export interface GeminiAdapterOptions {
  apiKey?: string;
  model?: string;
  timeoutMs?: number;
  maxCompletionTokens?: number;
  extraBody?: Record<string, unknown>;
  fetchImpl?: typeof fetch;
}

export class GeminiAdapter extends OpenAICompatibleAdapter {
  constructor(options: GeminiAdapterOptions = {}) {
    super({
      name: 'Gemini',
      baseUrl: GEMINI_OPENAI_BASE_URL,
      apiKey: options.apiKey,
      model: options.model || 'gemini-3.5-flash-lite',
      timeoutMs: options.timeoutMs,
      maxCompletionTokens: options.maxCompletionTokens,
      extraBody: options.extraBody,
      // Gemini rejects follow-up tool messages unless each call's thought_signature is echoed back.
      echoToolCallExtras: true,
      fetchImpl: options.fetchImpl
    });
  }
}
