import path from 'node:path';
import { loadEnv, getConfig } from './config/env.js';
import { createApp } from './app.js';
import { connectMongo, disconnectMongo, isMongoConnected } from './db/mongo.js';
import { HoldingsRepository } from './repositories/holdingsRepository.js';
import { TargetsRepository } from './repositories/targetsRepository.js';
import { MarketDataService } from './services/marketDataService.js';
import { LLMService } from './services/llmService.js';
import { GroqAdapter } from './services/llm/groqAdapter.js';
import { DEFAULT_USER_ID } from './config/constants.js';
import { DigestRepository } from './repositories/digestRepository.js';
import { startDigestCron } from './jobs/weeklyDigest.js';
import { ChatService } from './services/chat/chatService.js';

async function main() {
  loadEnv();
  const config = getConfig();

  await connectMongo(config.mongoUri);
  console.log(`[db] connected to ${config.mongoUri.replace(/\/\/[^@]*@/, '//***@')}`);

  // Composition root: the ONLY place concrete implementations are chosen.
  const holdingsRepo = new HoldingsRepository();
  const targetsRepo = new TargetsRepository();
  const marketData = new MarketDataService({ baseUrl: config.marketDataBaseUrl });
  const deps = {
    userId: DEFAULT_USER_ID,
    holdingsRepo,
    targetsRepo,
    digestRepo: new DigestRepository(),
    marketData,
    llmService: new LLMService(
      new GroqAdapter({ apiKey: config.groqApiKey, model: config.groqModel, timeoutMs: config.groqTimeoutMs })
    ),
    chatService: new ChatService({
      provider: new GroqAdapter({
        apiKey: config.groqApiKey,
        model: config.groqChatModel,
        // A what-if turn makes 2 model calls; allow more time than the one-shot summary.
        timeoutMs: Math.max(config.groqTimeoutMs, 30000),
        // Groq reserves this against the per-minute token limit; chat answers are short.
        maxCompletionTokens: 500
      }),
      userId: DEFAULT_USER_ID,
      holdingsRepo,
      targetsRepo,
      marketData
    }),
    chatRateLimitPerMin: config.chatRateLimitPerMin,
    isDbReady: isMongoConnected
  };

  if (!config.groqApiKey) {
    console.warn('[llm] GROQ_API_KEY is not set: AI summaries will use the rule-based fallback.');
  }

  const app = createApp(deps, {
    corsOrigin: config.nodeEnv === 'production' ? undefined : config.corsOrigin,
    // Hosted behind one reverse proxy in production (Render etc.): use the real client IP.
    trustProxy: config.nodeEnv === 'production' ? 1 : undefined,
    staticDir: path.resolve(__dirname, '../../frontend/dist')
  });

  const server = app.listen(config.port, () => {
    console.log(`[api] PortfolioIQ API on http://localhost:${config.port}/api (LLM: Groq ${config.groqModel})`);
  });

  // Weekly digest (replaces EventBridge + the analyzer Lambda). Same deps, same engine.
  const digestTask = startDigestCron(
    { enabled: config.enableDigestCron, expression: config.digestCron, timezone: config.digestTimezone },
    deps
  );
  console.log(
    digestTask
      ? `[digest] scheduled "${config.digestCron}" (${config.digestTimezone})`
      : '[digest] cron disabled (ENABLE_DIGEST_CRON=false)'
  );

  const shutdown = async (signal: string) => {
    console.log(`[api] ${signal} received, shutting down`);
    await digestTask?.stop();
    server.close();
    await disconnectMongo();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('[api] failed to start:', err);
  process.exit(1);
});
