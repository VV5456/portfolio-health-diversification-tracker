import { createHash } from 'node:crypto';
import { PortfolioAnalysis } from '../../types/index.js';
import { ExplanationResult, SummaryExplainer, SummaryContext } from '../llmService.js';
import { ISummaryCacheRepository } from '../../repositories/summaryCacheRepository.js';
import { AiBudget } from '../quota/globalAiBudget.js';
import { generateFallbackSummary } from '../llmFallback.js';

export const DEFAULT_SUMMARY_TTL_MS = 30 * 60 * 1000;

/**
 * What the summary is "about": the positions and the targets. Prices are deliberately left out.
 * They change every few seconds, so including them would mean the cache never hits. The response
 * says when the summary was written ("as of 14:05") instead.
 * Editing a holding or a target changes the fingerprint, so the cache invalidates itself.
 */
export function summaryFingerprint(analysis: Partial<PortfolioAnalysis>): string {
  const holdings = (analysis.holdings ?? [])
    .map((h) => `${h.stockSymbol}:${h.quantity}:${h.avgBuyPrice}`)
    .sort();
  const targets = (analysis.targetDrift ?? []).map((t) => `${t.category}:${t.targetPercent}`).sort();
  return createHash('sha256').update(JSON.stringify({ holdings, targets })).digest('hex');
}

export interface CachedSummaryOptions {
  ttlMs?: number;
  now?: () => number;
  /** App-wide daily AI cap: when it's used up, new summaries are rule-based until midnight IST. */
  budget?: AiBudget;
}

/**
 * Wraps the real summarizer: reuse the user's last validated AI summary while their portfolio
 * hasn't changed (and it is younger than the TTL). Every dashboard load used to cost one LLM call;
 * now it's about one per portfolio change per 30 minutes.
 *
 *  - Only model answers ('llm') are cached. A fallback is retried next time, when the AI may be back.
 *  - Concurrent misses for the same user share one LLM call (two tabs loading at once).
 *  - A cache read/write failure never breaks the summary; it just falls through to the model.
 */
export class CachedSummaryService implements SummaryExplainer {
  private readonly ttlMs: number;
  private readonly now: () => number;
  private readonly budget?: AiBudget;
  private readonly inFlight = new Map<string, Promise<ExplanationResult>>();

  constructor(
    private readonly inner: SummaryExplainer,
    private readonly cache: ISummaryCacheRepository,
    options: CachedSummaryOptions = {}
  ) {
    this.ttlMs = options.ttlMs ?? DEFAULT_SUMMARY_TTL_MS;
    this.now = options.now ?? Date.now;
    this.budget = options.budget;
  }

  async explain(analysis: Partial<PortfolioAnalysis>, context?: SummaryContext): Promise<ExplanationResult> {
    const userId = context?.userId;
    if (!userId || !analysis.holdings?.length) return this.inner.explain(analysis, context);

    const fingerprint = summaryFingerprint(analysis);
    const cached = await this.cache.get(userId).catch(() => null);
    if (cached && cached.fingerprint === fingerprint && this.now() - Date.parse(cached.generatedAt) < this.ttlMs) {
      return { summary: cached.summary, source: 'llm', generatedAt: cached.generatedAt, cached: true };
    }

    const key = `${userId}:${fingerprint}`;
    const pending = this.inFlight.get(key);
    if (pending) return pending;

    const run = (async (): Promise<ExplanationResult> => {
      if (this.budget && !(await this.budget.tryConsume())) {
        return { summary: generateFallbackSummary(analysis), source: 'fallback', reason: 'daily AI limit reached' };
      }
      const result = await this.inner.explain(analysis, context);
      if (result.source === 'llm') {
        const generatedAt = new Date(this.now()).toISOString();
        await this.cache
          .put(userId, { fingerprint, summary: result.summary, generatedAt }, new Date(this.now() + this.ttlMs))
          .catch((err) => console.warn(`[summary] cache write failed: ${(err as Error)?.message}`));
        return { ...result, generatedAt };
      }
      return result;
    })().finally(() => this.inFlight.delete(key));

    this.inFlight.set(key, run);
    return run;
  }
}
