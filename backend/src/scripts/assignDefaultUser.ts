/**
 * One-off migration: move the single-user era's data (userId "default-user") to a real account.
 *
 *   npm run migrate:assign-default -- --username yourname [--dry-run]
 *
 * Sign up in the app first. Safe to run more than once: data already
 * moved is gone from default-user, so a second run moves nothing. It never overwrites the
 * account's own data: a holding or target that already exists there is left in default-user
 * and reported as a conflict.
 */
import { loadEnv, getConfig } from '../config/env.js';
import { connectMongo, disconnectMongo } from '../db/mongo.js';
import { DEFAULT_USER_ID } from '../config/constants.js';
import { UserModel } from '../models/User.js';
import { HoldingModel } from '../models/Holding.js';
import { TargetAllocationModel } from '../models/TargetAllocation.js';
import { DigestModel } from '../models/Digest.js';
import { normalizeUsername } from '../repositories/userRepository.js';

export interface MigrationReport {
  userId: string;
  dryRun: boolean;
  holdings: { moved: number; conflicts: string[] };
  targets: { moved: number; conflicts: string[] };
  digests: { moved: number };
}

export async function assignDefaultUserData(username: string, options: { dryRun?: boolean } = {}): Promise<MigrationReport> {
  const dryRun = !!options.dryRun;
  const user = await UserModel.findOne({ username: normalizeUsername(username) }, { _id: 1 }).lean();
  if (!user) throw new Error(`No account with the username ${username}. Sign up in the app first.`);
  const userId = String(user._id);
  const report: MigrationReport = {
    userId,
    dryRun,
    holdings: { moved: 0, conflicts: [] },
    targets: { moved: 0, conflicts: [] },
    digests: { moved: 0 }
  };

  // Holdings: unique per (userId, stockSymbol), so an existing position in the account wins.
  const owned = new Set((await HoldingModel.find({ userId }, { stockSymbol: 1 }).lean()).map((h) => h.stockSymbol));
  for (const h of await HoldingModel.find({ userId: DEFAULT_USER_ID }, { stockSymbol: 1 }).lean()) {
    if (owned.has(h.stockSymbol)) report.holdings.conflicts.push(h.stockSymbol);
    else {
      if (!dryRun) await HoldingModel.updateOne({ _id: h._id }, { $set: { userId } });
      report.holdings.moved++;
    }
  }

  // Targets: unique per (userId, category). Moving a partial set could exceed 100%, so targets
  // move only when the account has none of its own.
  const ownTargets = await TargetAllocationModel.countDocuments({ userId });
  const legacyTargets = await TargetAllocationModel.find({ userId: DEFAULT_USER_ID }, { category: 1 }).lean();
  if (ownTargets > 0) report.targets.conflicts.push(...legacyTargets.map((t) => t.category));
  else {
    if (!dryRun) await TargetAllocationModel.updateMany({ userId: DEFAULT_USER_ID }, { $set: { userId } });
    report.targets.moved = legacyTargets.length;
  }

  // Digests are history snapshots: no uniqueness to clash with.
  report.digests.moved = dryRun
    ? await DigestModel.countDocuments({ userId: DEFAULT_USER_ID })
    : (await DigestModel.updateMany({ userId: DEFAULT_USER_ID }, { $set: { userId } })).modifiedCount;

  report.holdings.conflicts.sort();
  report.targets.conflicts.sort();
  return report;
}

async function main() {
  const args = process.argv.slice(2);
  const i = args.indexOf('--username');
  const username = i >= 0 ? args[i + 1] : undefined;
  if (!username) {
    console.error('Usage: npm run migrate:assign-default -- --username yourname [--dry-run]');
    process.exit(2);
  }
  loadEnv();
  await connectMongo(getConfig().mongoUri);
  try {
    const report = await assignDefaultUserData(username, { dryRun: args.includes('--dry-run') });
    console.log(JSON.stringify(report, null, 2));
    if (report.dryRun) console.log('Dry run: nothing was changed. Run again without --dry-run to apply.');
  } finally {
    await disconnectMongo();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error('[migrate] failed:', (err as Error).message);
    process.exit(1);
  });
}
