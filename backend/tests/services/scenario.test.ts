import { buildScenario, ScenarioDeps, ScenarioInputError } from '../../src/services/chat/scenario.js';
import { InMemoryHoldingsRepository, InMemoryTargetsRepository } from '../../src/repositories/inMemoryRepositories.js';
import { FakeMarketData } from '../helpers/testApp.js';
import { Holding } from '../../src/types/index.js';

const U = 'u1';
const holding = (stockSymbol: string, quantity: number, avgBuyPrice: number, sector: string): Holding => ({
  userId: U, stockSymbol, quantity, avgBuyPrice, sector, addedAt: 't', updatedAt: 't', lastKnownPrice: avgBuyPrice
});

describe('buildScenario (what-if portfolios on the real engine)', () => {
  let md: FakeMarketData;
  let deps: ScenarioDeps;
  let savedHoldings: InMemoryHoldingsRepository;

  beforeEach(() => {
    md = new FakeMarketData();
    md.prices = { TCS: 3000, HDFCBANK: 900, ITC: 300, SUNPHARMA: 1700, INFY: 1200 };
    savedHoldings = new InMemoryHoldingsRepository([holding('TCS', 10, 2500, 'IT'), holding('INFY', 10, 1000, 'IT')]);
    deps = {
      userId: U,
      holdingsRepo: savedHoldings,
      targetsRepo: new InMemoryTargetsRepository([{ userId: U, category: 'IT', targetPercent: 40, updatedAt: 't' }]),
      marketData: md
    };
  });

  it('turns a rupee budget into whole shares and reports leftover cash', async () => {
    const r = await buildScenario(
      { mode: 'new', positions: [{ symbol: 'TCS', amountInr: 40000 }, { symbol: 'HDFCBANK', amountInr: 30000 }, { symbol: 'ITC', amountInr: 30000 }] },
      deps
    );
    const shares = Object.fromEntries(r.positions.map((p) => [p.symbol, p.shares]));
    expect(shares).toEqual({ TCS: 13, HDFCBANK: 33, ITC: 100 }); // floor(40000/3000)=13, floor(30000/900)=33
    expect(r.newInvestment).toBe(39000 + 29700 + 30000);
    expect(r.leftoverCash).toBe(1000 + 300 + 0);
    expect(r.analysis.totalValue).toBe(98700);
    expect(r.analysis.sectorBreakdown).toMatchObject({ IT: 39.51, Banking: 30.09, FMCG: 30.4 });
    expect(r.analysis.concentration.flag).toBe('high'); // only 3 holdings: top-3 = 100%
    expect(r.analysis.totalGainLoss).toBe(0); // bought at today's price
  });

  it('accepts share counts and floors fractional shares with a note', async () => {
    const r = await buildScenario({ mode: 'new', positions: [{ symbol: 'tcs.ns', shares: 2.7 }] }, deps);
    expect(r.positions).toEqual([{ symbol: 'TCS', sector: 'IT', price: 3000, shares: 2, cost: 6000 }]);
    expect(r.notes.join(' ')).toContain('rounded down to 2');
  });

  it('add_to_current merges with saved holdings and uses a weighted average cost', async () => {
    const r = await buildScenario({ mode: 'add_to_current', positions: [{ symbol: 'TCS', shares: 10 }, { symbol: 'SUNPHARMA', shares: 20 }] }, deps);
    const tcs = r.analysis.holdings.find((h) => h.stockSymbol === 'TCS')!;
    expect(tcs.quantity).toBe(20);
    expect(tcs.avgBuyPrice).toBe(2750); // (10×2500 + 10×3000) / 20
    expect(r.analysis.holdings.map((h) => h.stockSymbol)).toEqual(['INFY', 'SUNPHARMA', 'TCS']);
    expect(r.analysis.sectorBreakdown.Pharmaceuticals).toBeGreaterThan(0);
    expect(r.newInvestment).toBe(30000 + 34000);
  });

  it('uses saved targets by default and scenario targets when given', async () => {
    const saved = await buildScenario({ mode: 'new', positions: [{ symbol: 'TCS', shares: 1 }] }, deps);
    expect(saved.targetsSource).toBe('saved');
    expect(saved.analysis.targetDrift).toEqual([{ category: 'IT', targetPercent: 40, actualPercent: 100, driftPercent: 60 }]);

    const custom = await buildScenario(
      { mode: 'new', positions: [{ symbol: 'TCS', shares: 1 }], targets: [{ category: 'banking', targetPercent: 50 }] },
      deps
    );
    expect(custom.targetsSource).toBe('scenario');
    expect(custom.analysis.targetDrift.map((d) => d.category)).toEqual(['Banking']);
  });

  it('leaves out unknown and unpriceable symbols and explains why', async () => {
    md.unknown.add('FAKECO');
    const r = await buildScenario({ mode: 'new', positions: [{ symbol: 'FAKECO', shares: 5 }, { symbol: 'ITC', shares: 10 }] }, deps);
    expect(r.unknownSymbols).toEqual(['FAKECO']);
    expect(r.positions.map((p) => p.symbol)).toEqual(['ITC']);
    expect(r.notes.join(' ')).toContain('FAKECO');
  });

  it('reports a budget smaller than one share', async () => {
    const r = await buildScenario({ mode: 'new', positions: [{ symbol: 'TCS', amountInr: 500 }] }, deps);
    expect(r.positions).toEqual([]);
    expect(r.leftoverCash).toBe(500);
    expect(r.notes[0]).toContain('less than one share');
  });

  it('never modifies the saved portfolio', async () => {
    const before = await savedHoldings.getHoldings(U);
    await buildScenario({ mode: 'add_to_current', positions: [{ symbol: 'TCS', shares: 50 }] }, deps);
    expect(await savedHoldings.getHoldings(U)).toEqual(before);
  });

  it.each([
    [{ mode: 'new', positions: [] }, 'At least one position'],
    [{ mode: 'new', positions: [{ symbol: 'TCS' }] }, 'exactly one'],
    [{ mode: 'new', positions: [{ symbol: 'TCS', shares: 1, amountInr: 5 }] }, 'exactly one'],
    [{ mode: 'new', positions: [{ symbol: 'TCS', shares: -3 }] }, 'positive'],
    [{ mode: 'new', positions: [{ symbol: '<script>', shares: 1 }] }, 'not a valid'],
    [{ mode: 'oops', positions: [{ symbol: 'TCS', shares: 1 }] }, 'mode'],
    [{ mode: 'new', positions: [{ symbol: 'TCS', shares: 1 }], targets: [{ category: 'IT', targetPercent: 80 }, { category: 'FMCG', targetPercent: 30 }] }, '110%']
  ])('rejects invalid input %j', async (req, msg) => {
    await expect(buildScenario(req as any, deps)).rejects.toThrow(ScenarioInputError);
    await expect(buildScenario(req as any, deps)).rejects.toThrow(msg);
  });
});
