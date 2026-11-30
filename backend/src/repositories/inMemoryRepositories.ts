import { Holding, IHoldingsRepository, ITargetsRepository, TargetAllocation } from '../types/index.js';

/**
 * Throwaway, in-process implementations of the repository interfaces.
 *
 * Used for "what-if" scenarios: the chatbot builds a hypothetical portfolio here and runs
 * the SAME computeAnalysis() engine on it. Nothing touches MongoDB, and nothing is persisted.
 * This only works because the engine depends on interfaces, not on Mongoose.
 */
export class InMemoryHoldingsRepository implements IHoldingsRepository {
  private readonly rows = new Map<string, Holding>();

  constructor(holdings: Holding[] = []) {
    holdings.forEach((h) => this.rows.set(this.key(h.userId, h.stockSymbol), { ...h }));
  }

  private key(userId: string, symbol: string) {
    return `${userId}::${symbol.toUpperCase()}`;
  }

  async getHoldings(userId: string): Promise<Holding[]> {
    return [...this.rows.values()]
      .filter((h) => h.userId === userId)
      .sort((a, b) => a.stockSymbol.localeCompare(b.stockSymbol))
      .map((h) => ({ ...h }));
  }

  async getHolding(userId: string, stockSymbol: string): Promise<Holding | null> {
    const h = this.rows.get(this.key(userId, stockSymbol));
    return h ? { ...h } : null;
  }

  async saveHolding(holding: Holding): Promise<Holding> {
    this.rows.set(this.key(holding.userId, holding.stockSymbol), { ...holding });
    return { ...holding };
  }

  /** Scenarios never persist prices anywhere. */
  async updatePriceCache(): Promise<void> {}

  async deleteHolding(userId: string, stockSymbol: string): Promise<boolean> {
    return this.rows.delete(this.key(userId, stockSymbol));
  }
}

export class InMemoryTargetsRepository implements ITargetsRepository {
  private rows: TargetAllocation[];

  constructor(targets: TargetAllocation[] = []) {
    this.rows = targets.map((t) => ({ ...t }));
  }

  async getTargets(userId: string): Promise<TargetAllocation[]> {
    return this.rows
      .filter((t) => t.userId === userId)
      .sort((a, b) => a.category.localeCompare(b.category))
      .map((t) => ({ ...t }));
  }

  async saveTarget(target: TargetAllocation): Promise<TargetAllocation> {
    this.rows = this.rows.filter((t) => !(t.userId === target.userId && t.category === target.category));
    this.rows.push({ ...target });
    return { ...target };
  }

  async replaceTargets(userId: string, targets: TargetAllocation[]): Promise<TargetAllocation[]> {
    this.rows = [...this.rows.filter((t) => t.userId !== userId), ...targets.map((t) => ({ ...t }))];
    return this.getTargets(userId);
  }
}
