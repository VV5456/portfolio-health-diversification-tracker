import { GroqAdapter } from './groqAdapter.js';
import { GeminiAdapter } from './geminiAdapter.js';
import { FailoverProvider, NamedProvider } from './failoverProvider.js';

export interface ProviderKeys {
  groq?: string;
  /** Optional separate Groq key for the chatbot (isolation/rotation, NOT extra capacity). */
  groqChat?: string;
  gemini?: string;
}

export interface ChainOptions {
  timeoutMs?: number;
  maxCompletionTokens?: number;
  /** Which Groq key to use for this chain. */
  purpose?: 'summary' | 'chat';
  log?: (msg: string) => void;
}

/**
 * Parses "groq:qwen/qwen3.8-27b,gemini:gemini-3.5-flash-lite" into a FailoverProvider.
 * Entries whose provider has no API key are skipped (with a warning) instead of failing at runtime.
 */
export function buildProviderChain(spec: string, keys: ProviderKeys, options: ChainOptions = {}): FailoverProvider {
  const log = options.log ?? ((m: string) => console.warn(m));
  const providers: NamedProvider[] = [];

  for (const raw of spec.split(',').map((s) => s.trim()).filter(Boolean)) {
    const sep = raw.indexOf(':');
    if (sep <= 0 || sep === raw.length - 1) throw new Error(`Invalid LLM chain entry "${raw}" (expected provider:model)`);
    const vendor = raw.slice(0, sep).toLowerCase();
    const model = raw.slice(sep + 1);
    const common = { model, timeoutMs: options.timeoutMs, maxCompletionTokens: options.maxCompletionTokens };

    if (vendor === 'groq') {
      const apiKey = (options.purpose === 'chat' && keys.groqChat) || keys.groq;
      if (!apiKey) {
        log(`[llm] skipping ${raw}: GROQ_API_KEY is not set`);
        continue;
      }
      providers.push(new GroqAdapter({ ...common, apiKey }));
    } else if (vendor === 'gemini') {
      if (!keys.gemini) {
        log(`[llm] skipping ${raw}: GEMINI_API_KEY is not set`);
        continue;
      }
      providers.push(new GeminiAdapter({ ...common, apiKey: keys.gemini }));
    } else {
      throw new Error(`Unknown LLM provider "${vendor}" in "${raw}" (supported: groq, gemini)`);
    }
  }

  if (providers.length === 0) {
    // Keep the app running: a key-less Groq adapter fails with NOT_CONFIGURED -> rule-based fallback.
    log('[llm] no LLM provider configured: AI text will use the rule-based fallback');
    providers.push(new GroqAdapter({ apiKey: '', model: 'unconfigured' }));
  }
  return new FailoverProvider(providers, { log });
}
