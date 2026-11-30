import { Schema, model } from 'mongoose';
import { Digest } from '../types/index.js';

/**
 * One document per digest run. Analysis sub-objects (sectorBreakdown, concentration,
 * targetDrift) are stored as-is: a digest is an immutable snapshot, never queried by
 * those fields, so a flexible Mixed type is simpler than modelling every field.
 */
const digestSchema = new Schema<Digest>(
  {
    userId: { type: String, required: true },
    generatedAt: { type: String, required: true },
    holdingsCount: { type: Number, required: true },
    totalValue: { type: Number, required: true },
    totalInvested: { type: Number, required: true },
    totalGainLoss: { type: Number, required: true },
    gainLossPercent: { type: Number, required: true },
    sectorBreakdown: { type: Schema.Types.Mixed, default: {} },
    concentration: { type: Schema.Types.Mixed, required: true },
    targetDrift: { type: Schema.Types.Mixed, default: [] },
    aiSummary: { type: String, required: true },
    aiSummarySource: { type: String, enum: ['llm', 'fallback'], required: true },
    unpricedSymbols: { type: [String], default: [] }
  },
  { versionKey: false, collection: 'digests', minimize: false }
);

// "Latest digests for a user" is the only query: userId equality + generatedAt sort.
digestSchema.index({ userId: 1, generatedAt: -1 });

export const DigestModel = model<Digest>('Digest', digestSchema);
