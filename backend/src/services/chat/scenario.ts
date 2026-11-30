import { computeAnalysis, PriceFetcher } from '../../engine/computeAnalysis.js';
import { getSectorForSymbol, normalizeCategory } from '../../config/sectorLookup.js';
import { InMemoryHoldingsRepository, InMemoryTargetsRepository } from '../../repositories/inMemoryRepositories.js';
import { mapWithConcurrency } from '../../utils/mapWithConcurrency.js';
import { MarketDataService } from '../marketDataService.js';
import {
  Holding,
  IHoldingsRepository,
  ITargetsRepository,
  PortfolioAnalysis,
  TargetAllocation
} from '../../types/index.js';

/**
 * "What-if" portfolios for the chatbot.
 *
 * Turns a plan like "₹1,00,000: 40% TCS, 30% HDFCBANK, 30% ITC" or "add 20 SUNPHARMA"
 * into holdings, then runs the EXISTING computeAnalysis() engine on in-memory repositories.
 * No new portfolio math lives here, and nothing is saved.
 */

export const MAX_SCENARIO_POSITIONS = 25;
const SYMBOL_PATTERN = /^[A-Z0-9&.-]{1,20}$/;
const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export interface ScenarioPosition {
  symbol: string;
  /** Number of shares (whole shares; fractional values are floored). */
  shares?: number;
  /** Rupee amount to invest; converted to whole shares at the live price. */
  amountInr?: number;
}

export interface ScenarioRequest {
  /** 'new' = only these positions; 'add_to_current' = these on top of the saved portfolio. */
  mode: 'new' | 'add_to_current';
  positions: ScenarioPosition[];
  /** Optional sector targets for this scenario; defaults to the user's saved targets. */
  targets?: Array<{ category: string; targetPercent: number }>;
}

export interface ScenarioDeps {
  userId: string;
  holdingsRepo: IHoldingsRepository;
  targetsRepo: ITargetsRepository;
  marketData: Pick<MarketDataService, 'lookupSymbol'>;
}

export interface ScenarioPositionResult {
  symbol: string;
  sector: string;
  price: number;
  shares: number;
  cost: number;
  requestedAmountInr?: number;
  leftoverInr?: number;
}

export interface ScenarioResult {
  mode: ScenarioRequest['mode'];
  /** Positions actually priced and included (new money only). */
  positions: ScenarioPositionResult[];
  /** Rupees spent on new positions. */
  newInvestment: number;
  /** Rupees left over because only whole shares can be bought. */
  leftoverCash: number;
  /** Symbols Yahoo does not know (typos / unlisted). */
  unknownSymbols: string[];
  /** Symbols that could not be priced right now (provider down). */
  unavailableSymbols: string[];
  targetsSource: 'scenario' | 'saved' | 'none';
  notes: string[];
  /** Full engine output for the resulting portfolio (AI summary fields removed). */
  analysis: Omit<PortfolioAnalysis, 'aiSummary' | 'aiSummarySource'>;
}

/** Bad input from the model or user; the message is safe to show and to send back to the LLM. */
export class ScenarioInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ScenarioInputError';
  }
}

function validateRequest(req: ScenarioRequest): void {
  if (req.mode !== 'new' && req.mode !== 'add_to_current') {
    throw new ScenarioInputError('mode must be "new" or "add_to_current".');
  }
  if (!Array.isArray(req.positions) || req.positions.length === 0) {
    throw new ScenarioInputError('At least one position is required.');
  }
  if (req.positions.length > MAX_SCENARIO_POSITIONS) {
    throw new ScenarioInputError(`At most ${MAX_SCENARIO_POSITIONS} positions are supported.`);
  }
  for (const p of req.positions) {
    const symbol = String(p?.symbol ?? '').trim().toUpperCase().replace(/\.(NS|BO)$/, '');
    if (!SYMBOL_PATTERN.test(symbol)) throw new ScenarioInputError(`"${p?.symbol}" is not a valid NSE symbol.`);
    const hasShares = p.shares !== undefined && p.shares !== null;
    const hasAmount = p.amountInr !== undefined && p.amountInr !== null;
    if (hasShares === hasAmount) {
      throw new ScenarioInputError(`Give either shares or amountInr for ${symbol} (exactly one).`);
    }
    const value = hasShares ? p.shares : p.amountInr;
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
      throw new ScenarioInputError(`The ${hasShares ? 'shares' : 'amountInr'} for ${symbol} must be a positive number.`);
    }
  }
  if (req.targets !== undefined) {
    if (!Array.isArray(req.targets)) throw new ScenarioInputError('targets must be a list.');
    let total = 0;
    for (const t of req.targets) {
      if (!t?.category || typeof t.targetPercent !== 'number' || t.targetPercent < 0 || t.targetPercent > 100) {
        throw new ScenarioInputError('Each target needs a category and a targetPercent between 0 and 100.');
      }
      total += t.targetPercent;
    }
    if (round2(total) > 100) throw new ScenarioInputError(`Scenario targets add up to ${round2(total)}%, more than 100%.`);
  }
}

/** Sum duplicate symbols in the request (same unit only; mixed units are kept as separate lines). */
function mergeDuplicates(positions: ScenarioPosition[]): ScenarioPosition[] {
  const merged = new Map<string, ScenarioPosition>();
  for (const p of positions) {
    const symbol = p.symbol.trim().toUpperCase().replace(/\.(NS|BO)$/, '');
    const unit = p.shares !== undefined && p.shares !== null ? 'shares' : 'amountInr';
    const key = `${symbol}::${unit}`;
    const prev = merged.get(key);
    const qty = (unit === 'shares' ? p.shares : p.amountInr) as number;
    merged.set(key, { symbol, [unit]: ((prev?.[unit] as number | undefined) ?? 0) + qty });
  }
  return [...merged.values()];
}

