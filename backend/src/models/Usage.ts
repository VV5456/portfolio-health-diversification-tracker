import { Schema, model } from 'mongoose';

/** How many AI chat turns a user has used on one (IST) day. */
export interface UsageDoc {
  userId: string;
  /** "YYYY-MM-DD" in India Standard Time. */
  day: string;
  chatCount: number;
  /** MongoDB deletes the document after this time (TTL index). */
  expireAt: Date;
}

const usageSchema = new Schema<UsageDoc>(
  {
    userId: { type: String, required: true },
    day: { type: String, required: true },
    chatCount: { type: Number, required: true, default: 0 },
    expireAt: { type: Date, required: true }
  },
  { versionKey: false, collection: 'usage' }
);

usageSchema.index({ userId: 1, day: 1 }, { unique: true });
usageSchema.index({ expireAt: 1 }, { expireAfterSeconds: 0 });

export const UsageModel = model<UsageDoc>('Usage', usageSchema);
