import { SummaryCacheModel } from '../models/SummaryCache.js';

export interface CachedSummary {
  fingerprint: string;
  summary: string;
  generatedAt: string;
}

export interface ISummaryCacheRepository {
  get(userId: string): Promise<CachedSummary | null>;
  put(userId: string, entry: CachedSummary, expireAt: Date): Promise<void>;
}

export class SummaryCacheRepository implements ISummaryCacheRepository {
  async get(userId: string): Promise<CachedSummary | null> {
    const doc = await SummaryCacheModel.findOne({ userId }).lean();
    return doc ? { fingerprint: doc.fingerprint, summary: doc.summary, generatedAt: doc.generatedAt.toISOString() } : null;
  }

  async put(userId: string, entry: CachedSummary, expireAt: Date): Promise<void> {
    await SummaryCacheModel.updateOne(
      { userId },
      { $set: { fingerprint: entry.fingerprint, summary: entry.summary, generatedAt: new Date(entry.generatedAt), expireAt } },
      { upsert: true }
    );
  }
}
