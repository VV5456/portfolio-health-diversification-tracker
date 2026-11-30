/**
 * `npm run digest`: run the weekly digest once, right now (same code the cron job runs).
 */
import { loadEnv, getConfig } from '../config/env.js';
import { connectMongo, disconnectMongo } from '../db/mongo.js';
import { DEFAULT_USER_ID } from '../config/constants.js';
import { HoldingsRepository } from '../repositories/holdingsRepository.js';
import { TargetsRepository } from '../repositories/targetsRepository.js';
import { DigestRepository } from '../repositories/digestRepository.js';
import { MarketDataService } from '../services/marketDataService.js';
import { LLMService } from '../services/llmService.js';
import { buildProviderChain } from '../services/llm/providerChain.js';
import { runDigest } from '../jobs/weeklyDigest.js';

async function main() {
  loadEnv();
  const config = getConfig();
  await connectMongo(config.mongoUri);
  try {
    const digest = await runDigest({
      userId: DEFAULT_USER_ID,
      holdingsRepo: new HoldingsRepository(),
      targetsRepo: new TargetsRepository(),
      digestRepo: new DigestRepository(),
      marketData: new MarketDataService({ baseUrl: config.marketDataBaseUrl }),
      llmService: new LLMService(
        buildProviderChain(
          config.llmSummaryChain,
          { groq: config.groqApiKey, gemini: config.geminiApiKey },
          { purpose: 'summary', timeoutMs: config.groqTimeoutMs }
        )
      )
    });
    if (digest) console.log(JSON.stringify(digest, null, 2));
  } finally {
    await disconnectMongo();
  }
}

main().catch((err) => {
  console.error('[digest] failed:', err);
  process.exit(1);
});
