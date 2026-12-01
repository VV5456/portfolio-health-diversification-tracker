import { UsageModel } from '../models/Usage.js';

export interface IUsageRepository {
  /** Atomically adds 1 to the user's chat count for `day` and returns the new count. */
  incrementChat(userId: string, day: string, expireAt: Date): Promise<number>;
  /** Takes 1 back (never below 0), e.g. when the AI was unavailable. */
  decrementChat(userId: string, day: string): Promise<void>;
  getChatCount(userId: string, day: string): Promise<number>;
}

export class UsageRepository implements IUsageRepository {
  async incrementChat(userId: string, day: string, expireAt: Date): Promise<number> {
    const update = { $inc: { chatCount: 1 }, $setOnInsert: { expireAt } };
    try {
      // $inc in one upsert: 40 parallel requests produce exactly 40 increments, no lost updates.
      const doc = await UsageModel.findOneAndUpdate({ userId, day }, update, { upsert: true, new: true }).lean();
      return doc!.chatCount;
    } catch (err: any) {
      // Two first-of-the-day upserts can race on the unique index; the loser just retries (now an update).
      if (err?.code !== 11000) throw err;
      const doc = await UsageModel.findOneAndUpdate({ userId, day }, update, { new: true }).lean();
      return doc!.chatCount;
    }
  }

  async decrementChat(userId: string, day: string): Promise<void> {
    await UsageModel.updateOne({ userId, day, chatCount: { $gt: 0 } }, { $inc: { chatCount: -1 } });
  }

  async getChatCount(userId: string, day: string): Promise<number> {
    const doc = await UsageModel.findOne({ userId, day }).lean();
    return doc?.chatCount ?? 0;
  }
}
