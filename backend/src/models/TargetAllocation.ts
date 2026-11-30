import { Schema, model } from 'mongoose';
import { TargetAllocation } from '../types/index.js';

const targetSchema = new Schema<TargetAllocation>(
  {
    userId: { type: String, required: true },
    category: { type: String, required: true, trim: true },
    targetPercent: { type: Number, required: true, min: 0, max: 100 },
    updatedAt: { type: String, required: true }
  },
  { versionKey: false, collection: 'targetallocations' }
);

targetSchema.index({ userId: 1, category: 1 }, { unique: true });

export const TargetAllocationModel = model<TargetAllocation>('TargetAllocation', targetSchema);
