import { Express } from 'express';
import { createApp } from '../../src/app.js';
import { HoldingsRepository } from '../../src/repositories/holdingsRepository.js';
import { TargetsRepository } from '../../src/repositories/targetsRepository.js';
import { DigestRepository } from '../../src/repositories/digestRepository.js';
import { MarketDataService, MarketDataError, MarketPriceResult, SymbolLookup } from '../../src/services/marketDataService.js';
import { LLMService } from '../../src/services/llmService.js';
import { LLMProvider } from '../../src/services/llm/llmProvider.js';

export const TEST_USER = 'test-user';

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

/** Real Express app + real Mongo repositories (in-memory DB); only Yahoo and Groq are faked. */
export function buildTestApp(options: { isDbReady?: () => boolean } = {}) {
  const marketData = new FakeMarketData();
  const llm = new FakeLLM();
  const holdingsRepo = new HoldingsRepository();
  const targetsRepo = new TargetsRepository();
  const digestRepo = new DigestRepository();
  const llmService = new LLMService(llm);
  const app: Express = createApp({
    userId: TEST_USER,
    holdingsRepo,
    targetsRepo,
    digestRepo,
    marketData,
    llmService,
    isDbReady: options.isDbReady
  });
  return { app, marketData, llm, llmService, holdingsRepo, targetsRepo, digestRepo };
}
