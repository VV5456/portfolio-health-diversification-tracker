import request from 'supertest';
import { useInMemoryMongo } from '../helpers/mongoMemory.js';
import { buildTestApp, TEST_USER } from '../helpers/testApp.js';

describe('Analysis API (/api/analysis) and app plumbing', () => {
  useInMemoryMongo();

  let t: ReturnType<typeof buildTestApp>;
  beforeEach(async () => {
    t = buildTestApp();
    t.marketData.prices = { TCS: 400, HDFCBANK: 200 };
  });

  const seed = async () => {
    await request(t.app).post('/api/holdings').send({ stockSymbol: 'TCS', quantity: 20, avgBuyPrice: 300 }); // 8000
    await request(t.app).post('/api/holdings').send({ stockSymbol: 'HDFCBANK', quantity: 10, avgBuyPrice: 250 }); // 2000
    await request(t.app).post('/api/targets').send([
      { category: 'IT', targetPercent: 50 },
      { category: 'Banking', targetPercent: 50 }
    ]);
  };

  it('returns the full analysis contract with the validated LLM summary', async () => {
    await seed();
    const res = await request(t.app).get('/api/analysis');

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      totalValue: 10000,
      totalInvested: 8500,
      totalGainLoss: 1500,
      sectorBreakdown: { IT: 80, Banking: 20 },
      aiSummary: t.llm.text,
      aiSummarySource: 'llm',
      unpricedSymbols: []
    });
    expect(res.body.concentration.top1Symbol).toBe('TCS');
    expect(res.body.concentration).toMatchObject({ top1Percent: 80, flag: 'high' });
    const drift = Object.fromEntries(res.body.targetDrift.map((d: any) => [d.category, d.driftPercent]));
    expect(drift).toEqual({ IT: 30, Banking: -30 });
  });

  it('falls back to the rule-based summary when the LLM fails', async () => {
    await seed();
    t.llm.fail = true;
    const res = await request(t.app).get('/api/analysis');
    expect(res.status).toBe(200);
    expect(res.body.aiSummarySource).toBe('fallback');
    expect(res.body.aiSummary.length).toBeGreaterThan(0);
  });

  it('falls back when the LLM output contains advice ("buy")', async () => {
    await seed();
    t.llm.text = 'Your portfolio is up 17%. You should buy more banking stocks to balance it.';
    const res = await request(t.app).get('/api/analysis');
    expect(res.body.aiSummarySource).toBe('fallback');
    expect(res.body.aiSummary).not.toMatch(/\bbuy\b/i);
  });

  it('uses cached prices during a provider outage', async () => {
    await seed(); // seeds lastKnownPrice from the lookup
    t.marketData.down = true;
    const res = await request(t.app).get('/api/analysis');
    expect(res.status).toBe(200);
    expect(res.body.totalValue).toBe(10000);
    expect(res.body.holdings.every((h: any) => h.isPriceCached)).toBe(true);
  });

  it('flags a holding with no price instead of failing the whole request (audit #2/#3)', async () => {
    await seed();
    // A holding saved while the provider was down has no cache and no live price.
    t.marketData.down = true;
    await request(t.app).post('/api/holdings').send({ stockSymbol: 'GHOST', quantity: 1, avgBuyPrice: 10 });
    t.marketData.down = false;

    const res = await request(t.app).get('/api/analysis');
    expect(res.status).toBe(200);
    expect(res.body.unpricedSymbols).toEqual(['GHOST']);
    expect(res.body.totalValue).toBe(10000);
    expect(res.body.holdings.find((h: any) => h.stockSymbol === 'GHOST').isPriceUnavailable).toBe(true);
  });

  it('refreshes the price cache after a live fetch', async () => {
    await seed();
    t.marketData.prices.TCS = 410;
    await request(t.app).get('/api/analysis');
    const tcs = await t.holdingsRepo.getHolding(TEST_USER, 'TCS');
    expect(tcs?.lastKnownPrice).toBe(410);
  });

  it('empty portfolio -> zeros and the fallback summary, without calling the LLM', async () => {
    const res = await request(t.app).get('/api/analysis');
    expect(res.status).toBe(200);
    expect(res.body.totalValue).toBe(0);
    expect(res.body.holdings).toEqual([]);
    expect(res.body.aiSummarySource).toBe('fallback');
    expect(t.llm.calls).toBe(0);
  });

  it('GET /api/health reports DB status', async () => {
    expect((await request(t.app).get('/api/health')).body).toEqual({ status: 'ok', db: 'connected' });

    const down = buildTestApp({ isDbReady: () => false });
    const res = await request(down.app).get('/api/health');
    expect(res.status).toBe(503);
    expect(res.body.status).toBe('degraded');
  });

  it('unknown /api route -> 404 JSON error', async () => {
    const res = await request(t.app).get('/api/nope?x=1');
    expect(res.status).toBe(404);
    expect(res.body.error).toEqual({ code: 'NOT_FOUND', message: 'Route GET /api/nope does not exist.' });
  });
});
