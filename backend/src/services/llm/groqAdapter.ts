import { ChatCompletion, ChatProvider, ChatTurn, LLMProvider, ToolCall, ToolDefinition } from './llmProvider.js';

export const GROQ_CHAT_URL = 'https://api.groq.com/openai/v1/chat/completions';

export interface GroqAdapterOptions {
  apiKey?: string;
  model?: string;
  timeoutMs?: number;
  /**
   * Output token budget per call (default 1024). Groq counts this reservation against the
   * per-minute token limit, so the chatbot uses a smaller value.
   */
  maxCompletionTokens?: number;
  /** Injected in tests; defaults to the global fetch (Node 20+). */
  fetchImpl?: typeof fetch;
}

/** Error raised for any Groq failure. Never contains the API key. */
export class LLMProviderError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly status?: number,
    /** Seconds Groq asked us to wait (HTTP 429 `retry-after`), when provided. */
    public readonly retryAfterSec?: number
  ) {
    super(message);
    this.name = 'LLMProviderError';
  }
}

/** Remove any reasoning block a model might still emit inline. */
const stripThinking = (text: string) => text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();

/**
 * Groq exposes an OpenAI-compatible Chat Completions API, so this is a plain
 * HTTPS call: no SDK needed.
 *  - generateText(): one-shot (system, user) -> text, used for the dashboard summary.
 *  - chat():         multi-turn messages + optional tools -> text and/or tool calls,
 *                    used by the chatbot.
 * Safety validation and fallbacks live in the services, not here.
 */
export class GroqAdapter implements LLMProvider, ChatProvider {
  private readonly apiKey: string;
  private readonly model: string;
  private readonly timeoutMs: number;
  private readonly maxCompletionTokens: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: GroqAdapterOptions = {}) {
    this.apiKey = options.apiKey ?? '';
    this.model = options.model || 'qwen/qwen3.8-27b';
    this.timeoutMs = options.timeoutMs ?? 15000;
    this.maxCompletionTokens = options.maxCompletionTokens ?? 1024;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  /** Shared settings, with small per-model-family tweaks so only the final answer is returned. */
  private baseBody(): Record<string, unknown> {
    const body: Record<string, unknown> = {
      model: this.model,
      temperature: 0.2,
      // Reasoning models spend tokens "thinking" before answering; leave headroom.
      max_completion_tokens: this.maxCompletionTokens
    };
    if (this.model.startsWith('openai/gpt-oss')) body.reasoning_effort = 'low';
    if (this.model.startsWith('qwen/')) body.reasoning_format = 'hidden';
    return body;
  }

  buildRequestBody(systemPrompt: string, userPrompt: string): Record<string, unknown> {
    return {
      ...this.baseBody(),
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt }
      ]
    };
  }

  /** Converts our ChatTurn shape to the OpenAI wire format (snake_case, tool_calls). */
  buildChatRequestBody(messages: ChatTurn[], tools?: ToolDefinition[]): Record<string, unknown> {
    const wire = messages.map((m) => {
      if (m.role === 'tool') return { role: 'tool', tool_call_id: m.toolCallId, content: m.content };
      if (m.role === 'assistant') {
        return {
          role: 'assistant',
          content: m.content ?? '',
          ...(m.toolCalls?.length
            ? {
                tool_calls: m.toolCalls.map((c) => ({
                  id: c.id,
                  type: 'function',
                  function: { name: c.name, arguments: c.arguments }
                }))
              }
            : {})
        };
      }
      return { role: m.role, content: m.content };
    });
    return {
      ...this.baseBody(),
      messages: wire,
      ...(tools?.length
        ? {
            tools: tools.map((t) => ({
              type: 'function',
              function: { name: t.name, description: t.description, parameters: t.parameters }
            })),
            tool_choice: 'auto'
          }
        : {})
    };
  }

  async generateText(systemPrompt: string, userPrompt: string): Promise<string> {
    const message = await this.post(this.buildRequestBody(systemPrompt, userPrompt));
    if (typeof message?.content !== 'string') {
      throw new LLMProviderError('Malformed Groq response: missing choices[0].message.content', 'MALFORMED_RESPONSE');
    }
    const text = stripThinking(message.content);
    if (!text) throw new LLMProviderError('Empty Groq response', 'MALFORMED_RESPONSE');
    return text;
  }

  async chat(messages: ChatTurn[], tools?: ToolDefinition[]): Promise<ChatCompletion> {
    const message = await this.post(this.buildChatRequestBody(messages, tools));
    if (!message || typeof message !== 'object') {
      throw new LLMProviderError('Malformed Groq response: missing choices[0].message', 'MALFORMED_RESPONSE');
    }

    const toolCalls: ToolCall[] = Array.isArray(message.tool_calls)
      ? message.tool_calls
          .filter((c: any) => c?.function?.name)
          .map((c: any, i: number) => ({
            id: String(c.id ?? `call_${i}`),
            name: String(c.function.name),
            arguments: typeof c.function.arguments === 'string' ? c.function.arguments : JSON.stringify(c.function.arguments ?? {})
          }))
      : [];
    const content = typeof message.content === 'string' ? stripThinking(message.content) : null;

    if (!toolCalls.length && !content) {
      throw new LLMProviderError('Empty Groq response', 'MALFORMED_RESPONSE');
    }
    return { content: content || null, toolCalls };
  }

  /** POST to Groq with timeout + uniform error mapping; returns choices[0].message. */
  private async post(body: Record<string, unknown>): Promise<any> {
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
        body: JSON.stringify(body),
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
      const retryAfter = Number.parseFloat(response.headers.get('retry-after') ?? '');
      // Groq returns 400 "tool_use_failed" when the model emits a tool call it can't parse.
      const code =
        response.status === 429 ? 'RATE_LIMITED' : data?.error?.code === 'tool_use_failed' ? 'TOOL_CALL_FAILED' : 'HTTP_ERROR';
      throw new LLMProviderError(
        `Groq HTTP ${response.status}: ${detail}`,
        code,
        response.status,
        Number.isFinite(retryAfter) ? retryAfter : undefined
      );
    }

    return data?.choices?.[0]?.message;
  }
}
