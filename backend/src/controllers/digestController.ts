import { Request, Response } from 'express';
import { IDigestRepository } from '../types/index.js';
import { currentUserId } from '../middleware/auth.js';

export interface DigestControllerDeps {
  digestRepo: IDigestRepository;
}

export function createDigestController({ digestRepo }: DigestControllerDeps) {
  return {
    /** GET /api/digests?limit=5  (newest first, limit clamped to 1..52, default 5) */
    list: async (req: Request, res: Response) => {
      const n = Number.parseInt(String(req.query.limit ?? ''), 10);
      const limit = Number.isFinite(n) ? Math.min(Math.max(n, 1), 52) : 5;
      res.json({ digests: await digestRepo.getRecentDigests(currentUserId(req), limit) });
    }
  };
}
