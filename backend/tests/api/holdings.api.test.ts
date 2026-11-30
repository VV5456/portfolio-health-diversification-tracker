import request from 'supertest';
import { useInMemoryMongo } from '../helpers/mongoMemory.js';
import { buildTestApp, TEST_USER } from '../helpers/testApp.js';

describe('Holdings API (/api/holdings)', () => {
  useInMemoryMongo();

  let t: ReturnType<typeof buildTestApp>;
  beforeEach(() => {
    t = buildTestApp();
    t.marketData.prices = { TCS: 4000, INFY: 1500, 'M&M': 3000 };
  });

  it('GET returns an empty list for a new user', async () => {
    const res = await request(t.app).get('/api/holdings');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ holdings: [] });
  });

  it('POST adds a holding, maps its sector and seeds the price cache', async () => {
    const res = await request(t.app).post('/api/holdings').send({ stockSymbol: ' tcs ', quantity: 10, avgBuyPrice: 3500 });
    expect(res.status).toBe(200);
    expect(res.body.message).toBe('Holding added successfully');
    expect(res.body.holding).toMatchObject({
      userId: TEST_USER,
      stockSymbol: 'TCS',
      quantity: 10,
      avgBuyPrice: 3500,
      sector: 'IT',
      lastKnownPrice: 4000
    });
    expect(res.body.holding).not.toHaveProperty('_id');
    expect(res.body.warnings).toBeUndefined();

    const list = await request(t.app).get('/api/holdings');
    expect(list.body.holdings).toHaveLength(1);
  });

  it('POST on an existing symbol updates it, keeps addedAt and the price cache, and skips the lookup', async () => {
    const first = await request(t.app).post('/api/holdings').send({ stockSymbol: 'TCS', quantity: 10, avgBuyPrice: 3500 });
    t.marketData.down = true; // a lookup now would produce a warning
    const res = await request(t.app).post('/api/holdings').send({ stockSymbol: 'TCS', quantity: 15, avgBuyPrice: 3600 });

    expect(res.status).toBe(200);
    expect(res.body.message).toBe('Holding updated successfully');
    expect(res.body.holding.quantity).toBe(15);
    expect(res.body.holding.addedAt).toBe(first.body.holding.addedAt);
    expect(res.body.holding.lastKnownPrice).toBe(4000);
    expect(res.body.warnings).toBeUndefined();
  });

  it('POST accepts symbols with "&" such as M&M', async () => {
    const res = await request(t.app).post('/api/holdings').send({ stockSymbol: 'M&M', quantity: 1, avgBuyPrice: 2500 });
    expect(res.status).toBe(200);
    expect(res.body.holding.stockSymbol).toBe('M&M');
  });

  it('POST rejects an unknown ticker with 400 UNKNOWN_SYMBOL and saves nothing (audit #2)', async () => {
    const res = await request(t.app).post('/api/holdings').send({ stockSymbol: 'FAKECO', quantity: 1, avgBuyPrice: 100 });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('UNKNOWN_SYMBOL');
    expect((await t.holdingsRepo.getHoldings(TEST_USER))).toHaveLength(0);
  });

  it('POST still saves when the market data provider is down, with a warning', async () => {
    t.marketData.down = true;
    const res = await request(t.app).post('/api/holdings').send({ stockSymbol: 'INFY', quantity: 5, avgBuyPrice: 1400 });
    expect(res.status).toBe(200);
    expect(res.body.warnings).toEqual(['Market data provider is unavailable, so the symbol could not be verified.']);
    expect(res.body.holding.lastKnownPrice).toBeUndefined();
  });

  it.each([
    [{ quantity: 1, avgBuyPrice: 1 }, 'stockSymbol'],
    [{ stockSymbol: 'TCS', quantity: 0, avgBuyPrice: 1 }, 'quantity'],
    [{ stockSymbol: 'TCS', quantity: '5', avgBuyPrice: 1 }, 'quantity'],
    [{ stockSymbol: 'TCS', quantity: 1, avgBuyPrice: -5 }, 'avgBuyPrice'],
    [{ stockSymbol: 'TC$<script>', quantity: 1, avgBuyPrice: 1 }, 'stockSymbol']
  ])('POST %j -> 400 INVALID_INPUT on %s', async (body, field) => {
    const res = await request(t.app).post('/api/holdings').send(body);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_INPUT');
    expect(res.body.error.details.map((d: any) => d.field)).toContain(field);
  });

  it('POST with no body -> 400', async () => {
    const res = await request(t.app).post('/api/holdings');
    expect(res.status).toBe(400);
    expect(res.body.error).toEqual({ code: 'INVALID_INPUT', message: 'Request body is required.' });
  });

  it('POST with malformed JSON -> 400, not 500', async () => {
    const res = await request(t.app).post('/api/holdings').set('Content-Type', 'application/json').send('{"stockSymbol":');
    expect(res.status).toBe(400);
    expect(res.body.error.message).toBe('Malformed JSON request body.');
  });

  it('DELETE removes a holding (symbol is case-insensitive)', async () => {
    await request(t.app).post('/api/holdings').send({ stockSymbol: 'TCS', quantity: 1, avgBuyPrice: 1 });
    const res = await request(t.app).delete('/api/holdings/tcs');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'ok', stockSymbol: 'TCS' });
    expect((await request(t.app).get('/api/holdings')).body.holdings).toEqual([]);
  });

  it('DELETE handles URL-encoded symbols like M%26M', async () => {
    await request(t.app).post('/api/holdings').send({ stockSymbol: 'M&M', quantity: 1, avgBuyPrice: 1 });
    const res = await request(t.app).delete('/api/holdings/M%26M');
    expect(res.status).toBe(200);
    expect(res.body.stockSymbol).toBe('M&M');
  });

  it('DELETE of a missing holding -> 404 NOT_FOUND', async () => {
    const res = await request(t.app).delete('/api/holdings/NOPE');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });
});
