import { normalizeCategory } from '../config/sectorLookup.js';
import { ExplanationResult, SummaryExplainer } from '../services/llmService.js';
import { generateFallbackSummary } from '../services/llmFallback.js';
import { mapWithConcurrency } from '../utils/mapWithConcurrency.js';
import {
  Holding,
  CalculatedHolding,
  ConcentrationInfo,
  TargetDriftItem,
  PortfolioAnalysis,
  IHoldingsRepository,
  ITargetsRepository
} from '../types/index.js';

/** Max simultaneous price requests per analysis. */
export const PRICE_FETCH_CONCURRENCY = 6;

export type PriceFetcher = (
  symbol: string,
  holding: Holding
) => Promise<{ price: number; isCached: boolean }>;

function round(num: number, decimals: number = 2): number {
  const factor = Math.pow(10, decimals);
  return Math.round((num + Number.EPSILON) * factor) / factor;
}

type PriceOutcome =
  | { ok: true; price: number; isCached: boolean }
  | { ok: false };

/**
 * Resolve one holding's price: live via priceFetcher, else lastKnownPrice, else unavailable.
 * Never throws, so one bad symbol cannot fail the whole analysis.
 */
async function resolvePrice(h: Holding, priceFetcher?: PriceFetcher): Promise<PriceOutcome> {
  const cached =
    typeof h.lastKnownPrice === 'number' && Number.isFinite(h.lastKnownPrice) && h.lastKnownPrice > 0
      ? h.lastKnownPrice
      : undefined;

  if (priceFetcher) {
    try {
      const fetched = await priceFetcher(h.stockSymbol, h);
      return { ok: true, price: fetched.price, isCached: fetched.isCached };
    } catch {
      // fall through to the cached price
    }
  }

  return cached !== undefined ? { ok: true, price: cached, isCached: true } : { ok: false };
}

async function summarize(
  analysis: Partial<PortfolioAnalysis>,
  llmService: SummaryExplainer | undefined,
  userId: string
): Promise<ExplanationResult> {
  if (llmService) return llmService.explain(analysis, { userId });
  return { summary: generateFallbackSummary(analysis), source: 'fallback' };
}

/**
 * THE single source of truth for portfolio math. Used by GET /api/analysis and the
 * weekly digest job, so the dashboard and the digest can never disagree.
 *
 * Flow: read holdings + targets -> price each holding -> value, invested, gain/loss
 *       -> weights -> sector breakdown -> concentration -> target drift -> AI summary.
 */
