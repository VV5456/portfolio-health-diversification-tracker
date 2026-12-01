import cron, { ScheduledTask } from 'node-cron';
import { computeAnalysis } from '../engine/computeAnalysis.js';
import { createProductionPriceFetcher, MarketDataService } from '../services/marketDataService.js';
import { SummaryExplainer } from '../services/llmService.js';
import { Digest, IDigestRepository, IHoldingsRepository, ITargetsRepository } from '../types/index.js';

export interface DigestDeps {
  userId: string;
  holdingsRepo: IHoldingsRepository;
  targetsRepo: ITargetsRepository;
  marketData: MarketDataService;
  llmService: SummaryExplainer;
  digestRepo: IDigestRepository;
}

/**
 * Runs ONE digest: the same computeAnalysis() the dashboard uses (no duplicated math),
 * then saves a snapshot to the `digests` collection.
 * Returns null (and saves nothing) when the user has no holdings.
 */
export async function runDigest(deps: DigestDeps, now: () => Date = () => new Date()): Promise<Digest | null> {
  const { userId, holdingsRepo, targetsRepo, marketData, llmService, digestRepo } = deps;
  const priceFetcher = createProductionPriceFetcher(marketData, holdingsRepo, userId);
  const analysis = await computeAnalysis(userId, holdingsRepo, targetsRepo, priceFetcher, llmService);

  if (analysis.holdings.length === 0) {
    console.log('[digest] no holdings; skipping');
    return null;
  }

  const digest: Digest = {
    userId,
    generatedAt: now().toISOString(),
    holdingsCount: analysis.holdings.length,
    totalValue: analysis.totalValue,
    totalInvested: analysis.totalInvested,
    totalGainLoss: analysis.totalGainLoss,
    gainLossPercent: analysis.gainLossPercent,
    sectorBreakdown: analysis.sectorBreakdown,
    concentration: analysis.concentration,
    targetDrift: analysis.targetDrift,
    aiSummary: analysis.aiSummary,
    aiSummarySource: analysis.aiSummarySource ?? 'fallback',
    unpricedSymbols: analysis.unpricedSymbols ?? []
  };
  await digestRepo.saveDigest(digest);
  console.log(
    `[digest] saved: value ₹${digest.totalValue}, ${digest.gainLossPercent}% gain/loss, ` +
      `concentration ${digest.concentration.flag}, summary from ${digest.aiSummarySource}`
  );
  return digest;
}

export interface DigestScheduleOptions {
  enabled: boolean;
  /** 5-field cron expression, e.g. "0 9 * * 1" = Mondays 09:00. */
  expression: string;
  timezone: string;
}

/**
 * Schedules runDigest with node-cron inside the API process (replaces the AWS
 * EventBridge rule + analyzer Lambda). Returns the task so the server can stop it
 * on shutdown, or null when disabled. An invalid expression fails fast at startup.
 */
export function startDigestCron(options: DigestScheduleOptions, deps: DigestDeps): ScheduledTask | null {
  if (!options.enabled) return null;
  if (!cron.validate(options.expression)) {
    throw new Error(`Invalid DIGEST_CRON expression: "${options.expression}"`);
  }

  return cron.schedule(
    options.expression,
    async () => {
      try {
        await runDigest(deps);
      } catch (err) {
        // A failed run must never crash the API; the next scheduled run tries again.
        console.error('[digest] run failed:', err);
      }
    },
    { name: 'weekly-digest', timezone: options.timezone, noOverlap: true }
  );
}
