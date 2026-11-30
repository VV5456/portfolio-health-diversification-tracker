import { Request, Response } from 'express';
import { normalizeCategory } from '../config/sectorLookup.js';
import { ApiError, ErrorDetail } from '../middleware/errorHandler.js';
import { currentUserId } from '../middleware/auth.js';
import { ITargetsRepository, TargetAllocation } from '../types/index.js';

export interface TargetsControllerDeps {
  targetsRepo: ITargetsRepository;
}

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export function createTargetsController({ targetsRepo }: TargetsControllerDeps) {
  return {
    /** GET /api/targets */
    list: async (req: Request, res: Response) => {
      res.json({ targets: await targetsRepo.getTargets(currentUserId(req)) });
    },

    /**
     * POST /api/targets
     *  - array, or { targets: [...] }       -> REPLACES the whole target set (what the form sends)
     *  - single { category, targetPercent } -> upserts one category
     * Either way, the resulting set may not total more than 100%.
     */
    save: async (req: Request, res: Response) => {
      const userId = currentUserId(req);
      const payload = req.body;
      if (payload === undefined) {
        throw new ApiError(400, 'INVALID_INPUT', 'Request body is required.');
      }

      const isArrayPayload = Array.isArray(payload) || (payload && Array.isArray(payload.targets));
      const items: any[] = isArrayPayload ? (Array.isArray(payload) ? payload : payload.targets) : [payload];

      const details: ErrorDetail[] = [];
      const validated: TargetAllocation[] = [];
      const seen = new Set<string>();
      const now = new Date().toISOString();

      items.forEach((item, i) => {
        const prefix = isArrayPayload ? `targets[${i}].` : '';
        if (!item || typeof item !== 'object') {
          details.push({ field: `${prefix}item`, issue: 'Target item must be an object.' });
          return;
        }
        const { category, targetPercent } = item;
        let ok = true;
        if (!category || typeof category !== 'string' || category.trim() === '') {
          details.push({ field: `${prefix}category`, issue: 'category is required and must be a non-empty string.' });
          ok = false;
        }
        if (typeof targetPercent !== 'number' || !Number.isFinite(targetPercent)) {
          details.push({ field: `${prefix}targetPercent`, issue: 'targetPercent must be a valid number.' });
          ok = false;
        } else if (targetPercent < 0 || targetPercent > 100) {
          details.push({ field: `${prefix}targetPercent`, issue: 'targetPercent must be between 0 and 100 inclusive.' });
          ok = false;
        }
        if (!ok) return;

        const canonical = normalizeCategory(category);
        if (seen.has(canonical.toLowerCase())) {
          details.push({ field: `${prefix}category`, issue: `Duplicate category "${canonical}".` });
          return;
        }
        seen.add(canonical.toLowerCase());
        validated.push({ userId, category: canonical, targetPercent, updatedAt: now });
      });

      if (details.length > 0) {
        throw new ApiError(400, 'INVALID_INPUT', 'Invalid target allocation input.', details);
      }

      // The resulting set must not total more than 100% (audit finding #4).
      let resultingTotal: number;
      if (isArrayPayload) {
        resultingTotal = validated.reduce((s, t) => s + t.targetPercent, 0);
      } else {
        const others = (await targetsRepo.getTargets(userId)).filter(
          (t) => t.category.toLowerCase() !== validated[0].category.toLowerCase()
        );
        resultingTotal = others.reduce((s, t) => s + t.targetPercent, 0) + validated[0].targetPercent;
      }
      if (round2(resultingTotal) > 100) {
        throw new ApiError(
          400,
          'TARGETS_EXCEED_100',
          `Target allocations add up to ${round2(resultingTotal)}%, which is more than 100%.`,
          [{ field: 'targetPercent', issue: 'The sum of all target percentages must be 100% or less.' }]
        );
      }

      if (isArrayPayload) {
        const targets = await targetsRepo.replaceTargets(userId, validated);
        res.json({ status: 'ok', message: 'Target allocations updated successfully', targets });
      } else {
        const target = await targetsRepo.saveTarget(validated[0]);
        res.json({ status: 'ok', message: 'Target allocation updated successfully', target });
      }
    }
  };
}
