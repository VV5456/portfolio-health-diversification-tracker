import { getSectorForSymbol } from '../config/sectorLookup.js';
import { MarketDataService } from '../services/marketDataService.js';
import { Holding, IHoldingsRepository, ITargetsRepository, TargetAllocation } from '../types/index.js';

export interface SeedHolding {
  stockSymbol: string;
  quantity: number;
  avgBuyPrice: number;
  /** Used as the cached price if the live lookup fails (keeps the demo working offline). */
  lastKnownPrice?: number;
}
export interface SeedTarget {
  category: string;
  targetPercent: number;
}
export interface SeedData {
  holdings: SeedHolding[];
  targets: SeedTarget[];
}

/**
 * Demo portfolio for interviews/screenshots: 5 holdings across 4 sectors, deliberately
 * IT-heavy so concentration and drift are non-trivial, with targets that differ from
 * the actual weights (and include a sector with no holdings: Pharmaceuticals).
 */
export const DEMO_PORTFOLIO: SeedData = {
  holdings: [
    // Buy prices chosen (Nov 2026 levels) to give a realistic mix of gains and losses.
    { stockSymbol: 'TCS', quantity: 15, avgBuyPrice: 3100 },
    { stockSymbol: 'INFY', quantity: 40, avgBuyPrice: 1050 },
    { stockSymbol: 'HDFCBANK', quantity: 30, avgBuyPrice: 780 },
    { stockSymbol: 'RELIANCE', quantity: 25, avgBuyPrice: 1150 },
    { stockSymbol: 'ITC', quantity: 120, avgBuyPrice: 360 }
  ],
  targets: [
    { category: 'IT', targetPercent: 30 },
    { category: 'Banking', targetPercent: 25 },
    { category: 'Energy', targetPercent: 20 },
    { category: 'FMCG', targetPercent: 15 },
    { category: 'Pharmaceuticals', targetPercent: 10 }
  ]
};

export interface SeedResult {
  holdings: Holding[];
  targets: TargetAllocation[];
  /** Symbols whose live price could not be fetched (no price cache seeded unless provided). */
  unpriced: string[];
}

/**
 * Replaces the user's holdings and targets with `data`.
 * If `marketData` is given, each holding's price cache is seeded from a live lookup,
 * so the dashboard still works if Yahoo is down later.
 */
export async function seedDatabase(
  userId: string,
  data: SeedData,
  repos: { holdingsRepo: IHoldingsRepository; targetsRepo: ITargetsRepository },
  marketData?: Pick<MarketDataService, 'lookupSymbol'>,
  now: () => Date = () => new Date()
): Promise<SeedResult> {
  const { holdingsRepo, targetsRepo } = repos;
  const ts = now().toISOString();

  // 1. Remove holdings that are not part of the seed.
  const keep = new Set(data.holdings.map((h) => h.stockSymbol.toUpperCase()));
  for (const existing of await holdingsRepo.getHoldings(userId)) {
    if (!keep.has(existing.stockSymbol)) await holdingsRepo.deleteHolding(userId, existing.stockSymbol);
  }

  // 2. Upsert seed holdings (+ price cache).
  const unpriced: string[] = [];
  const holdings: Holding[] = [];
  for (const h of data.holdings) {
    const stockSymbol = h.stockSymbol.toUpperCase();
    const holding: Holding = {
      userId,
      stockSymbol,
      quantity: h.quantity,
      avgBuyPrice: h.avgBuyPrice,
      sector: getSectorForSymbol(stockSymbol),
      addedAt: ts,
      updatedAt: ts
    };
    const lookup = marketData ? await marketData.lookupSymbol(stockSymbol) : undefined;
    if (lookup?.status === 'found') {
      holding.lastKnownPrice = lookup.price;
      holding.lastFetchedAt = lookup.fetchedAt;
    } else {
      if (h.lastKnownPrice !== undefined) {
        holding.lastKnownPrice = h.lastKnownPrice;
        holding.lastFetchedAt = ts;
      }
      if (marketData) unpriced.push(stockSymbol);
    }
    holdings.push(await holdingsRepo.saveHolding(holding));
  }

  // 3. Replace the target set.
  const targets = await targetsRepo.replaceTargets(
    userId,
    data.targets.map((t) => ({ userId, category: t.category, targetPercent: t.targetPercent, updatedAt: ts }))
  );

  return { holdings, targets, unpriced };
}
