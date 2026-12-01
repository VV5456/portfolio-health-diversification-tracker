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
import { EmailMessage, EmailSendError, EmailService } from '../../src/services/email/emailService.js';
import { UserModel } from '../../src/models/User.js';
import { UsageRepository } from '../../src/repositories/usageRepository.js';
import { SummaryCacheRepository } from '../../src/repositories/summaryCacheRepository.js';
import { ChatQuota } from '../../src/services/quota/chatQuota.js';
import { CachedSummaryService } from '../../src/services/summary/cachedSummaryService.js';
import { AccountDataRepository } from '../../src/repositories/accountDataRepository.js';

/** A plain user id for tests that call jobs/repositories directly (no HTTP, no session). */
export const TEST_USER = 'test-user';
export const TEST_PASSWORD = 'correct-horse-battery';

export type SignedInAgent = ReturnType<typeof request.agent> & { userId: string; email: string };

/**
 * A supertest "browser" that signed up and keeps the session cookie for every later request,
 * like a real logged-in user. `userId` is the new account's id (for checking the DB directly).
 */
export async function signedInAgent(
  app: Express,
  email = 'owner@example.com',
  options: { verified?: boolean } = {}
): Promise<SignedInAgent> {
  const agent = request.agent(app);
  const res = await agent.post('/api/auth/signup').send({ email, password: TEST_PASSWORD });
  if (res.status !== 201) throw new Error(`test signup failed: ${res.status} ${JSON.stringify(res.body)}`);
  // Shortcut for tests that need a verified account (the real flow is covered in authEmail.api.test.ts).
  if (options.verified) await UserModel.updateOne({ _id: res.body.user.id }, { $set: { emailVerified: true } });
  return Object.assign(agent, { userId: String(res.body.user.id), email: res.body.user.email as string });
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

/** Stand-in for Resend: records every email instead of sending it (or fails on demand). */
export class RecordingEmailService implements EmailService {
  readonly name = 'recording';
  sent: EmailMessage[] = [];
  fail = false;

  async send(message: EmailMessage): Promise<void> {
    if (this.fail) throw new EmailSendError('Resend HTTP 503: simulated outage', 503);
    this.sent.push(message);
  }

  /** The token from the newest email to `to` whose link goes to `path` (e.g. '/verify-email'). */
  lastToken(to: string, path: '/verify-email' | '/reset-password'): string | undefined {
    const mail = [...this.sent].reverse().find((m) => m.to === to && m.text.includes(path));
    return mail?.text.match(/[?&]token=([A-Za-z0-9_-]+)/)?.[1];
  }
}

export const TEST_APP_BASE_URL = 'https://app.example.test';

/** Real Express app + real Mongo repositories (in-memory DB); only Yahoo, Groq and email are faked. */
export const TEST_JWT_SECRET = 'test-secret-that-is-at-least-32-characters-long';

export function buildTestApp(
  options: {
    isDbReady?: () => boolean;
    chatRateLimitPerMin?: number;
    trustProxy?: number;
    authRateLimitPerMin?: number;
    chatDailyLimit?: number;
  } = {}
) {
  const marketData = new FakeMarketData();
  const llm = new FakeLLM();
  const chatModel = new FakeChatModel();
  const holdingsRepo = new HoldingsRepository();
  const targetsRepo = new TargetsRepository();
  const digestRepo = new DigestRepository();
  const userRepo = new UserRepository();
  const email = new RecordingEmailService();
  // A clock tests can move forward (token expiry, email cooldowns).
  const clock = { offsetMs: 0, advance(ms: number) { this.offsetMs += ms; } };
  const now = () => Date.now() + clock.offsetMs;
  // Same wiring as production: the real summarizer behind the per-user summary cache.
  const llmService = new CachedSummaryService(new LLMService(llm), new SummaryCacheRepository(), { now });
  const chatQuota = new ChatQuota(new UsageRepository(), { dailyLimit: options.chatDailyLimit ?? 30, now });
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
    chatRateLimitPerMin: options.chatRateLimitPerMin,
    userRepo,
    session: { secret: TEST_JWT_SECRET, ttlDays: 7, secureCookies: false },
    // Low bcrypt cost keeps tests fast (production uses 12).
    bcryptRounds: 4,
    authRateLimitPerMin: options.authRateLimitPerMin ?? 1000,
    emailService: email,
    accountData: new AccountDataRepository(),
    appBaseUrl: TEST_APP_BASE_URL,
    now,
    isDbReady: options.isDbReady
  }, { trustProxy: options.trustProxy });
  return { app, marketData, llm, llmService, chatModel, chatService, holdingsRepo, targetsRepo, digestRepo, userRepo, email, clock, chatQuota };
}
