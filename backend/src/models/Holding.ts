import { Schema, model } from 'mongoose';
import { Holding } from '../types/index.js';

/**
 * One document per (userId, stockSymbol). Timestamps are stored as ISO strings
 * so API responses keep the exact shape documented in docs/api-contract.md.
 */
const holdingSchema = new Schema<Holding>(
  {
    userId: { type: String, required: true },
    stockSymbol: { type: String, required: true, uppercase: true, trim: true },
    quantity: { type: Number, required: true, min: 0 },
    avgBuyPrice: { type: Number, required: true, min: 0 },
    sector: { type: String, required: true, default: 'Other' },
    addedAt: { type: String, required: true },
    updatedAt: { type: String, required: true },
    lastKnownPrice: { type: Number },
    lastFetchedAt: { type: String }
  },
  { versionKey: false, collection: 'holdings' }
);

// Equivalent of the old DynamoDB key (partition key userId + sort key stockSymbol).
holdingSchema.index({ userId: 1, stockSymbol: 1 }, { unique: true });

export const HoldingModel = model<Holding>('Holding', holdingSchema);
