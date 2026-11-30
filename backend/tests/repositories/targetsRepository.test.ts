import { TargetsRepository } from '../../src/repositories/targetsRepository.js';
import { TargetAllocation } from '../../src/types/index.js';
import { useInMemoryMongo } from '../helpers/mongoMemory.js';

const t = (category: string, targetPercent: number, userId = 'u1'): TargetAllocation => ({
  userId,
  category,
  targetPercent,
  updatedAt: '2026-01-01T00:00:00.000Z'
});

describe('TargetsRepository (MongoDB)', () => {
  useInMemoryMongo();
  const repo = new TargetsRepository();

  it('saveTarget upserts a single category', async () => {
    await repo.saveTarget(t('IT', 30));
    await repo.saveTarget(t('IT', 40));
    await repo.saveTarget(t('Banking', 20));
    expect(await repo.getTargets('u1')).toEqual([t('Banking', 20), t('IT', 40)]);
  });

  it('replaceTargets removes categories that are no longer present', async () => {
    await repo.replaceTargets('u1', [t('IT', 40), t('Banking', 30), t('Energy', 30)]);
    const result = await repo.replaceTargets('u1', [t('IT', 60), t('Banking', 40)]);
    expect(result).toEqual([t('Banking', 40), t('IT', 60)]);
  });

  it('replaceTargets does not touch other users', async () => {
    await repo.saveTarget(t('IT', 50, 'u2'));
    await repo.replaceTargets('u1', [t('Banking', 100)]);
    expect(await repo.getTargets('u2')).toEqual([t('IT', 50, 'u2')]);
  });

  it('replaceTargets with an empty list clears the user targets', async () => {
    await repo.replaceTargets('u1', [t('IT', 40)]);
    expect(await repo.replaceTargets('u1', [])).toEqual([]);
  });
});
