import { HoldingsRepository } from '../../src/repositories/holdingsRepository.js';
import { HoldingModel } from '../../src/models/Holding.js';
import { Holding } from '../../src/types/index.js';
import { useInMemoryMongo } from '../helpers/mongoMemory.js';

const make = (over: Partial<Holding> = {}): Holding => ({
  userId: 'u1',
  stockSymbol: 'TCS',
  quantity: 10,
  avgBuyPrice: 3000,
  sector: 'IT',
  addedAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  ...over
});

describe('HoldingsRepository (MongoDB)', () => {
  useInMemoryMongo();
  const repo = new HoldingsRepository();

  it('saves and reads back a holding without Mongo internals (_id)', async () => {
    await repo.saveHolding(make());
    const all = await repo.getHoldings('u1');
    expect(all).toEqual([make()]);
    expect(all[0]).not.toHaveProperty('_id');
  });

  it('upserts on (userId, stockSymbol) instead of duplicating', async () => {
    await repo.saveHolding(make({ quantity: 10 }));
    await repo.saveHolding(make({ quantity: 25 }));
    const all = await repo.getHoldings('u1');
    expect(all).toHaveLength(1);
    expect(all[0].quantity).toBe(25);
  });

  it('scopes reads by userId and sorts by symbol', async () => {
    await repo.saveHolding(make({ stockSymbol: 'TCS' }));
    await repo.saveHolding(make({ stockSymbol: 'INFY' }));
    await repo.saveHolding(make({ userId: 'u2', stockSymbol: 'SBIN' }));
    const all = await repo.getHoldings('u1');
    expect(all.map((h) => h.stockSymbol)).toEqual(['INFY', 'TCS']);
  });

  it('getHolding returns null for a missing holding', async () => {
    expect(await repo.getHolding('u1', 'NOPE')).toBeNull();
  });

  it('updatePriceCache updates an existing holding', async () => {
    await repo.saveHolding(make());
    await repo.updatePriceCache('u1', 'TCS', 3500, '2026-02-02T00:00:00.000Z');
    const h = await repo.getHolding('u1', 'TCS');
    expect(h?.lastKnownPrice).toBe(3500);
    expect(h?.lastFetchedAt).toBe('2026-02-02T00:00:00.000Z');
  });

  it('updatePriceCache never resurrects a deleted holding (no upsert)', async () => {
    await repo.updatePriceCache('u1', 'GHOST', 100, '2026-02-02T00:00:00.000Z');
    expect(await HoldingModel.countDocuments()).toBe(0);
  });

  it('deleteHolding reports whether something was deleted', async () => {
    await repo.saveHolding(make());
    expect(await repo.deleteHolding('u1', 'TCS')).toBe(true);
    expect(await repo.deleteHolding('u1', 'TCS')).toBe(false);
  });

  it('enforces the unique index at the database level', async () => {
    await HoldingModel.create(make());
    await expect(HoldingModel.create(make())).rejects.toThrow(/duplicate key/);
  });
});
