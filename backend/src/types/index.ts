export interface Holding {
  userId: string;
  stockSymbol: string;
  quantity: number;
  avgBuyPrice: number;
  sector: string;
  addedAt: string;
  updatedAt: string;
  lastKnownPrice?: number;
  lastFetchedAt?: string;
}

export interface TargetAllocation {
  userId: string;
  category: string;
  targetPercent: number;
  updatedAt: string;
}

export interface CalculatedHolding extends Holding {
  currentPrice: number;
  investedValue: number;
  currentValue: number;
  gainLoss: number;
  gainLossPercent: number;
  weightPercent: number;
  isPriceCached: boolean;
  /** true when no live or cached price exists; excluded from totals and weights. */
  isPriceUnavailable?: boolean;
}

export interface ConcentrationInfo {
  top1Percent: number;
  top3Percent: number;
  top1Symbol: string | null;
  flag: 'high' | 'moderate' | 'low';
  flagReason: string;
}

export interface TargetDriftItem {
  category: string;
  targetPercent: number;
  actualPercent: number;
  driftPercent: number;
}

export interface PortfolioAnalysis {
  totalValue: number;
  totalInvested: number;
  totalGainLoss: number;
  gainLossPercent: number;
  holdings: CalculatedHolding[];
  sectorBreakdown: Record<string, number>;
  concentration: ConcentrationInfo;
  targetDrift: TargetDriftItem[];
  aiSummary: string;
  /** 'llm' = validated model text, 'fallback' = deterministic template. */
  aiSummarySource?: 'llm' | 'fallback';
  /** When the AI summary was written (ISO); it can be up to 30 minutes old (summary cache). */
  aiSummaryGeneratedAt?: string;
  /** Symbols that could not be priced (left out of totals instead of failing the whole analysis). */
  unpricedSymbols?: string[];
}

/**
 * Persistence contracts. The analysis engine, price fetcher and routes depend on
 * these interfaces, not on MongoDB, so storage can be swapped (or mocked in tests)
 * without touching business logic.
 */
export interface IHoldingsRepository {
  getHoldings(userId: string): Promise<Holding[]>;
  getHolding(userId: string, stockSymbol: string): Promise<Holding | null>;
  saveHolding(holding: Holding): Promise<Holding>;
  /** Updates the cached price of an EXISTING holding. Must never create a holding. */
  updatePriceCache(userId: string, stockSymbol: string, lastKnownPrice: number, lastFetchedAt: string): Promise<void>;
  deleteHolding(userId: string, stockSymbol: string): Promise<boolean>;
}

export interface ITargetsRepository {
  getTargets(userId: string): Promise<TargetAllocation[]>;
  saveTarget(target: TargetAllocation): Promise<TargetAllocation>;
  /** Replaces the user's whole target set (categories not in `targets` are removed). */
  replaceTargets(userId: string, targets: TargetAllocation[]): Promise<TargetAllocation[]>;
}

/** A saved weekly snapshot of the analysis (written by the digest job). */
export interface Digest {
  userId: string;
  generatedAt: string;
  holdingsCount: number;
  totalValue: number;
  totalInvested: number;
  totalGainLoss: number;
  gainLossPercent: number;
  sectorBreakdown: Record<string, number>;
  concentration: ConcentrationInfo;
  targetDrift: TargetDriftItem[];
  aiSummary: string;
  aiSummarySource: 'llm' | 'fallback';
  unpricedSymbols: string[];
}

export interface IDigestRepository {
  saveDigest(digest: Digest): Promise<Digest>;
  /** Newest first. */
  getRecentDigests(userId: string, limit: number): Promise<Digest[]>;
}
