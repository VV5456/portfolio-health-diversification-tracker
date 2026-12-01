import cron, { ScheduledTask } from 'node-cron';
import { computeAnalysis } from '../engine/computeAnalysis.js';
import { createProductionPriceFetcher, MarketDataService } from '../services/marketDataService.js';
import { SummaryExplainer } from '../services/llmService.js';
import { Digest, IDigestRepository, IHoldingsRepository, ITargetsRepository } from '../types/index.js';
import { mapWithConcurrency } from '../utils/mapWithConcurrency.js';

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
    console.log(`[digest] ${userId}: no holdings; skipping`);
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
    `[digest] ${userId}: saved, value ₹${digest.totalValue}, ${digest.gainLossPercent}% gain/loss, ` +
      `concentration ${digest.concentration.flag}, summary from ${digest.aiSummarySource}`
  );
  return digest;
}

/** The digest for every eligible user: everything runDigest needs except the user. */
export type DigestJobDeps = Omit<DigestDeps, 'userId'> & {
  /** Who gets a digest (in production: verified accounts that have holdings). */
  listUserIds: () => Promise<string[]>;
  /** Users processed at once. Low, because each may need an LLM call on a shared quota. */
  concurrency?: number;
};

export interface DigestRunReport {
  users: number;
  saved: number;
  skipped: number;
  failed: number;
}

/**
 * One weekly run for all users. A failure for one user (a bad symbol, a DB hiccup) is logged
 * and counted, and never stops the others.
 */
export async function runDigestForAllUsers(deps: DigestJobDeps, now: () => Date = () => new Date()): Promise<DigestRunReport> {
  const { listUserIds, concurrency = 2, ...shared } = deps;
  const userIds = await listUserIds();
  const report: DigestRunReport = { users: userIds.length, saved: 0, skipped: 0, failed: 0 };

  await mapWithConcurrency(userIds, concurrency, async (userId) => {
    try {
      const digest = await runDigest({ ...shared, userId }, now);
      if (digest) report.saved++;
      else report.skipped++;
    } catch (err) {
      report.failed++;
      console.error(`[digest] ${userId}: failed: ${(err as Error)?.message}`);
    }
  });

  console.log(`[digest] run complete: ${report.users} users, ${report.saved} saved, ${report.skipped} skipped, ${report.failed} failed`);
  return report;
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
export function startDigestCron(options: DigestScheduleOptions, deps: DigestJobDeps): ScheduledTask | null {
  if (!options.enabled) return null;
  if (!cron.validate(options.expression)) {
    throw new Error(`Invalid DIGEST_CRON expression: "${options.expression}"`);
  }

  return cron.schedule(
    options.expression,
    async () => {
      try {
        await runDigestForAllUsers(deps);
      } catch (err) {
        // A failed run must never crash the API; the next scheduled run tries again.
        console.error('[digest] run failed:', err);
      }
    },
    { name: 'weekly-digest', timezone: options.timezone, noOverlap: true }
  );
}
