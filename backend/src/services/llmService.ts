import { PortfolioAnalysis } from '../types/index.js';
import { LLMProvider } from './llm/llmProvider.js';
import { GroqAdapter } from './llm/groqAdapter.js';
import { buildLLMPrompt } from './llmPrompt.js';
import { validateLLMOutput } from './llmValidator.js';
import { generateFallbackSummary } from './llmFallback.js';

export type SummarySource = 'llm' | 'fallback';

export interface ExplanationResult {
  summary: string;
  /** 'llm' = model text that passed validation; 'fallback' = deterministic template. */
  source: SummarySource;
  /** Why the fallback was used (empty portfolio, provider error, validation failure). */
  reason?: string;
}

/**
 * Guardrail pipeline:  computed analysis -> prompt -> LLM -> validator -> (text | fallback)
 * The user never sees unvalidated model output.
 */
export class LLMService {
  private provider: LLMProvider;

  constructor(provider?: LLMProvider) {
    this.provider =
      provider ??
      new GroqAdapter({
        apiKey: process.env.GROQ_API_KEY,
        model: process.env.GROQ_MODEL,
        timeoutMs: Number(process.env.GROQ_TIMEOUT_MS) || undefined
      });
  }

  async explain(analysis: Partial<PortfolioAnalysis>): Promise<ExplanationResult> {
    if (!analysis.holdings || analysis.holdings.length === 0) {
      return { summary: generateFallbackSummary(analysis), source: 'fallback', reason: 'empty portfolio' };
    }

    try {
      const { systemPrompt, userPrompt } = buildLLMPrompt(analysis);
      const raw = await this.provider.generateText(systemPrompt, userPrompt);
      const validation = validateLLMOutput(raw);

      if (validation.isValid) {
        return { summary: raw.trim(), source: 'llm' };
      }

      console.warn(`[llm] validation failed (${validation.reason}); using fallback summary`);
      return { summary: generateFallbackSummary(analysis), source: 'fallback', reason: validation.reason };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[llm] provider error (${message}); using fallback summary`);
      return { summary: generateFallbackSummary(analysis), source: 'fallback', reason: message };
    }
  }

  /** Convenience wrapper returning only the text. */
  async generateExplanation(analysis: Partial<PortfolioAnalysis>): Promise<string> {
    return (await this.explain(analysis)).summary;
  }
}
