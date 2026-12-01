import { Request, Response } from 'express';
import { computeAnalysis } from '../engine/computeAnalysis.js';
import { currentUserId } from '../middleware/auth.js';
import { SummaryExplainer } from '../services/llmService.js';
import { MarketDataService, createProductionPriceFetcher } from '../services/marketDataService.js';
import { IHoldingsRepository, ITargetsRepository } from '../types/index.js';

export interface AnalysisControllerDeps {
  holdingsRepo: IHoldingsRepository;
  targetsRepo: ITargetsRepository;
  marketData: MarketDataService;
  /** The summarizer (in production: the cached one). */
  llmService: SummaryExplainer;
}

export function createAnalysisController(deps: AnalysisControllerDeps) {
  const { holdingsRepo, targetsRepo, marketData, llmService } = deps;

  return {
    /** GET /api/analysis: a thin wrapper around the centralized engine, for the logged-in user. */
    get: async (req: Request, res: Response) => {
      const userId = currentUserId(req);
      // Per request: the fetcher writes refreshed prices back to THIS user's holdings.
      const priceFetcher = createProductionPriceFetcher(marketData, holdingsRepo, userId);
      const analysis = await computeAnalysis(userId, holdingsRepo, targetsRepo, priceFetcher, llmService);
      res.json(analysis);
    }
  };
}
