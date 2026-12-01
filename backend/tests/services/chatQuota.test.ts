import mongoose from 'mongoose';
import { useInMemoryMongo } from '../helpers/mongoMemory.js';
import { UsageRepository } from '../../src/repositories/usageRepository.js';
import { ChatQuota, istDay, nextIstMidnight } from '../../src/services/quota/chatQuota.js';

describe('IST day helpers', () => {
  it.each([
    ['2026-12-01T18:29:59.000Z', '2026-12-01', '2026-12-01T18:30:00.000Z'], // 23:59:59 IST
    ['2026-12-01T18:30:00.000Z', '2026-12-02', '2026-12-02T18:30:00.000Z'], // 00:00 IST, a new day
    ['2026-12-31T20:00:00.000Z', '2027-01-01', '2027-01-01T18:30:00.000Z'], // New Year in India first
    ['2026-12-01T00:00:00.000Z', '2026-12-01', '2026-12-01T18:30:00.000Z']
  ])('%s is IST day %s, resetting at %s', (instant, day, reset) => {
    const t = Date.parse(instant);
    expect(istDay(t)).toBe(day);
    expect(nextIstMidnight(t).toISOString()).toBe(reset);
  });
});

describe('ChatQuota (real Mongo usage store)', () => {
  useInMemoryMongo();

  let clock: number;
  let quota: ChatQuota;
  beforeEach(() => {
    clock = Date.parse('2026-12-01T06:00:00.000Z'); // 11:30 IST
    quota = new ChatQuota(new UsageRepository(), { dailyLimit: 3, now: () => clock });
  });

  it('allows up to the limit, then refuses without counting further', async () => {
    const results = [];
    for (let i = 0; i < 5; i++) results.push(await quota.consume('u1'));
    expect(results.map((r) => [r.allowed, r.used, r.remaining])).toEqual([
      [true, 1, 2],
      [true, 2, 1],
      [true, 3, 0],
      [false, 3, 0],
      [false, 3, 0]
    ]);
    expect(results[0].resetsAt).toBe('2026-12-01T18:30:00.000Z');
    expect(await new UsageRepository().getChatCount('u1', '2026-12-01')).toBe(3); // refusals didn't inflate it
  });

  it('a refund gives a turn back (never below zero)', async () => {
    await quota.consume('u1');
    await quota.refund('u1');
    await quota.refund('u1');
    expect(await new UsageRepository().getChatCount('u1', '2026-12-01')).toBe(0);
    expect((await quota.consume('u1')).remaining).toBe(2);
  });

  it('counts each user separately', async () => {
    for (let i = 0; i < 3; i++) await quota.consume('u1');
    expect((await quota.consume('u1')).allowed).toBe(false);
    expect((await quota.consume('u2')).allowed).toBe(true);
  });

  it('starts again at midnight IST', async () => {
    for (let i = 0; i < 3; i++) await quota.consume('u1');
    clock = Date.parse('2026-12-01T18:29:00.000Z'); // 23:59 IST
    expect((await quota.consume('u1')).allowed).toBe(false);
    clock = Date.parse('2026-12-01T18:31:00.000Z'); // 00:01 IST next day
    expect((await quota.consume('u1')).allowed).toBe(true);
  });

  it('is race-free: 40 parallel requests against a limit of 30 allow exactly 30', async () => {
    const q = new ChatQuota(new UsageRepository(), { dailyLimit: 30, now: () => clock });
    const results = await Promise.all(Array.from({ length: 40 }, () => q.consume('racer')));
    expect(results.filter((r) => r.allowed)).toHaveLength(30);
    expect(await new UsageRepository().getChatCount('racer', '2026-12-01')).toBe(30);
  });

  it('usage and summary-cache documents expire on their own (TTL indexes)', async () => {
    for (const name of ['usage', 'summaries']) {
      const indexes = await mongoose.connection.db!.collection(name).indexes();
      expect(indexes.find((i) => i.key.expireAt === 1)?.expireAfterSeconds).toBe(0);
    }
  });
});
