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
  /** When the AI summary was written (ISO). The server reuses it for up to 30 min while holdings are unchanged. */
  aiSummaryGeneratedAt?: string;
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

/* ---------- Ask PortfolioIQ (chat) ---------- */

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface ScenarioPosition {
  symbol: string;
  sector: string;
  price: number;
  shares: number;
  cost: number;
  requestedAmountInr?: number;
  leftoverInr?: number;
}

/** A hypothetical portfolio computed by the backend's analysis engine (nothing saved). */
export interface ScenarioResult {
  mode: 'new' | 'add_to_current';
  positions: ScenarioPosition[];
  newInvestment: number;
  leftoverCash: number;
  unknownSymbols: string[];
  unavailableSymbols: string[];
  targetsSource: 'scenario' | 'saved' | 'none';
  notes: string[];
  analysis: Omit<PortfolioAnalysis, 'aiSummary' | 'aiSummarySource'>;
}

export interface ChatResponse {
  reply: string;
  /** 'llm' = AI answer that passed the advice check; 'guardrail' = advice replaced; 'fallback' = AI unavailable. */
  source: 'llm' | 'guardrail' | 'fallback';
  scenario?: ScenarioResult;
  toolsUsed: string[];
  /** The user's daily AI-question allowance after this answer. */
  quota?: { limit: number; remaining: number; resetsAt: string };
}

/** The logged-in account (never contains the password or tokens). */
export interface User {
  id: string;
  email: string;
  emailVerified: boolean;
  createdAt: string;
}
