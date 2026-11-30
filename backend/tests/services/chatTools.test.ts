import { normalizePositionArg, executeChatTool } from '../../src/services/chat/chatTools.js';
import { InMemoryHoldingsRepository, InMemoryTargetsRepository } from '../../src/repositories/inMemoryRepositories.js';
import { FakeMarketData } from '../helpers/testApp.js';

describe('chat tool argument handling', () => {
  it.each([
    [{ symbol: 'TCS', rupees: 40000 }, { symbol: 'TCS', amountInr: 40000 }],
    [{ symbol: 'TCS', amountInr: 40000 }, { symbol: 'TCS', amountInr: 40000 }],
    // name mangling actually observed from qwen/qwen3.8-27b on Groq
    [{ symbol: 'INFY', amountInrR: 100000 }, { symbol: 'INFY', amountInr: 100000 }],
    [{ symbol: 'INFY', rupees_number: 100000 }, { symbol: 'INFY', amountInr: 100000 }],
    [{ symbol: 'ITC', rupees_: 30000 }, { symbol: 'ITC', amountInr: 30000 }],
    [{ symbol: 'SUNPHARMA', shares_number: 20 }, { symbol: 'SUNPHARMA', shares: 20 }],
    // Indian-formatted strings
    [{ symbol: 'TCS', rupees: '1,00,000' }, { symbol: 'TCS', amountInr: 100000 }],
    [{ symbol: 'TCS', rupees: '₹50,000' }, { symbol: 'TCS', amountInr: 50000 }],
    [{ ticker: 'TCS', qty: '5' }, { symbol: 'TCS', shares: 5 }],
    [{ symbol: 'TCS', rupees: 'lots' }, { symbol: 'TCS', amountInr: 'lots' }]
  ])('normalizes %j', (raw, expected) => {
    expect(normalizePositionArg(raw)).toEqual(expected);
  });

  it('a mangled call still produces a scenario in one round trip', async () => {
    const md = new FakeMarketData();
    md.prices = { INFY: 1000, SUNPHARMA: 2000 };
    const r = await executeChatTool(
      {
        id: 'c1',
        name: 'analyze_portfolio_scenario',
        arguments: JSON.stringify({ mode: 'new', positions: [{ amountInrR: 100000, symbol: 'INFY' }, { rupees_number: '1,00,000', symbol: 'SUNPHARMA' }] })
      },
      { userId: 'u', holdingsRepo: new InMemoryHoldingsRepository(), targetsRepo: new InMemoryTargetsRepository(), marketData: md }
    );
    expect(r.ok).toBe(true);
    expect(r.scenario?.positions.map((p) => [p.symbol, p.shares])).toEqual([['INFY', 100], ['SUNPHARMA', 50]]);
  });

  it('unknown tools and invalid symbols return an error for the model', async () => {
    const deps = { userId: 'u', holdingsRepo: new InMemoryHoldingsRepository(), targetsRepo: new InMemoryTargetsRepository(), marketData: new FakeMarketData() };
    expect(JSON.parse((await executeChatTool({ id: '1', name: 'delete_everything', arguments: '{}' }, deps)).content).error).toMatch(/Unknown tool/);
    expect(JSON.parse((await executeChatTool({ id: '2', name: 'lookup_stock', arguments: '{"symbol":"<x>"}' }, deps)).content).error).toMatch(/not a valid/);
  });
});