export async function computeAnalysis(
  userId: string,
  holdingsRepo: IHoldingsRepository,
  targetsRepo: ITargetsRepository,
  priceFetcher?: PriceFetcher,
  llmService?: SummaryExplainer
): Promise<PortfolioAnalysis> {
  const [rawHoldings, rawTargets] = await Promise.all([
    holdingsRepo.getHoldings(userId),
    targetsRepo.getTargets(userId)
  ]);
  const targets = rawTargets || [];

  if (!rawHoldings || rawHoldings.length === 0) {
    const emptyAnalysis: Partial<PortfolioAnalysis> = {
      totalValue: 0,
      totalInvested: 0,
      totalGainLoss: 0,
      gainLossPercent: 0,
      holdings: [],
      sectorBreakdown: {},
      concentration: {
        top1Percent: 0,
        top3Percent: 0,
        top1Symbol: null,
        flag: 'low',
        flagReason: 'Portfolio is empty.'
      },
      targetDrift: targets.map((t) => ({
        category: normalizeCategory(t.category),
        targetPercent: t.targetPercent,
        actualPercent: 0,
        driftPercent: round(0 - t.targetPercent, 2)
      })),
      unpricedSymbols: []
    };

    const { summary, source } = await summarize(emptyAnalysis, llmService, userId);
    return { ...(emptyAnalysis as PortfolioAnalysis), aiSummary: summary, aiSummarySource: source };
  }

  // 1. Price holdings in parallel (was sequential: ~N x network latency), capped so a large
  //    portfolio does not burst the free price API. resolvePrice never throws.
  const outcomes = await mapWithConcurrency(rawHoldings, PRICE_FETCH_CONCURRENCY, (h) => resolvePrice(h, priceFetcher));

  const priced: Array<{
    holding: Holding;
    currentPrice: number;
    isPriceCached: boolean;
    investedValue: number;
    currentValue: number;
  }> = [];
  const unpriced: Holding[] = [];

  rawHoldings.forEach((h, i) => {
    const outcome = outcomes[i];
    if (!outcome.ok) {
      unpriced.push(h);
      return;
    }
    priced.push({
      holding: h,
      currentPrice: outcome.price,
      isPriceCached: outcome.isCached,
      investedValue: h.avgBuyPrice * h.quantity,
      currentValue: outcome.price * h.quantity
    });
  });

  // 2. Totals (priced holdings only, so value and cost basis stay comparable).
  const totalValue = round(priced.reduce((s, p) => s + p.currentValue, 0), 2);
  const totalInvested = round(priced.reduce((s, p) => s + p.investedValue, 0), 2);
  const totalGainLoss = round(totalValue - totalInvested, 2);
  const gainLossPercent = totalInvested > 0 ? round((totalGainLoss / totalInvested) * 100, 2) : 0;

  // 3. Per-holding metrics and weights.
  const pricedHoldings: CalculatedHolding[] = priced.map((p) => {
    const gainLoss = p.currentValue - p.investedValue;
    return {
      userId: p.holding.userId,
      stockSymbol: p.holding.stockSymbol,
      quantity: p.holding.quantity,
      avgBuyPrice: p.holding.avgBuyPrice,
      sector: normalizeCategory(p.holding.sector),
      currentPrice: round(p.currentPrice, 2),
      investedValue: round(p.investedValue, 2),
      currentValue: round(p.currentValue, 2),
      gainLoss: round(gainLoss, 2),
      gainLossPercent: p.investedValue > 0 ? round((gainLoss / p.investedValue) * 100, 2) : 0,
      weightPercent: totalValue > 0 ? round((p.currentValue / totalValue) * 100, 2) : 0,
      isPriceCached: p.isPriceCached,
      addedAt: p.holding.addedAt,
      updatedAt: p.holding.updatedAt
    };
  });

  const unpricedHoldings: CalculatedHolding[] = unpriced.map((h) => ({
    userId: h.userId,
    stockSymbol: h.stockSymbol,
    quantity: h.quantity,
    avgBuyPrice: h.avgBuyPrice,
    sector: normalizeCategory(h.sector),
    currentPrice: 0,
    investedValue: round(h.avgBuyPrice * h.quantity, 2),
    currentValue: 0,
    gainLoss: 0,
    gainLossPercent: 0,
    weightPercent: 0,
    isPriceCached: false,
    isPriceUnavailable: true,
    addedAt: h.addedAt,
    updatedAt: h.updatedAt
  }));

  // 4. Sector breakdown (% of total current value).
  const sectorValueMap: Record<string, number> = {};
  for (const p of priced) {
    const sector = normalizeCategory(p.holding.sector);
    sectorValueMap[sector] = (sectorValueMap[sector] || 0) + p.currentValue;
  }
  const sectorBreakdown: Record<string, number> = {};
  for (const [sec, val] of Object.entries(sectorValueMap)) {
    sectorBreakdown[sec] = totalValue > 0 ? round((val / totalValue) * 100, 2) : 0;
  }

  // 5. Concentration: top-1 and top-3 weights, rated by top-3.
  const sortedWeights = [...pricedHoldings].sort((a, b) => b.weightPercent - a.weightPercent);
  const top1Percent = sortedWeights.length > 0 ? sortedWeights[0].weightPercent : 0;
  const top1Symbol = sortedWeights.length > 0 ? sortedWeights[0].stockSymbol : null;
  const top3Percent = round(
    sortedWeights.slice(0, 3).reduce((sum, h) => sum + h.weightPercent, 0),
    2
  );

  let flag: ConcentrationInfo['flag'] = 'low';
  let flagReason = 'Portfolio concentration is well balanced.';
  if (top3Percent > 60) {
    flag = 'high';
    flagReason = 'Top 3 holdings make up over 60% of the portfolio.';
  } else if (top3Percent > 40) {
    flag = 'moderate';
    flagReason = 'Top 3 holdings make up over 40% of the portfolio.';
  }
  const concentration: ConcentrationInfo = { top1Percent, top3Percent, top1Symbol, flag, flagReason };

  // 6. Target drift = actual % - target %, only for categories that have a target.
  const targetDrift: TargetDriftItem[] = targets.map((t) => {
    const category = normalizeCategory(t.category);
    const actualPercent = sectorBreakdown[category] || 0;
    return {
      category,
      targetPercent: t.targetPercent,
      actualPercent,
      driftPercent: round(actualPercent - t.targetPercent, 2)
    };
  });

  const unpricedSymbols = unpriced.map((h) => h.stockSymbol);
  const partialAnalysis: Partial<PortfolioAnalysis> = {
    totalValue,
    totalInvested,
    totalGainLoss,
    gainLossPercent,
    holdings: pricedHoldings,
    sectorBreakdown,
    concentration,
    targetDrift
  };

  // 7. Plain-language summary from the COMPUTED numbers only.
  let explanation: ExplanationResult;
  if (pricedHoldings.length === 0) {
    explanation = {
      summary:
        'Current prices are unavailable for every holding, so portfolio value, weights and drift cannot be calculated right now. Please check the stock symbols or try again later.',
      source: 'fallback'
    };
  } else {
    explanation = await summarize(partialAnalysis, llmService, userId);
  }

  return {
    totalValue,
    totalInvested,
    totalGainLoss,
    gainLossPercent,
    holdings: [...pricedHoldings, ...unpricedHoldings],
    sectorBreakdown,
    concentration,
    targetDrift,
    aiSummary: explanation.summary,
    aiSummarySource: explanation.source,
    ...(explanation.generatedAt ? { aiSummaryGeneratedAt: explanation.generatedAt } : {}),
    unpricedSymbols
  };
}
