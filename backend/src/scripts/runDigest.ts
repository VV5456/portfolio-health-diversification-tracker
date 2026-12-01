/**
 * `npm run digest`: run the weekly digest once, right now, for every verified user with
 * holdings (the same code the cron job runs).
 */
import { loadEnv, getConfig } from '../config/env.js';
import { connectMongo, disconnectMongo } from '../db/mongo.js';
import { AccountDataRepository } from '../repositories/accountDataRepository.js';
import { SummaryCacheRepository } from '../repositories/summaryCacheRepository.js';
import { CachedSummaryService } from '../services/summary/cachedSummaryService.js';
import { HoldingsRepository } from '../repositories/holdingsRepository.js';
import { TargetsRepository } from '../repositories/targetsRepository.js';
import { DigestRepository } from '../repositories/digestRepository.js';
import { MarketDataService } from '../services/marketDataService.js';
import { LLMService } from '../services/llmService.js';
import { buildProviderChain } from '../services/llm/providerChain.js';
import { runDigestForAllUsers } from '../jobs/weeklyDigest.js';

async function main() {
  loadEnv();
  const config = getConfig();
  await connectMongo(config.mongoUri);
  try {
    const accountData = new AccountDataRepository();
    const report = await runDigestForAllUsers({
      listUserIds: () => accountData.listDigestUserIds(),
      holdingsRepo: new HoldingsRepository(),
      targetsRepo: new TargetsRepository(),
      digestRepo: new DigestRepository(),
      marketData: new MarketDataService({ baseUrl: config.marketDataBaseUrl }),
      llmService: new CachedSummaryService(new LLMService(
        buildProviderChain(
          config.llmSummaryChain,
          { groq: config.groqApiKey, gemini: config.geminiApiKey },
          { purpose: 'summary', timeoutMs: config.groqTimeoutMs }
        )
      ), new SummaryCacheRepository(), { ttlMs: config.summaryCacheTtlMinutes * 60_000 })
    });
    console.log(JSON.stringify(report));
  } finally {
    await disconnectMongo();
  }
}

main().catch((err) => {
  console.error('[digest] failed:', err);
  process.exit(1);
});
