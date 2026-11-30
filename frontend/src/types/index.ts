export interface Holding {
  userId?: string;
  stockSymbol: string;
  quantity: number;
  avgBuyPrice: number;
  sector?: string;
  addedAt?: string;
  updatedAt?: string;
  lastKnownPrice?: number;
  lastFetchedAt?: string;
}

export interface CalculatedHolding extends Holding {
  currentPrice: number;
  investedValue: number;
  currentValue: number;
  gainLoss: number;
  gainLossPercent: number;
  weightPercent: number;
  isPriceCached: boolean;
  /** No live or cached price: excluded from totals/weights; value fields are 0. */
  isPriceUnavailable?: boolean;
}

export interface TargetAllocation {
  userId?: string;
  category: string;
  targetPercent: number;
  updatedAt?: string;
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
  /** 'llm' = validated AI text; 'fallback' = rule-based summary (AI unavailable or rejected). */
  aiSummarySource?: 'llm' | 'fallback';
  /** Holdings that could not be priced and are left out of the totals. */
  unpricedSymbols?: string[];
}

export interface SaveHoldingResponse {
  holding: Holding;
  /** e.g. the market-data provider was down, so the symbol could not be verified. */
  warnings?: string[];
}

export interface ApiErrorResponse {
  error: {
    code: string;
    message: string;
    details?: Array<{ field?: string; issue?: string }>;
  };
}
