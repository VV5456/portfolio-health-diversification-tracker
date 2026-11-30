import { ChatCompletion, ChatProvider, ChatTurn, LLMProvider, ToolCall, ToolDefinition } from './llmProvider.js';

/**
 * Any provider that exposes the OpenAI Chat Completions API (Groq, Google Gemini's
 * OpenAI-compatible endpoint, Cerebras, OpenRouter, Together, ...). Only the base URL,
 * key, model and a few extra body fields differ, so one class covers them all.
 */
export interface OpenAICompatibleOptions {
  /** Shown in logs and error messages, e.g. "Groq", "Gemini". */
  name: string;
  /** API root without the trailing path, e.g. https://api.groq.com/openai/v1 */
  baseUrl: string;
  apiKey?: string;
  model: string;
  timeoutMs?: number;
  /**
   * Output token budget per call (default 1024). Groq counts this reservation against the
   * per-minute token limit, so the chatbot uses a smaller value.
   */
  maxCompletionTokens?: number;
  /** Provider/model-specific request fields (e.g. reasoning settings). */
  extraBody?: Record<string, unknown>;
  /**
   * Send non-standard tool-call fields back to the provider (Gemini requires its
   * thought_signature). Off by default: other providers may reject unknown fields, which
   * matters when failover moves a conversation from one provider to another.
   */
  echoToolCallExtras?: boolean;
  /** Injected in tests; defaults to the global fetch (Node 20+). */
  fetchImpl?: typeof fetch;
}

/** Error raised for any provider failure. Never contains the API key. */
export class LLMProviderError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly status?: number,
    /** Seconds the provider asked us to wait (HTTP 429 `retry-after`), when provided. */
    public readonly retryAfterSec?: number
  ) {
    super(message);
    this.name = 'LLMProviderError';
  }
}

/** Remove any reasoning block a model might still emit inline. */
const stripThinking = (text: string) => text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();

export class OpenAICompatibleAdapter implements LLMProvider, ChatProvider {
  readonly name: string;
  readonly model: string;
  private readonly url: string;
  private readonly apiKey: string;
  private readonly timeoutMs: number;
  private readonly maxCompletionTokens: number;
  private readonly extraBody: Record<string, unknown>;
  private readonly echoToolCallExtras: boolean;
  private readonly fetchImpl: typeof fetch;

  constructor(options: OpenAICompatibleOptions) {
    this.name = options.name;
    this.model = options.model;
    this.url = `${options.baseUrl.replace(/\/+$/, '')}/chat/completions`;
    this.apiKey = options.apiKey ?? '';
    this.timeoutMs = options.timeoutMs ?? 15000;
    this.maxCompletionTokens = options.maxCompletionTokens ?? 1024;
    this.extraBody = options.extraBody ?? {};
    this.echoToolCallExtras = options.echoToolCallExtras ?? false;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  /** "Groq/openai/gpt-oss-120b": used in logs. */
  get label(): string {
    return `${this.name}/${this.model}`;
  }

  private baseBody(): Record<string, unknown> {
    return {
      model: this.model,
      temperature: 0.2,
      // Reasoning models spend tokens "thinking" before answering; leave headroom.
      max_completion_tokens: this.maxCompletionTokens,
      ...this.extraBody
    };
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
                  ...(this.echoToolCallExtras && c.providerExtras ? c.providerExtras : {}),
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
      throw new LLMProviderError(`Malformed ${this.name} response: missing choices[0].message.content`, 'MALFORMED_RESPONSE');
    }
    const text = stripThinking(message.content);
    if (!text) throw new LLMProviderError(`Empty ${this.name} response`, 'MALFORMED_RESPONSE');
    return text;
  }

  async chat(messages: ChatTurn[], tools?: ToolDefinition[]): Promise<ChatCompletion> {
    const message = await this.post(this.buildChatRequestBody(messages, tools));
    if (!message || typeof message !== 'object') {
      throw new LLMProviderError(`Malformed ${this.name} response: missing choices[0].message`, 'MALFORMED_RESPONSE');
    }

    const toolCalls: ToolCall[] = Array.isArray(message.tool_calls)
      ? message.tool_calls
          .filter((c: any) => c?.function?.name)
          .map((c: any, i: number) => {
            // Keep any non-standard fields (e.g. Gemini's extra_content.google.thought_signature).
            const { id, type: _type, function: fn, ...extras } = c;
            return {
              id: String(id ?? `call_${i}`),
              name: String(fn.name),
              arguments: typeof fn.arguments === 'string' ? fn.arguments : JSON.stringify(fn.arguments ?? {}),
              ...(Object.keys(extras).length ? { providerExtras: extras } : {})
            };
          })
      : [];
    const content = typeof message.content === 'string' ? stripThinking(message.content) : null;

    if (!toolCalls.length && !content) {
      throw new LLMProviderError(`Empty ${this.name} response`, 'MALFORMED_RESPONSE');
    }
    return { content: content || null, toolCalls };
  }

  /** POST with timeout + uniform error mapping; returns choices[0].message. */
  private async post(body: Record<string, unknown>): Promise<any> {
    if (!this.apiKey) {
      throw new LLMProviderError(`${this.name} API key is not configured`, 'NOT_CONFIGURED');
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    let response: Response;
    try {
      response = await this.fetchImpl(this.url, {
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
        aborted
          ? `${this.name} request timed out after ${this.timeoutMs}ms`
          : `${this.name} request failed: ${(err as Error)?.message}`,
        aborted ? 'TIMEOUT' : 'NETWORK_ERROR'
      );
    } finally {
      clearTimeout(timer);
    }

    let data: any;
    try {
      data = await response.json();
    } catch {
      throw new LLMProviderError(
        `${this.name} returned a non-JSON response (HTTP ${response.status})`,
        'MALFORMED_RESPONSE',
        response.status
      );
    }
    // Some OpenAI-compatible endpoints wrap errors in an array.
    const errorObj = Array.isArray(data) ? data[0]?.error : data?.error;

    if (!response.ok) {
      const detail = typeof errorObj?.message === 'string' ? errorObj.message : 'unknown error';
      const retryAfter = Number.parseFloat(response.headers.get('retry-after') ?? '');
      // Groq returns 400 "tool_use_failed" when the model emits a tool call it can't parse.
      const code =
        response.status === 429 ? 'RATE_LIMITED' : errorObj?.code === 'tool_use_failed' ? 'TOOL_CALL_FAILED' : 'HTTP_ERROR';
      throw new LLMProviderError(
        `${this.name} HTTP ${response.status}: ${detail}`,
        code,
        response.status,
        Number.isFinite(retryAfter) ? retryAfter : undefined
      );
    }

    return data?.choices?.[0]?.message;
  }
}
