import { Request, Response } from 'express';
import { getSectorForSymbol } from '../config/sectorLookup.js';
import { ApiError, ErrorDetail } from '../middleware/errorHandler.js';
import { currentUserId } from '../middleware/auth.js';
import { MarketDataService } from '../services/marketDataService.js';
import { Holding, IHoldingsRepository } from '../types/index.js';

/** Letters, digits and the few symbols NSE tickers use (M&M, BAJAJ-AUTO, TCS.NS). */
const SYMBOL_PATTERN = /^[A-Z0-9&.-]{1,20}$/;

export interface HoldingsControllerDeps {
  holdingsRepo: IHoldingsRepository;
  marketData: Pick<MarketDataService, 'lookupSymbol'>;
}

export function validateHoldingInput(body: any): ErrorDetail[] {
  const details: ErrorDetail[] = [];
  const { stockSymbol, quantity, avgBuyPrice } = body ?? {};

  if (!stockSymbol || typeof stockSymbol !== 'string' || stockSymbol.trim() === '') {
    details.push({ field: 'stockSymbol', issue: 'stockSymbol is required and must be a non-empty string.' });
  } else if (!SYMBOL_PATTERN.test(stockSymbol.trim().toUpperCase())) {
    details.push({
      field: 'stockSymbol',
      issue: 'stockSymbol may only contain letters, digits, "&", "-" and "." (max 20 characters).'
    });
  }
  if (typeof quantity !== 'number' || !Number.isFinite(quantity) || quantity <= 0) {
    details.push({ field: 'quantity', issue: 'quantity must be a positive number greater than 0.' });
  }
  if (typeof avgBuyPrice !== 'number' || !Number.isFinite(avgBuyPrice) || avgBuyPrice <= 0) {
    details.push({ field: 'avgBuyPrice', issue: 'avgBuyPrice must be a positive number greater than 0.' });
  }
  return details;
}

export function createHoldingsController({ holdingsRepo, marketData }: HoldingsControllerDeps) {
  return {
    /** GET /api/holdings */
    list: async (req: Request, res: Response) => {
      res.json({ holdings: await holdingsRepo.getHoldings(currentUserId(req)) });
    },

    /** POST /api/holdings  (create or update, keyed by stockSymbol) */
    save: async (req: Request, res: Response) => {
      const userId = currentUserId(req);
      if (req.body === undefined) {
        throw new ApiError(400, 'INVALID_INPUT', 'Request body is required.');
      }
      const details = validateHoldingInput(req.body);
      if (details.length > 0) {
        throw new ApiError(400, 'INVALID_INPUT', 'Invalid input fields provided.', details);
      }

      const stockSymbol = String(req.body.stockSymbol).trim().toUpperCase();
      const now = new Date().toISOString();
      const existing = await holdingsRepo.getHolding(userId, stockSymbol);
      const warnings: string[] = [];

      const holding: Holding = {
        userId,
        stockSymbol,
        quantity: req.body.quantity,
        avgBuyPrice: req.body.avgBuyPrice,
        sector: getSectorForSymbol(stockSymbol),
        addedAt: existing?.addedAt || now,
        updatedAt: now
      };

      if (existing) {
        // Editing an existing position: keep its price cache.
        if (existing.lastKnownPrice !== undefined) holding.lastKnownPrice = existing.lastKnownPrice;
        if (existing.lastFetchedAt !== undefined) holding.lastFetchedAt = existing.lastFetchedAt;
      } else {
        // New position: verify the ticker exists (audit finding #2).
        const lookup = await marketData.lookupSymbol(stockSymbol);
        if (lookup.status === 'not_found') {
          throw new ApiError(
            400,
            'UNKNOWN_SYMBOL',
            `"${stockSymbol}" was not found on NSE. Check the ticker symbol.`,
            [{ field: 'stockSymbol', issue: 'Unknown ticker symbol.' }]
          );
        }
        if (lookup.status === 'found') {
          // Seed the price cache so the holding stays priceable if the provider goes down later.
          holding.lastKnownPrice = lookup.price;
          holding.lastFetchedAt = lookup.fetchedAt;
        } else {
          warnings.push('Market data provider is unavailable, so the symbol could not be verified.');
        }
      }

      const saved = await holdingsRepo.saveHolding(holding);
      res.json({
        status: 'ok',
        message: existing ? 'Holding updated successfully' : 'Holding added successfully',
        holding: saved,
        ...(warnings.length ? { warnings } : {})
      });
    },

    /** DELETE /api/holdings/:stockSymbol */
    remove: async (req: Request, res: Response) => {
      const userId = currentUserId(req);
      const stockSymbol = String(req.params.stockSymbol || '').trim().toUpperCase();
      const deleted = await holdingsRepo.deleteHolding(userId, stockSymbol);
      if (!deleted) {
        throw new ApiError(404, 'NOT_FOUND', `Holding for stockSymbol ${stockSymbol} was not found.`);
      }
      res.json({ status: 'ok', message: `Holding for ${stockSymbol} deleted successfully`, stockSymbol });
    }
  };
}
