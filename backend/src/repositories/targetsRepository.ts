import { TargetAllocationModel } from '../models/TargetAllocation.js';
import { ITargetsRepository, TargetAllocation } from '../types/index.js';

const PUBLIC_FIELDS = { _id: 0 } as const;

export class TargetsRepository implements ITargetsRepository {
  async getTargets(userId: string): Promise<TargetAllocation[]> {
    return TargetAllocationModel.find({ userId }, PUBLIC_FIELDS)
      .sort({ category: 1 })
      .lean<TargetAllocation[]>();
  }

  /** Upsert a single category, leaving the others untouched. */
  async saveTarget(target: TargetAllocation): Promise<TargetAllocation> {
    const saved = await TargetAllocationModel.findOneAndReplace(
      { userId: target.userId, category: target.category },
      target,
      { upsert: true, new: true, projection: PUBLIC_FIELDS, runValidators: true }
    ).lean<TargetAllocation>();
    return saved as TargetAllocation;
  }

  /**
   * Make the stored set exactly equal to `targets` in one bulkWrite:
   * upsert every given category, delete every other category for this user.
   * (Fixes bug #5: rows removed in the UI used to reappear.)
   */
  async replaceTargets(userId: string, targets: TargetAllocation[]): Promise<TargetAllocation[]> {
    const keep = targets.map((t) => t.category);
    await TargetAllocationModel.bulkWrite([
      ...targets.map((t) => ({
        replaceOne: { filter: { userId, category: t.category }, replacement: t, upsert: true }
      })),
      { deleteMany: { filter: { userId, category: { $nin: keep } } } }
    ]);
    return this.getTargets(userId);
  }
}
