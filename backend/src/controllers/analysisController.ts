import { Request, Response } from 'express';
import { computeAnalysis } from '../engine/computeAnalysis.js';
import { LLMService } from '../services/llmService.js';
import { MarketDataService, createProductionPriceFetcher } from '../services/marketDataService.js';
import { IHoldingsRepository, ITargetsRepository } from '../types/index.js';

export interface AnalysisControllerDeps {
  holdingsRepo: IHoldingsRepository;
  targetsRepo: ITargetsRepository;
  marketData: MarketDataService;
  llmService: LLMService;
  userId: string;
}

export function createAnalysisController(deps: AnalysisControllerDeps) {
  const { holdingsRepo, targetsRepo, marketData, llmService, userId } = deps;
  const priceFetcher = createProductionPriceFetcher(marketData, holdingsRepo, userId);

  return {
    /** GET /api/analysis: a thin wrapper around the centralized engine. */
    get: async (_req: Request, res: Response) => {
      const analysis = await computeAnalysis(userId, holdingsRepo, targetsRepo, priceFetcher, llmService);
      res.json(analysis);
    }
  };
}
