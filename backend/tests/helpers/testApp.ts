import { Express } from 'express';
import request from 'supertest';
import { createApp } from '../../src/app.js';
import { HoldingsRepository } from '../../src/repositories/holdingsRepository.js';
import { TargetsRepository } from '../../src/repositories/targetsRepository.js';
import { DigestRepository } from '../../src/repositories/digestRepository.js';
import { UserRepository } from '../../src/repositories/userRepository.js';
import { MarketDataService, MarketDataError, MarketPriceResult, SymbolLookup } from '../../src/services/marketDataService.js';
import { LLMService } from '../../src/services/llmService.js';
import { ChatCompletion, ChatProvider, ChatTurn, LLMProvider, ToolDefinition } from '../../src/services/llm/llmProvider.js';
import { ChatService } from '../../src/services/chat/chatService.js';
import { UsageRepository } from '../../src/repositories/usageRepository.js';
import { SummaryCacheRepository } from '../../src/repositories/summaryCacheRepository.js';
import { ChatQuota } from '../../src/services/quota/chatQuota.js';
import { GlobalAiBudget } from '../../src/services/quota/globalAiBudget.js';
import { CachedSummaryService } from '../../src/services/summary/cachedSummaryService.js';
import { AccountDataRepository } from '../../src/repositories/accountDataRepository.js';

/** A plain user id for tests that call jobs/repositories directly (no HTTP, no session). */
export const TEST_USER = 'test-user';
export const TEST_PASSWORD = 'correct-horse-battery';

export type SignedInAgent = ReturnType<typeof request.agent> & { userId: string; username: string; recoveryCode: string };

/**
 * A supertest "browser" that signed up and keeps the session cookie for every later request,
 * like a real logged-in user. `userId` is the new account's id (for checking the DB directly).
 */
export async function signedInAgent(app: Express, username = 'owner'): Promise<SignedInAgent> {
  const agent = request.agent(app);
  const res = await agent.post('/api/auth/signup').send({ username, password: TEST_PASSWORD });
  if (res.status !== 201) throw new Error(`test signup failed: ${res.status} ${JSON.stringify(res.body)}`);
  return Object.assign(agent, {
    userId: String(res.body.user.id),
    username: res.body.user.username as string,
    recoveryCode: res.body.recoveryCode as string
  });
}

/**
 * Stand-in for Yahoo Finance: deterministic prices, no network.
 *  - prices:   symbol -> price returned as "live"
 *  - unknown:  symbols that do not exist (lookup -> not_found)
 *  - down:     simulate a provider outage (lookup -> unavailable, getCurrentPrice -> cache or error)
 */
export class FakeMarketData extends MarketDataService {
  prices: Record<string, number> = {};
  unknown = new Set<string>();
  down = false;

  async lookupSymbol(symbol: string): Promise<SymbolLookup> {
    const s = symbol.toUpperCase();
    if (this.down) return { status: 'unavailable', symbol: s, reason: 'simulated outage' };
    if (this.unknown.has(s) || this.prices[s] === undefined) return { status: 'not_found', symbol: s };
    return { status: 'found', symbol: s, price: this.prices[s], fetchedAt: '2026-01-01T00:00:00.000Z' };
  }

  async getCurrentPrice(symbol: string, lastKnownPrice?: number, lastFetchedAt?: string): Promise<MarketPriceResult> {
    const s = symbol.toUpperCase();
    if (!this.down && this.prices[s] !== undefined) {
      return { symbol: s, price: this.prices[s], isCached: false, fetchedAt: new Date().toISOString() };
    }
    if (lastKnownPrice !== undefined) {
      return { symbol: s, price: lastKnownPrice, isCached: true, fetchedAt: lastFetchedAt ?? '' };
    }
    throw new MarketDataError(`No price for ${s}`, s, 'PROVIDER_ERROR');
  }
}

/** Stand-in for Groq: returns whatever text the test sets (or throws). */
export class FakeLLM implements LLMProvider {
  text =
    'The portfolio is valued at ₹10,000 across two holdings. Most of the value sits in the IT sector. Concentration is high because one holding is over half the portfolio.';
  fail = false;
  calls = 0;

  async generateText(): Promise<string> {
    this.calls++;
    if (this.fail) throw new Error('simulated LLM outage');
    return this.text;
  }
}

/**
 * Stand-in for the Groq chat model: plays back queued completions (or errors) in order,
 * then keeps returning `defaultReply`. Records every request it received.
 */
export class FakeChatModel implements ChatProvider {
  queue: Array<ChatCompletion | Error> = [];
  defaultReply = 'Your portfolio is worth ₹10,000.';
  calls: ChatTurn[][] = [];

  async chat(messages: ChatTurn[], _tools?: ToolDefinition[]): Promise<ChatCompletion> {
    this.calls.push(messages);
    const next = this.queue.shift();
    if (next instanceof Error) throw next;
    return next ?? { content: this.defaultReply, toolCalls: [] };
  }
}

/** Real Express app + real Mongo repositories (in-memory DB); only Yahoo and the LLMs are faked. */
export const TEST_JWT_SECRET = 'test-secret-that-is-at-least-32-characters-long';

export function buildTestApp(
  options: {
    isDbReady?: () => boolean;
    chatRateLimitPerMin?: number;
    trustProxy?: number;
    authRateLimitPerMin?: number;
    chatDailyLimit?: number;
    globalAiDailyLimit?: number;
  } = {}
) {
  const marketData = new FakeMarketData();
  const llm = new FakeLLM();
  const chatModel = new FakeChatModel();
  const holdingsRepo = new HoldingsRepository();
  const targetsRepo = new TargetsRepository();
  const digestRepo = new DigestRepository();
  const userRepo = new UserRepository();
  // A clock tests can move forward (quota days, summary-cache expiry).
  const clock = { offsetMs: 0, advance(ms: number) { this.offsetMs += ms; } };
  const now = () => Date.now() + clock.offsetMs;
  // Same wiring as production: the real summarizer behind the per-user summary cache.
  const usageRepo = new UsageRepository();
  const aiBudget = new GlobalAiBudget(usageRepo, { dailyLimit: options.globalAiDailyLimit ?? 10_000, now });
  const llmService = new CachedSummaryService(new LLMService(llm), new SummaryCacheRepository(), { now, budget: aiBudget });
  const chatQuota = new ChatQuota(usageRepo, { dailyLimit: options.chatDailyLimit ?? 30, now });
  const chatService = new ChatService({
    provider: chatModel,
    holdingsRepo,
    targetsRepo,
    marketData,
    sleep: async () => {}
  });
  const app: Express = createApp({
    holdingsRepo,
    targetsRepo,
    digestRepo,
    marketData,
    llmService,
    chatService,
    chatQuota,
    aiBudget,
    chatRateLimitPerMin: options.chatRateLimitPerMin,
    userRepo,
    session: { secret: TEST_JWT_SECRET, ttlDays: 7, secureCookies: false },
    // Low bcrypt cost keeps tests fast (production uses 12).
    bcryptRounds: 4,
    authRateLimitPerMin: options.authRateLimitPerMin ?? 1000,
    accountData: new AccountDataRepository(),
    now,
    isDbReady: options.isDbReady
  }, { trustProxy: options.trustProxy });
  return { app, marketData, llm, llmService, chatModel, chatService, holdingsRepo, targetsRepo, digestRepo, userRepo, clock, chatQuota, aiBudget };
}
