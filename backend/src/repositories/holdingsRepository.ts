import { HoldingModel } from '../models/Holding.js';
import { Holding, IHoldingsRepository } from '../types/index.js';

/** Projection that strips Mongo internals so documents match the API contract. */
const PUBLIC_FIELDS = { _id: 0 } as const;

export class HoldingsRepository implements IHoldingsRepository {
  async getHoldings(userId: string): Promise<Holding[]> {
    return HoldingModel.find({ userId }, PUBLIC_FIELDS).sort({ stockSymbol: 1 }).lean<Holding[]>();
  }

  async getHolding(userId: string, stockSymbol: string): Promise<Holding | null> {
    return HoldingModel.findOne({ userId, stockSymbol }, PUBLIC_FIELDS).lean<Holding>();
  }

  /** Insert-or-replace (upsert) keyed on (userId, stockSymbol). */
  async saveHolding(holding: Holding): Promise<Holding> {
    const saved = await HoldingModel.findOneAndReplace(
      { userId: holding.userId, stockSymbol: holding.stockSymbol },
      holding,
      { upsert: true, new: true, projection: PUBLIC_FIELDS, runValidators: true }
    ).lean<Holding>();
    return saved as Holding;
  }

  /**
   * No upsert: if the holding was deleted while an analysis was running, this is a
   * no-op instead of resurrecting a partial "ghost" document (bug #6 in e2e-report).
   */
  async updatePriceCache(
    userId: string,
    stockSymbol: string,
    lastKnownPrice: number,
    lastFetchedAt: string
  ): Promise<void> {
    await HoldingModel.updateOne(
      { userId, stockSymbol },
      { $set: { lastKnownPrice, lastFetchedAt } },
      { upsert: false }
    );
  }

  async deleteHolding(userId: string, stockSymbol: string): Promise<boolean> {
    const result = await HoldingModel.deleteOne({ userId, stockSymbol });
    return result.deletedCount > 0;
  }
}