export async function buildScenario(req: ScenarioRequest, deps: ScenarioDeps): Promise<ScenarioResult> {
  validateRequest(req);
  const { userId, holdingsRepo, targetsRepo, marketData } = deps;
  const positions = mergeDuplicates(req.positions);
  const now = new Date().toISOString();
  const notes: string[] = [];

  // 1. Validate + price every requested symbol (bounded concurrency, same as the engine).
  const symbols = [...new Set(positions.map((p) => p.symbol))];
  const lookups = await mapWithConcurrency(symbols, 6, (s) => marketData.lookupSymbol(s));
  const prices = new Map<string, number>();
  const unknownSymbols: string[] = [];
  const unavailableSymbols: string[] = [];
  lookups.forEach((l) => {
    if (l.status === 'found') prices.set(l.symbol, l.price);
    else if (l.status === 'not_found') unknownSymbols.push(l.symbol);
    else unavailableSymbols.push(l.symbol);
  });
  if (unknownSymbols.length) notes.push(`Not found on NSE (left out): ${unknownSymbols.join(', ')}.`);
  if (unavailableSymbols.length) notes.push(`No live price right now (left out): ${unavailableSymbols.join(', ')}.`);

  // 2. Convert to whole-share positions at the live price.
  const priced: ScenarioPositionResult[] = [];
  let leftoverCash = 0;
  for (const p of positions) {
    const price = prices.get(p.symbol);
    if (price === undefined) continue;
    const sector = getSectorForSymbol(p.symbol);
    if (p.amountInr !== undefined) {
      const shares = Math.floor(p.amountInr / price);
      const cost = round2(shares * price);
      const leftoverInr = round2(p.amountInr - cost);
      leftoverCash += leftoverInr;
      if (shares === 0) {
        notes.push(`₹${p.amountInr} is less than one share of ${p.symbol} (₹${price}).`);
        continue;
      }
      priced.push({ symbol: p.symbol, sector, price, shares, cost, requestedAmountInr: p.amountInr, leftoverInr });
    } else {
      const shares = Math.floor(p.shares as number);
      if (shares !== p.shares) notes.push(`${p.symbol}: rounded down to ${shares} whole shares.`);
      if (shares === 0) continue;
      priced.push({ symbol: p.symbol, sector, price, shares, cost: round2(shares * price) });
    }
  }

  // Combine lines for the same symbol (e.g. one in shares, one in rupees).
  const bySymbol = new Map<string, ScenarioPositionResult>();
  for (const p of priced) {
    const prev = bySymbol.get(p.symbol);
    bySymbol.set(p.symbol, prev ? { ...prev, shares: prev.shares + p.shares, cost: round2(prev.cost + p.cost) } : p);
  }
  const finalPositions = [...bySymbol.values()];

  // 3. Build the hypothetical holdings. New money is bought at today's price (so its gain is 0).
  const base: Holding[] = req.mode === 'add_to_current' ? await holdingsRepo.getHoldings(userId) : [];
  if (req.mode === 'add_to_current' && base.length === 0) notes.push('Your saved portfolio is empty, so this is the same as a new portfolio.');
  const scenarioHoldings = new Map<string, Holding>(base.map((h) => [h.stockSymbol, { ...h }]));
  for (const p of finalPositions) {
    const existing = scenarioHoldings.get(p.symbol);
    if (existing) {
      const qty = existing.quantity + p.shares;
      scenarioHoldings.set(p.symbol, {
        ...existing,
        quantity: qty,
        // Weighted average cost: (old qty × old avg + new qty × today's price) / total qty
        avgBuyPrice: round2((existing.quantity * existing.avgBuyPrice + p.shares * p.price) / qty)
      });
    } else {
      scenarioHoldings.set(p.symbol, {
        userId,
        stockSymbol: p.symbol,
        quantity: p.shares,
        avgBuyPrice: p.price,
        sector: p.sector,
        addedAt: now,
        updatedAt: now,
        lastKnownPrice: p.price,
        lastFetchedAt: now
      });
    }
  }

  // 4. Targets: scenario-specific if given, otherwise the user's saved ones.
  let targets: TargetAllocation[];
  let targetsSource: ScenarioResult['targetsSource'];
  if (req.targets && req.targets.length) {
    targets = req.targets.map((t) => ({ userId, category: normalizeCategory(t.category), targetPercent: t.targetPercent, updatedAt: now }));
    targetsSource = 'scenario';
  } else {
    targets = await targetsRepo.getTargets(userId);
    targetsSource = targets.length ? 'saved' : 'none';
  }

  // 5. Run the real engine. Prices: reuse today's lookups; look up any other (existing) symbol.
  //    This fetcher never writes a price cache, and no llmService is passed (no nested AI call).
  const priceFetcher: PriceFetcher = async (symbol) => {
    const known = prices.get(symbol);
    if (known !== undefined) return { price: known, isCached: false };
    const l = await marketData.lookupSymbol(symbol);
    if (l.status !== 'found') throw new Error(`no price for ${symbol}`);
    prices.set(symbol, l.price);
    return { price: l.price, isCached: false };
  };
  const full = await computeAnalysis(
    userId,
    new InMemoryHoldingsRepository([...scenarioHoldings.values()]),
    new InMemoryTargetsRepository(targets),
    priceFetcher
  );
  const { aiSummary: _s, aiSummarySource: _src, ...analysis } = full;

  return {
    mode: req.mode,
    positions: finalPositions,
    newInvestment: round2(finalPositions.reduce((s, p) => s + p.cost, 0)),
    leftoverCash: round2(leftoverCash),
    unknownSymbols,
    unavailableSymbols,
    targetsSource,
    notes,
    analysis
  };
}
