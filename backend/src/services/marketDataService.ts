import { Holding, IHoldingsRepository } from '../types/index.js';
import { PriceFetcher } from '../engine/computeAnalysis.js';

export interface MarketPriceResult {
  symbol: string;
  price: number;
  isCached: boolean;
  fetchedAt: string;
}

export class MarketDataError extends Error {
  public code: string;
  public symbol: string;

  constructor(message: string, symbol: string, code: string = 'MARKET_DATA_ERROR') {
    super(message);
    this.name = 'MarketDataError';
    this.symbol = symbol;
    this.code = code;
  }
}

/** Result of validating a ticker with the provider (used when a holding is saved). */
export type SymbolLookup =
  | { status: 'found'; symbol: string; price: number; fetchedAt: string }
  | { status: 'not_found'; symbol: string }
  | { status: 'unavailable'; symbol: string; reason: string };

export class MarketDataService {
  private timeoutMs: number;
  private baseUrl: string;

  constructor(options?: { timeoutMs?: number; baseUrl?: string }) {
    this.timeoutMs = options?.timeoutMs || 5000;
    this.baseUrl = options?.baseUrl || 'https://query1.finance.yahoo.com/v8/finance/chart';
  }

  public normalizeSymbol(symbol: string): string {
    const clean = symbol.trim().toUpperCase();
    if (clean.includes('.')) {
      return clean;
    }
    return `${clean}.NS`;
  }

  async getCurrentPrice(
    stockSymbol: string,
    lastKnownPrice?: number,
    lastFetchedAt?: string
  ): Promise<MarketPriceResult> {
    if (!stockSymbol || typeof stockSymbol !== 'string' || stockSymbol.trim() === '') {
      throw new MarketDataError('Stock symbol is required', stockSymbol, 'INVALID_SYMBOL');
    }

    const rawSymbol = stockSymbol.trim().toUpperCase();
    const querySymbol = this.normalizeSymbol(rawSymbol);
    const now = new Date().toISOString();

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const response = await fetch(`${this.baseUrl}/${encodeURIComponent(querySymbol)}`, {
        signal: controller.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
        }
      });

      clearTimeout(timer);

      if (!response.ok) {
        throw new Error(`HTTP error ${response.status}`);
      }

      const data = (await response.json()) as any;
      const meta = data?.chart?.result?.[0]?.meta;
      const price = meta?.regularMarketPrice;

      if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0) {
        throw new Error('Invalid price value received from provider');
      }

      return {
        symbol: rawSymbol,
        price,
        isCached: false,
        fetchedAt: now
      };
    } catch (error) {
      clearTimeout(timer);

      if (typeof lastKnownPrice === 'number' && Number.isFinite(lastKnownPrice) && lastKnownPrice > 0) {
        return {
          symbol: rawSymbol,
          price: lastKnownPrice,
          isCached: true,
          fetchedAt: lastFetchedAt || now
        };
      }

      throw new MarketDataError(
        `Unable to fetch market price for ${rawSymbol} and no cached price is available.`,
        rawSymbol,
        'PRICE_UNAVAILABLE'
      );
    }
  }

  /**
   * Distinguishes "this ticker does not exist" (provider HTTP 404) from "the provider is
   * down" (network error, timeout, 5xx). Only the first should block saving a holding.
   */
  async lookupSymbol(stockSymbol: string): Promise<SymbolLookup> {
    const rawSymbol = (stockSymbol || '').trim().toUpperCase();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await fetch(`${this.baseUrl}/${encodeURIComponent(this.normalizeSymbol(rawSymbol))}`, {
        signal: controller.signal,
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }
      });
      if (response.status === 404) return { status: 'not_found', symbol: rawSymbol };
      if (!response.ok) return { status: 'unavailable', symbol: rawSymbol, reason: `HTTP ${response.status}` };
      const data = (await response.json()) as any;
      const price = data?.chart?.result?.[0]?.meta?.regularMarketPrice;
      if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0) {
        return { status: 'not_found', symbol: rawSymbol };
      }
      return { status: 'found', symbol: rawSymbol, price, fetchedAt: new Date().toISOString() };
    } catch (error) {
      return { status: 'unavailable', symbol: rawSymbol, reason: (error as Error)?.message || 'network error' };
    } finally {
      clearTimeout(timer);
    }
  }
}

/**
 * Creates a production PriceFetcher adapter connecting MarketDataService and HoldingsRepository
 * to the computeAnalysis engine.
 */
export function createProductionPriceFetcher(
  marketDataService: MarketDataService,
  holdingsRepo: IHoldingsRepository,
  userId: string
): PriceFetcher {
  return async (symbol: string, holding: Holding) => {
    const result = await marketDataService.getCurrentPrice(
      symbol,
      holding.lastKnownPrice,
      holding.lastFetchedAt
    );

    if (!result.isCached) {
      // Persist the fresh price as the fallback for the next outage. Awaited (prices are
      // fetched in parallel, so this costs ~ms) and never fatal: a failed cache write
      // must not fail the analysis.
      try {
        await holdingsRepo.updatePriceCache(userId, holding.stockSymbol, result.price, result.fetchedAt);
      } catch (err) {
        console.error(`[market-data] failed to update price cache for ${holding.stockSymbol}:`, err);
      }
    }

    return {
      price: result.price,
      isCached: result.isCached
    };
  };
}
