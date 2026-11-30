import { LLMProvider } from './llmProvider.js';

export const GROQ_CHAT_URL = 'https://api.groq.com/openai/v1/chat/completions';

export interface GroqAdapterOptions {
  apiKey?: string;
  model?: string;
  timeoutMs?: number;
  /** Injected in tests; defaults to the global fetch (Node 20+). */
  fetchImpl?: typeof fetch;
}

/** Error raised for any Groq failure. Never contains the API key. */
export class LLMProviderError extends Error {
  constructor(message: string, public readonly code: string, public readonly status?: number) {
    super(message);
    this.name = 'LLMProviderError';
  }
}

/**
 * Groq exposes an OpenAI-compatible Chat Completions API, so this is a plain
 * HTTPS call: no SDK needed. The adapter only turns (systemPrompt, userPrompt)
 * into text; safety validation and fallback live in LLMService.
 */
export class GroqAdapter implements LLMProvider {
  private readonly apiKey: string;
  private readonly model: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: GroqAdapterOptions = {}) {
    this.apiKey = options.apiKey ?? '';
    this.model = options.model || 'qwen/qwen3.8-27b';
    this.timeoutMs = options.timeoutMs ?? 15000;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  /** Request body, with small per-model-family tweaks so only the final answer is returned. */
  buildRequestBody(systemPrompt: string, userPrompt: string): Record<string, unknown> {
    const body: Record<string, unknown> = {
      model: this.model,
      temperature: 0.2,
      // Reasoning models spend tokens "thinking" before answering; leave headroom.
      max_completion_tokens: 1024,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt }
      ]
    };
    if (this.model.startsWith('openai/gpt-oss')) body.reasoning_effort = 'low';
    if (this.model.startsWith('qwen/')) body.reasoning_format = 'hidden';
    return body;
  }

  async generateText(systemPrompt: string, userPrompt: string): Promise<string> {
    if (!this.apiKey) {
      throw new LLMProviderError('GROQ_API_KEY is not configured', 'NOT_CONFIGURED');
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    let response: Response;
    try {
      response = await this.fetchImpl(GROQ_CHAT_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(this.buildRequestBody(systemPrompt, userPrompt)),
        signal: controller.signal
      });
    } catch (err) {
      const aborted = (err as Error)?.name === 'AbortError';
      throw new LLMProviderError(
        aborted ? `Groq request timed out after ${this.timeoutMs}ms` : `Groq request failed: ${(err as Error)?.message}`,
        aborted ? 'TIMEOUT' : 'NETWORK_ERROR'
      );
    } finally {
      clearTimeout(timer);
    }

    let data: any;
    try {
      data = await response.json();
    } catch {
      throw new LLMProviderError(`Groq returned a non-JSON response (HTTP ${response.status})`, 'MALFORMED_RESPONSE', response.status);
    }

    if (!response.ok) {
      const detail = typeof data?.error?.message === 'string' ? data.error.message : 'unknown error';
      throw new LLMProviderError(`Groq HTTP ${response.status}: ${detail}`, 'HTTP_ERROR', response.status);
    }

    const content = data?.choices?.[0]?.message?.content;
    if (typeof content !== 'string') {
      throw new LLMProviderError('Malformed Groq response: missing choices[0].message.content', 'MALFORMED_RESPONSE');
    }

    // Defensive: strip any reasoning block a model might still emit inline.
    const text = content.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
    if (!text) {
      throw new LLMProviderError('Empty Groq response', 'MALFORMED_RESPONSE');
    }
    return text;
  }
}
