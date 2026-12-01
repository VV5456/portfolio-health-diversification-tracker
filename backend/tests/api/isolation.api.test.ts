import request from 'supertest';
import { useInMemoryMongo } from '../helpers/mongoMemory.js';
import { buildTestApp, signedInAgent, SignedInAgent } from '../helpers/testApp.js';
import { runDigest } from '../../src/jobs/weeklyDigest.js';

const ask = (content: string) => ({ messages: [{ role: 'user', content }] });

/**
 * Multi-user safety: every data route needs a session, and each user only ever sees or
 * changes their own data, whatever ids appear in the URL, the body or the model's tool calls.
 */
describe('Per-user data isolation', () => {
  useInMemoryMongo();

  let t: ReturnType<typeof buildTestApp>;
  let alice: SignedInAgent;
  let bob: SignedInAgent;

  beforeEach(async () => {
    t = buildTestApp();
    t.marketData.prices = { TCS: 400, INFY: 1500, HDFCBANK: 200, SUNPHARMA: 1000 };
    alice = await signedInAgent(t.app, 'alice@example.com', { verified: true });
    bob = await signedInAgent(t.app, 'bob@example.com', { verified: true });
    await alice.post('/api/holdings').send({ stockSymbol: 'TCS', quantity: 20, avgBuyPrice: 300 }).expect(200);
    await alice.post('/api/targets').send([{ category: 'IT', targetPercent: 70 }]).expect(200);
    await bob.post('/api/holdings').send({ stockSymbol: 'INFY', quantity: 2, avgBuyPrice: 1400 }).expect(200);
  });

  describe('without a session', () => {
    it.each([
      ['get', '/api/holdings'],
      ['post', '/api/holdings'],
      ['delete', '/api/holdings/TCS'],
      ['get', '/api/targets'],
      ['post', '/api/targets'],
      ['get', '/api/analysis'],
      ['get', '/api/digests'],
      ['post', '/api/chat'],
      ['get', '/api/some-future-route']
    ] as const)('%s %s -> 401', async (method, path) => {
      const res = await request(t.app)[method](path).send({});
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('UNAUTHENTICATED');
    });

    it('does not run the model or touch data for an anonymous chat', async () => {
      await request(t.app).post('/api/chat').send(ask('hi')).expect(401);
      expect(t.chatModel.calls).toHaveLength(0);
    });

    it('health stays public', async () => {
      expect((await request(t.app).get('/api/health')).status).toBe(200);
    });

    it('a logged-out-everywhere session can no longer read data', async () => {
      await alice.post('/api/auth/logout-all').expect(200);
      expect((await alice.get('/api/holdings')).status).toBe(401);
    });
  });

  describe('holdings', () => {
    it('each user lists only their own', async () => {
      const symbols = async (a: SignedInAgent) => (await a.get('/api/holdings')).body.holdings.map((h: any) => h.stockSymbol);
      expect(await symbols(alice)).toEqual(['TCS']);
      expect(await symbols(bob)).toEqual(['INFY']);
    });

    it("Bob cannot delete Alice's holding (404 for him, hers untouched)", async () => {
      const res = await bob.delete('/api/holdings/TCS');
      expect(res.status).toBe(404);
      expect(await t.holdingsRepo.getHolding(alice.userId, 'TCS')).toMatchObject({ quantity: 20 });
    });

    it("saving the same symbol creates Bob's own position, never edits Alice's", async () => {
      await bob.post('/api/holdings').send({ stockSymbol: 'TCS', quantity: 1, avgBuyPrice: 999 }).expect(200);
      expect(await t.holdingsRepo.getHolding(alice.userId, 'TCS')).toMatchObject({ quantity: 20, avgBuyPrice: 300 });
      expect(await t.holdingsRepo.getHolding(bob.userId, 'TCS')).toMatchObject({ quantity: 1, avgBuyPrice: 999 });
    });

    it('ignores a userId in the request body', async () => {
      const res = await bob
        .post('/api/holdings')
        .send({ userId: alice.userId, stockSymbol: 'HDFCBANK', quantity: 5, avgBuyPrice: 100 });
      expect(res.body.holding.userId).toBe(bob.userId);
      expect(await t.holdingsRepo.getHolding(alice.userId, 'HDFCBANK')).toBeNull();
    });
  });

  describe('targets, analysis and digests', () => {
    it("replacing Bob's targets leaves Alice's alone", async () => {
      await bob.post('/api/targets').send([{ category: 'Banking', targetPercent: 40 }]).expect(200);
      expect((await alice.get('/api/targets')).body.targets).toMatchObject([{ category: 'IT', targetPercent: 70 }]);
      expect((await bob.get('/api/targets')).body.targets).toMatchObject([{ category: 'Banking', targetPercent: 40 }]);
    });

    it("analysis is computed from the caller's holdings and targets only", async () => {
      const a = (await alice.get('/api/analysis')).body;
      const b = (await bob.get('/api/analysis')).body;
      expect(a.holdings.map((h: any) => h.stockSymbol)).toEqual(['TCS']);
      expect(a.totalValue).toBe(8000);
      expect(a.targetDrift).toHaveLength(1);
      expect(b.holdings.map((h: any) => h.stockSymbol)).toEqual(['INFY']);
      expect(b.totalValue).toBe(3000);
      expect(b.targetDrift).toEqual([]);
    });

    it("a user only sees their own weekly digests", async () => {
      await runDigest({ ...t, userId: alice.userId, marketData: t.marketData });
      expect((await alice.get('/api/digests')).body.digests).toHaveLength(1);
      expect((await bob.get('/api/digests')).body.digests).toEqual([]);
    });
  });

  describe('chat', () => {
    it("grounds each user's chat in their own portfolio", async () => {
      await alice.post('/api/chat').send(ask('What do I own?')).expect(200);
      await bob.post('/api/chat').send(ask('What do I own?')).expect(200);
      const [aliceSystem, bobSystem] = t.chatModel.calls.map((c) => String(c[0].content));
      expect(aliceSystem).toContain('"TCS"');
      expect(aliceSystem).not.toContain('INFY');
      expect(bobSystem).toContain('"INFY"');
      expect(bobSystem).not.toContain('TCS');
    });

    it("a what-if on Bob's portfolio uses Bob's holdings even if the model names Alice's id", async () => {
      t.chatModel.queue = [
        {
          content: null,
          toolCalls: [
            {
              id: 'c1',
              name: 'analyze_portfolio_scenario',
              // A prompt-injected model might try to smuggle another user's id into the arguments.
              arguments: JSON.stringify({
                mode: 'add_to_current',
                userId: alice.userId,
                positions: [{ symbol: 'SUNPHARMA', shares: 1 }]
              })
            }
          ]
        },
        { content: 'That would add one SUNPHARMA share.', toolCalls: [] }
      ];
      const res = await bob.post('/api/chat').send(ask('What if I add 1 SUNPHARMA to my portfolio?'));
      expect(res.status).toBe(200);
      const symbols = res.body.scenario.analysis.holdings.map((h: any) => h.stockSymbol).sort();
      expect(symbols).toEqual(['INFY', 'SUNPHARMA']);
    });
  });
});
