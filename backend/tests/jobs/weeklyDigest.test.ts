import { useInMemoryMongo } from '../helpers/mongoMemory.js';
import { buildTestApp, signedInAgent, SignedInAgent } from '../helpers/testApp.js';
import { runDigest, startDigestCron, DigestDeps } from '../../src/jobs/weeklyDigest.js';

describe('Weekly digest job', () => {
  useInMemoryMongo();

  let t: ReturnType<typeof buildTestApp>;
  let deps: DigestDeps;
  let api: SignedInAgent;

  beforeEach(async () => {
    t = buildTestApp();
    api = await signedInAgent(t.app);
    t.marketData.prices = { TCS: 400, HDFCBANK: 200 };
    deps = {
      userId: api.userId,
      holdingsRepo: t.holdingsRepo,
      targetsRepo: t.targetsRepo,
      digestRepo: t.digestRepo,
      marketData: t.marketData,
      llmService: t.llmService
    };
  });

  const seed = async () => {
    await api.post('/api/holdings').send({ stockSymbol: 'TCS', quantity: 20, avgBuyPrice: 300 });
    await api.post('/api/holdings').send({ stockSymbol: 'HDFCBANK', quantity: 10, avgBuyPrice: 250 });
    await api.post('/api/targets').send([{ category: 'IT', targetPercent: 60 }]);
  };

  describe('runDigest', () => {
    it('saves a snapshot built from the same engine as /api/analysis', async () => {
      await seed();
      const fixed = new Date('2026-03-02T03:30:00.000Z');
      const digest = await runDigest(deps, () => fixed);
      const analysis = (await api.get('/api/analysis')).body;

      expect(digest).toMatchObject({
        userId: api.userId,
        generatedAt: fixed.toISOString(),
        holdingsCount: 2,
        totalValue: analysis.totalValue,
        totalInvested: analysis.totalInvested,
        gainLossPercent: analysis.gainLossPercent,
        sectorBreakdown: analysis.sectorBreakdown,
        concentration: analysis.concentration,
        targetDrift: analysis.targetDrift,
        aiSummary: t.llm.text,
        aiSummarySource: 'llm',
        unpricedSymbols: []
      });

      const stored = await t.digestRepo.getRecentDigests(api.userId, 5);
      expect(stored).toHaveLength(1);
      expect(stored[0]).toEqual(digest);
      expect(stored[0]).not.toHaveProperty('_id');
    });

    it('skips (saves nothing) when there are no holdings', async () => {
      expect(await runDigest(deps)).toBeNull();
      expect(await t.digestRepo.getRecentDigests(api.userId, 5)).toEqual([]);
    });

    it('still produces a digest with the fallback summary when the LLM is down', async () => {
      await seed();
      t.llm.fail = true;
      const digest = await runDigest(deps);
      expect(digest?.aiSummarySource).toBe('fallback');
      expect(digest?.aiSummary.length).toBeGreaterThan(0);
    });
  });

  describe('GET /api/digests', () => {
    it('returns digests newest first and respects ?limit', async () => {
      await seed();
      await runDigest(deps, () => new Date('2026-01-05T03:30:00.000Z'));
      await runDigest(deps, () => new Date('2026-01-12T03:30:00.000Z'));
      await runDigest(deps, () => new Date('2026-01-19T03:30:00.000Z'));

      const all = await api.get('/api/digests');
      expect(all.status).toBe(200);
      expect(all.body.digests.map((d: any) => d.generatedAt)).toEqual([
        '2026-01-19T03:30:00.000Z',
        '2026-01-12T03:30:00.000Z',
        '2026-01-05T03:30:00.000Z'
      ]);

      const one = await api.get('/api/digests?limit=1');
      expect(one.body.digests).toHaveLength(1);

      const junk = await api.get('/api/digests?limit=abc');
      expect(junk.body.digests).toHaveLength(3); // default 5
    });
  });

  describe('startDigestCron', () => {
    const opts = { enabled: true, expression: '0 9 * * 1', timezone: 'Asia/Kolkata' };

    it('returns null when disabled', () => {
      expect(startDigestCron({ ...opts, enabled: false }, { ...deps, listUserIds: async () => [] })).toBeNull();
    });

    it('fails fast on an invalid cron expression', () => {
      expect(() => startDigestCron({ ...opts, expression: 'every monday' }, { ...deps, listUserIds: async () => [] })).toThrow(/Invalid DIGEST_CRON/);
    });

    it('schedules a stoppable task for a valid expression', async () => {
      const task = startDigestCron(opts, { ...deps, listUserIds: async () => [] });
      expect(task).not.toBeNull();
      expect(task!.name).toBe('weekly-digest');
      await task!.stop();
      await task!.destroy();
    });
  });
});
