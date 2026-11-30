import { useInMemoryMongo } from '../helpers/mongoMemory.js';
import { FakeMarketData } from '../helpers/testApp.js';
import { HoldingsRepository } from '../../src/repositories/holdingsRepository.js';
import { TargetsRepository } from '../../src/repositories/targetsRepository.js';
import { DEMO_PORTFOLIO, seedDatabase } from '../../src/scripts/seedData.js';
import { MAPPED_SYMBOLS } from '../../src/config/sectorLookup.js';

describe('seed script', () => {
  useInMemoryMongo();

  const user = 'seed-user';
  const repos = { holdingsRepo: new HoldingsRepository(), targetsRepo: new TargetsRepository() };
  let md: FakeMarketData;

  beforeEach(() => {
    md = new FakeMarketData();
    md.prices = { TCS: 3100, INFY: 1550, HDFCBANK: 990, RELIANCE: 1450, ITC: 405 };
  });

  it('demo portfolio meets the demo spec: 4-5 holdings, >= 3 sectors, targets <= 100%, all symbols mapped', () => {
    expect(DEMO_PORTFOLIO.holdings.length).toBeGreaterThanOrEqual(4);
    expect(DEMO_PORTFOLIO.holdings.length).toBeLessThanOrEqual(5);
    for (const h of DEMO_PORTFOLIO.holdings) expect(MAPPED_SYMBOLS).toContain(h.stockSymbol);
    const total = DEMO_PORTFOLIO.targets.reduce((s, t) => s + t.targetPercent, 0);
    expect(total).toBeLessThanOrEqual(100);
  });

  it('loads holdings with sectors and live-seeded price caches, plus targets', async () => {
    const result = await seedDatabase(user, DEMO_PORTFOLIO, repos, md);

    const holdings = await repos.holdingsRepo.getHoldings(user);
    expect(holdings).toHaveLength(5);
    expect(new Set(holdings.map((h) => h.sector)).size).toBeGreaterThanOrEqual(3);
    expect(holdings.find((h) => h.stockSymbol === 'TCS')).toMatchObject({ sector: 'IT', lastKnownPrice: 3100 });
    expect(result.unpriced).toEqual([]);

    const targets = await repos.targetsRepo.getTargets(user);
    expect(targets.map((t) => t.category).sort()).toEqual(['Banking', 'Energy', 'FMCG', 'IT', 'Pharmaceuticals']);
  });

  it('is idempotent and removes holdings/targets that are not in the seed', async () => {
    await repos.holdingsRepo.saveHolding({
      userId: user, stockSymbol: 'WIPRO', quantity: 1, avgBuyPrice: 1, sector: 'IT', addedAt: 'x', updatedAt: 'x'
    });
    await repos.targetsRepo.saveTarget({ userId: user, category: 'Cash', targetPercent: 5, updatedAt: 'x' });

    await seedDatabase(user, DEMO_PORTFOLIO, repos, md);
    await seedDatabase(user, DEMO_PORTFOLIO, repos, md);

    const symbols = (await repos.holdingsRepo.getHoldings(user)).map((h) => h.stockSymbol);
    expect(symbols).toHaveLength(5);
    expect(symbols).not.toContain('WIPRO');
    expect((await repos.targetsRepo.getTargets(user)).map((t) => t.category)).not.toContain('Cash');
  });

  it('falls back to the provided lastKnownPrice and reports unpriced symbols when Yahoo is down', async () => {
    md.down = true;
    const result = await seedDatabase(
      user,
      { holdings: [{ stockSymbol: 'BSE', quantity: 10, avgBuyPrice: 3000, lastKnownPrice: 4020 }], targets: [] },
      repos,
      md
    );
    expect(result.unpriced).toEqual(['BSE']);
    expect(result.holdings[0]).toMatchObject({ sector: 'Financial Services', lastKnownPrice: 4020 });
  });
});
