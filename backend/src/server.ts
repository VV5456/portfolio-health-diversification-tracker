import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { loadEnv, getConfig, resolveJwtSecret } from './config/env.js';
import { UserRepository } from './repositories/userRepository.js';
import { createEmailService, resolveAppBaseUrl } from './services/email/emailService.js';
import { createApp } from './app.js';
import { connectMongo, disconnectMongo, isMongoConnected } from './db/mongo.js';
import { HoldingsRepository } from './repositories/holdingsRepository.js';
import { TargetsRepository } from './repositories/targetsRepository.js';
import { MarketDataService } from './services/marketDataService.js';
import { LLMService } from './services/llmService.js';
import { buildProviderChain } from './services/llm/providerChain.js';
import { AccountDataRepository } from './repositories/accountDataRepository.js';
import { DigestRepository } from './repositories/digestRepository.js';
import { startDigestCron } from './jobs/weeklyDigest.js';
import { ChatService } from './services/chat/chatService.js';
import { ChatQuota } from './services/quota/chatQuota.js';
import { UsageRepository } from './repositories/usageRepository.js';
import { SummaryCacheRepository } from './repositories/summaryCacheRepository.js';
import { CachedSummaryService } from './services/summary/cachedSummaryService.js';

async function main() {
  loadEnv();
  const config = getConfig();
  // Fail fast (before connecting anything) if production has no strong session secret.
  const jwtSecret = resolveJwtSecret(config, () => randomBytes(48).toString('base64url'));
  // Likewise for email: production needs Resend and a real https address for links.
  const emailService = createEmailService(config);
  const appBaseUrl = resolveAppBaseUrl(config);

  await connectMongo(config.mongoUri);
  console.log(`[db] connected to ${config.mongoUri.replace(/\/\/[^@]*@/, '//***@')}`);

  // Composition root: the ONLY place concrete implementations are chosen.
  const holdingsRepo = new HoldingsRepository();
  const targetsRepo = new TargetsRepository();
  const marketData = new MarketDataService({ baseUrl: config.marketDataBaseUrl });

  // LLM provider chains with automatic failover (e.g. Groq → Gemini).
  const llmKeys = { groq: config.groqApiKey, groqChat: config.groqChatApiKey, gemini: config.geminiApiKey };
  const summaryProvider = buildProviderChain(config.llmSummaryChain, llmKeys, {
    purpose: 'summary',
    timeoutMs: config.groqTimeoutMs
  });
  const chatProvider = buildProviderChain(config.llmChatChain, llmKeys, {
    purpose: 'chat',
    // A what-if turn makes 2 model calls; allow more time than the one-shot summary.
    timeoutMs: Math.max(config.groqTimeoutMs, 30000),
    // Providers reserve this against per-minute token limits; chat answers are short.
    maxCompletionTokens: 500
  });
  console.log(`[llm] summary chain: ${summaryProvider.labels.join(' → ')}`);
  console.log(`[llm] chat chain:    ${chatProvider.labels.join(' → ')}`);
  console.log(`[email] ${emailService.name === 'resend' ? 'sending with Resend' : 'dev mode: emails are printed here, not sent'} (links → ${appBaseUrl})`);

  const accountData = new AccountDataRepository();
  const deps = {
    accountData,
    holdingsRepo,
    targetsRepo,
    digestRepo: new DigestRepository(),
    marketData,
    // Reuse a user's AI summary while their portfolio is unchanged (saves most LLM calls).
    llmService: new CachedSummaryService(new LLMService(summaryProvider), new SummaryCacheRepository(), {
      ttlMs: config.summaryCacheTtlMinutes * 60_000
    }),
    chatQuota: new ChatQuota(new UsageRepository(), { dailyLimit: config.chatDailyLimit }),
    chatService: new ChatService({
      provider: chatProvider,
      holdingsRepo,
      targetsRepo,
      marketData
    }),
    chatRateLimitPerMin: config.chatRateLimitPerMin,
    userRepo: new UserRepository(),
    session: { secret: jwtSecret, ttlDays: config.sessionTtlDays, secureCookies: config.nodeEnv === 'production' },
    bcryptRounds: config.bcryptRounds,
    authRateLimitPerMin: config.authRateLimitPerMin,
    emailService,
    appBaseUrl,
    isDbReady: isMongoConnected
  };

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
  // Every verified user with holdings, 2 at a time; cached summaries are reused.
  const digestTask = startDigestCron(
    { enabled: config.enableDigestCron, expression: config.digestCron, timezone: config.digestTimezone },
    { ...deps, listUserIds: () => accountData.listDigestUserIds() }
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
