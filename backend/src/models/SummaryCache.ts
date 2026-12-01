import { Schema, model } from 'mongoose';

/** The latest validated AI summary per user, reused while the portfolio hasn't changed. */
export interface SummaryCacheDoc {
  userId: string;
  /** Hash of the inputs the summary was written for (holdings + targets). */
  fingerprint: string;
  summary: string;
  generatedAt: Date;
  /** MongoDB deletes the document after this time (TTL index). */
  expireAt: Date;
}

const summaryCacheSchema = new Schema<SummaryCacheDoc>(
  {
    userId: { type: String, required: true },
    fingerprint: { type: String, required: true },
    summary: { type: String, required: true },
    generatedAt: { type: Date, required: true },
    expireAt: { type: Date, required: true }
  },
  { versionKey: false, collection: 'summaries' }
);

summaryCacheSchema.index({ userId: 1 }, { unique: true });
// TTL index: a background task removes expired entries (about once a minute).
summaryCacheSchema.index({ expireAt: 1 }, { expireAfterSeconds: 0 });

export const SummaryCacheModel = model<SummaryCacheDoc>('SummaryCache', summaryCacheSchema);
