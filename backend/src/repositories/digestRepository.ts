import { DigestModel } from '../models/Digest.js';
import { Digest, IDigestRepository } from '../types/index.js';

const PUBLIC_FIELDS = { _id: 0 } as const;

export class DigestRepository implements IDigestRepository {
  async saveDigest(digest: Digest): Promise<Digest> {
    await DigestModel.create(digest);
    return digest;
  }

  async getRecentDigests(userId: string, limit: number): Promise<Digest[]> {
    return DigestModel.find({ userId }, PUBLIC_FIELDS).sort({ generatedAt: -1 }).limit(limit).lean<Digest[]>();
  }
}
