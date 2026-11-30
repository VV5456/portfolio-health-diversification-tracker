import { ChatCompletion, ChatProvider, ChatTurn, LLMProvider, ToolDefinition } from './llmProvider.js';
import { LLMProviderError } from './openAICompatibleAdapter.js';

/** How long to skip a provider whose API key was rejected (401/403). */
export const AUTH_FAILURE_COOLDOWN_MS = 5 * 60_000;

/** A provider that can both summarise and chat, with a label for logs. */
export interface NamedProvider extends LLMProvider, ChatProvider {
  readonly label: string;
}

export interface FailoverOptions {
  /** Used when a 429 has no retry-after. */
  defaultCooldownSec?: number;
  now?: () => number;
  log?: (msg: string) => void;
}

/**
 * Tries providers in order (e.g. Groq gpt-oss-120b → Groq gpt-oss-20b → Gemini) and moves on
 * when one fails with a provider error: rate limit, timeout, network, 5xx, bad key, malformed
 * or unparseable tool call. A rate-limited provider is skipped until its retry-after passes,
 * so busy minutes don't waste a request on it every time.
 *
 * Because every provider limit (tokens/min, requests/day) is per account AND per model,
 * chaining models and vendors adds real capacity, which extra API keys on one account don't.
 */
export class FailoverProvider implements LLMProvider, ChatProvider {
  private readonly cooldownUntil = new Map<NamedProvider, number>();
  private readonly defaultCooldownMs: number;
  private readonly now: () => number;
  private readonly log: (msg: string) => void;

  constructor(private readonly providers: NamedProvider[], options: FailoverOptions = {}) {
    if (providers.length === 0) throw new Error('FailoverProvider needs at least one provider');
    this.defaultCooldownMs = (options.defaultCooldownSec ?? 20) * 1000;
    this.now = options.now ?? Date.now;
    this.log = options.log ?? ((m) => console.warn(m));
  }

  get labels(): string[] {
    return this.providers.map((p) => p.label);
  }

  generateText(systemPrompt: string, userPrompt: string): Promise<string> {
    return this.run((p) => p.generateText(systemPrompt, userPrompt));
  }

  chat(messages: ChatTurn[], tools?: ToolDefinition[]): Promise<ChatCompletion> {
    return this.run((p) => p.chat(messages, tools));
  }

  private async run<T>(call: (p: NamedProvider) => Promise<T>): Promise<T> {
    const t = this.now();
    const available = this.providers.filter((p) => (this.cooldownUntil.get(p) ?? 0) <= t);

    if (available.length === 0) {
      // Everyone is cooling down: report the shortest wait so callers can say "try again in N s".
      const waitMs = Math.min(...this.providers.map((p) => (this.cooldownUntil.get(p) ?? t) - t));
      throw new LLMProviderError('All LLM providers are rate limited', 'RATE_LIMITED', 429, Math.ceil(waitMs / 1000));
    }

    let lastError: unknown;
    for (const [i, provider] of available.entries()) {
      try {
        const result = await call(provider);
        if (i > 0) this.log(`[llm] served by fallback ${provider.label}`);
        return result;
      } catch (err) {
        // Programming errors are not a reason to switch vendor: surface them.
        if (!(err instanceof LLMProviderError)) throw err;
        lastError = err;
        if (err.code === 'RATE_LIMITED') {
          const ms = err.retryAfterSec !== undefined ? err.retryAfterSec * 1000 : this.defaultCooldownMs;
          this.cooldownUntil.set(provider, this.now() + ms);
        } else if (err.status === 401 || err.status === 403) {
          // A rejected key won't fix itself in seconds: stop paying a round trip for it on every call.
          this.cooldownUntil.set(provider, this.now() + AUTH_FAILURE_COOLDOWN_MS);
        }
        const next = available[i + 1];
        this.log(`[llm] ${provider.label} failed (${err.code})${next ? `; trying ${next.label}` : ''}`);
      }
    }
    throw lastError;
  }
}
