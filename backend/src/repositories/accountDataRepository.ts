import { Model } from 'mongoose';
import { HoldingModel } from '../models/Holding.js';
import { TargetAllocationModel } from '../models/TargetAllocation.js';
import { DigestModel } from '../models/Digest.js';
import { UsageModel } from '../models/Usage.js';
import { SummaryCacheModel } from '../models/SummaryCache.js';
import { UserModel } from '../models/User.js';

/**
 * Every collection that stores data belonging to a user (keyed by `userId`).
 * A test checks this list against ALL registered models, so a new per-user collection
 * can't be forgotten by account deletion.
 */
export const USER_DATA_MODELS: Record<string, Model<any>> = {
  holdings: HoldingModel,
  targets: TargetAllocationModel,
  digests: DigestModel,
  usage: UsageModel,
  summaries: SummaryCacheModel
};

export interface IAccountDataRepository {
  /** Users who could receive a weekly digest: verified email AND at least one holding. */
  listDigestUserIds(): Promise<string[]>;
  /** Deletes the account and everything stored for it; returns counts per collection. */
  deleteAccount(userId: string): Promise<Record<string, number>>;
}

export class AccountDataRepository implements IAccountDataRepository {
  async listDigestUserIds(): Promise<string[]> {
    const withHoldings = (await HoldingModel.distinct('userId')).map(String);
    const ids = withHoldings.filter((id) => /^[a-f0-9]{24}$/i.test(id)); // real accounts only (not legacy ids)
    if (!ids.length) return [];
    const verified = await UserModel.find({ _id: { $in: ids }, emailVerified: true }, { _id: 1 }).lean();
    return verified.map((u) => String(u._id)).sort();
  }

  async deleteAccount(userId: string): Promise<Record<string, number>> {
    const counts: Record<string, number> = {};
    // Data first, the user record last: if anything fails midway the account still exists,
    // the user is still signed in and can simply try again (deletion is idempotent).
    for (const [name, model] of Object.entries(USER_DATA_MODELS)) {
      counts[name] = (await model.deleteMany({ userId })).deletedCount ?? 0;
    }
    counts.user = (await UserModel.deleteOne({ _id: userId })).deletedCount ?? 0;
    return counts;
  }
}
