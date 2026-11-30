import { Request, Response } from 'express';
import { IDigestRepository } from '../types/index.js';

export interface DigestControllerDeps {
  digestRepo: IDigestRepository;
  userId: string;
}

export function createDigestController({ digestRepo, userId }: DigestControllerDeps) {
  return {
    /** GET /api/digests?limit=5  (newest first, limit clamped to 1..52, default 5) */
    list: async (req: Request, res: Response) => {
      const n = Number.parseInt(String(req.query.limit ?? ''), 10);
      const limit = Number.isFinite(n) ? Math.min(Math.max(n, 1), 52) : 5;
      res.json({ digests: await digestRepo.getRecentDigests(userId, limit) });
    }
  };
}
