import { useInMemoryMongo } from '../helpers/mongoMemory.js';
import { assignDefaultUserData } from '../../src/scripts/assignDefaultUser.js';
import { UserModel } from '../../src/models/User.js';
import { HoldingModel } from '../../src/models/Holding.js';
import { TargetAllocationModel } from '../../src/models/TargetAllocation.js';
import { DigestModel } from '../../src/models/Digest.js';

const LEGACY = 'default-user';
const holding = (userId: string, stockSymbol: string, quantity = 1) => ({
  userId, stockSymbol, quantity, avgBuyPrice: 100, sector: 'IT', addedAt: 't', updatedAt: 't'
});
const target = (userId: string, category: string, targetPercent: number) => ({ userId, category, targetPercent, updatedAt: 't' });
const digest = (userId: string, generatedAt: string) => ({
  userId, generatedAt, holdingsCount: 1, totalValue: 1, totalInvested: 1, totalGainLoss: 0, gainLossPercent: 0,
  sectorBreakdown: {}, concentration: { top1Percent: 0, top3Percent: 0, top1Symbol: null, flag: 'low', flagReason: '' },
  targetDrift: [], aiSummary: 's', aiSummarySource: 'fallback', unpricedSymbols: []
});

describe('assignDefaultUserData (migration)', () => {
  useInMemoryMongo();
  let ownerId: string;

  beforeEach(async () => {
    ownerId = String((await UserModel.create({ email: 'owner@example.com', passwordHash: 'x' }))._id);
    await HoldingModel.create([holding(LEGACY, 'TCS'), holding(LEGACY, 'INFY'), holding('someone-else', 'TCS')]);
    await TargetAllocationModel.create([target(LEGACY, 'IT', 60), target(LEGACY, 'Banking', 40)]);
    await DigestModel.create([digest(LEGACY, '2026-11-01T00:00:00.000Z'), digest(LEGACY, '2026-11-08T00:00:00.000Z')]);
  });

  const count = (model: any, userId: string) => model.countDocuments({ userId });

  it('moves the legacy holdings, targets and digests to the account (email is case-insensitive)', async () => {
    const report = await assignDefaultUserData('OWNER@example.com');
    expect(report).toEqual({
      userId: ownerId,
      dryRun: false,
      holdings: { moved: 2, conflicts: [] },
      targets: { moved: 2, conflicts: [] },
      digests: { moved: 2 }
    });
    for (const m of [HoldingModel, TargetAllocationModel, DigestModel]) {
      expect(await count(m, LEGACY)).toBe(0);
      expect(await count(m, ownerId)).toBe(2);
    }
    expect(await count(HoldingModel, 'someone-else')).toBe(1); // other data untouched
  });

  it('is idempotent: a second run moves nothing', async () => {
    await assignDefaultUserData('owner@example.com');
    const again = await assignDefaultUserData('owner@example.com');
    expect(again.holdings.moved + again.targets.moved + again.digests.moved).toBe(0);
    expect(await count(HoldingModel, ownerId)).toBe(2);
  });

  it("never overwrites the account's own data: clashes stay behind and are reported", async () => {
    await HoldingModel.create(holding(ownerId, 'TCS', 99));
    await TargetAllocationModel.create(target(ownerId, 'Energy', 30));
    const report = await assignDefaultUserData('owner@example.com');

    expect(report.holdings).toEqual({ moved: 1, conflicts: ['TCS'] });
    expect(report.targets).toEqual({ moved: 0, conflicts: ['Banking', 'IT'] });
    expect((await HoldingModel.findOne({ userId: ownerId, stockSymbol: 'TCS' }).lean())?.quantity).toBe(99);
    expect(await count(HoldingModel, LEGACY)).toBe(1); // the clashing TCS stays in default-user
  });

  it('--dry-run reports without changing anything', async () => {
    const report = await assignDefaultUserData('owner@example.com', { dryRun: true });
    expect(report.holdings.moved).toBe(2);
    expect(report.digests.moved).toBe(2);
    expect(await count(HoldingModel, ownerId)).toBe(0);
    expect(await count(DigestModel, LEGACY)).toBe(2);
  });

  it('fails clearly when the account does not exist', async () => {
    await expect(assignDefaultUserData('nobody@example.com')).rejects.toThrow(/Sign up in the app first/);
    expect(await count(HoldingModel, LEGACY)).toBe(2);
  });
});
