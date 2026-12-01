import mongoose from 'mongoose';
import request from 'supertest';
import { useInMemoryMongo } from '../helpers/mongoMemory.js';
import { buildTestApp, signedInAgent, SignedInAgent, TEST_PASSWORD } from '../helpers/testApp.js';
import { AccountDataRepository, USER_DATA_MODELS } from '../../src/repositories/accountDataRepository.js';
import { runDigest, runDigestForAllUsers } from '../../src/jobs/weeklyDigest.js';
import { UserModel } from '../../src/models/User.js';
import { HoldingModel } from '../../src/models/Holding.js';

const ask = (content: string) => ({ messages: [{ role: 'user', content }] });

describe('Account lifecycle: multi-user digest and account deletion', () => {
  useInMemoryMongo();

  let t: ReturnType<typeof buildTestApp>;
  let alice: SignedInAgent;
  let bob: SignedInAgent;
  const accountData = new AccountDataRepository();

  beforeEach(async () => {
    t = buildTestApp();
    t.marketData.prices = { TCS: 400, INFY: 1500 };
    alice = await signedInAgent(t.app, 'alice@example.com', { verified: true });
    bob = await signedInAgent(t.app, 'bob@example.com', { verified: true });
    await alice.post('/api/holdings').send({ stockSymbol: 'TCS', quantity: 10, avgBuyPrice: 300 }).expect(200);
    await alice.post('/api/targets').send([{ category: 'IT', targetPercent: 60 }]).expect(200);
    await bob.post('/api/holdings').send({ stockSymbol: 'INFY', quantity: 2, avgBuyPrice: 1400 }).expect(200);
  });

  const jobDeps = () => ({ ...t, listUserIds: () => accountData.listDigestUserIds() });

  describe('weekly digest for every user', () => {
    it('includes only verified accounts that have holdings', async () => {
      const unverified = await signedInAgent(t.app, 'new@example.com');
      await unverified.post('/api/holdings').send({ stockSymbol: 'TCS', quantity: 1, avgBuyPrice: 1 }).expect(200);
      await signedInAgent(t.app, 'empty@example.com', { verified: true }); // verified, no holdings
      await HoldingModel.create({ userId: 'default-user', stockSymbol: 'TCS', quantity: 1, avgBuyPrice: 1, sector: 'IT', addedAt: 't', updatedAt: 't' });

      expect(await accountData.listDigestUserIds()).toEqual([alice.userId, bob.userId].sort());
    });

    it("saves one digest per user, each built from that user's own portfolio", async () => {
      const report = await runDigestForAllUsers(jobDeps());
      expect(report).toEqual({ users: 2, saved: 2, skipped: 0, failed: 0 });

      const a = (await alice.get('/api/digests')).body.digests;
      const b = (await bob.get('/api/digests')).body.digests;
      expect(a).toHaveLength(1);
      expect(b).toHaveLength(1);
      expect(a[0].totalValue).toBe(4000);
      expect(b[0].totalValue).toBe(3000);
    });

    it("one user's failure doesn't stop the others", async () => {
      const real = t.holdingsRepo.getHoldings.bind(t.holdingsRepo);
      t.holdingsRepo.getHoldings = async (userId: string) => {
        if (userId === alice.userId) throw new Error('simulated DB error');
        return real(userId);
      };
      const err = vi.spyOn(console, 'error').mockImplementation(() => {});
      const report = await runDigestForAllUsers(jobDeps());
      err.mockRestore();
      expect(report).toEqual({ users: 2, saved: 1, skipped: 0, failed: 1 });
      expect((await bob.get('/api/digests')).body.digests).toHaveLength(1);
    });

    it('processes at most `concurrency` users at a time', async () => {
      for (let i = 0; i < 4; i++) {
        const u = await signedInAgent(t.app, `extra${i}@example.com`, { verified: true });
        await u.post('/api/holdings').send({ stockSymbol: 'TCS', quantity: 1, avgBuyPrice: 1 }).expect(200);
      }
      let inFlight = 0;
      let peak = 0;
      const real = t.holdingsRepo.getHoldings.bind(t.holdingsRepo);
      t.holdingsRepo.getHoldings = async (userId: string) => {
        inFlight++;
        peak = Math.max(peak, inFlight);
        await new Promise((r) => setTimeout(r, 15));
        inFlight--;
        return real(userId);
      };
      const report = await runDigestForAllUsers({ ...jobDeps(), concurrency: 2 });
      expect(report.saved).toBe(6);
      expect(peak).toBe(2);
    });
  });

  describe('DELETE /api/auth/me', () => {
    const fillEverything = async () => {
      await runDigest({ ...t, userId: alice.userId });
      await alice.get('/api/analysis').expect(200); // writes the summary cache
      await alice.post('/api/chat').send(ask('hi')).expect(200); // writes usage
    };

    it('requires a session', async () => {
      expect((await request(t.app).delete('/api/auth/me').send({ password: TEST_PASSWORD })).status).toBe(401);
    });

    it('a wrong password is refused (403, not a logout) and nothing is deleted', async () => {
      await fillEverything();
      const res = await alice.delete('/api/auth/me').send({ password: 'wrong-password-123' });
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('INVALID_PASSWORD');
      expect((await alice.get('/api/holdings')).body.holdings).toHaveLength(1);
      expect(await UserModel.countDocuments({ _id: alice.userId })).toBe(1);
    });

    it("deletes the account and every piece of its data, and nobody else's", async () => {
      await fillEverything();
      await bob.post('/api/chat').send(ask('hi')).expect(200);

      const res = await alice.delete('/api/auth/me').send({ password: TEST_PASSWORD });
      expect(res.status).toBe(200);
      expect(res.body.deleted).toEqual({ holdings: 1, targets: 1, digests: 1, usage: 1, summaries: 1, user: 1 });
      expect(([] as string[]).concat(res.headers['set-cookie']).join(';')).toMatch(/piq_session=;/);

      for (const [name, model] of Object.entries(USER_DATA_MODELS)) {
        expect([name, await model.countDocuments({ userId: alice.userId })]).toEqual([name, 0]);
      }
      expect(await UserModel.countDocuments({ _id: alice.userId })).toBe(0);
      expect((await alice.get('/api/auth/me')).status).toBe(401); // the session is dead

      expect((await bob.get('/api/holdings')).body.holdings).toHaveLength(1); // Bob untouched
      expect(await mongoose.connection.db!.collection('usage').countDocuments({ userId: bob.userId })).toBe(1);
    });

    it('the email address can be used for a new account afterwards', async () => {
      await alice.delete('/api/auth/me').send({ password: TEST_PASSWORD }).expect(200);
      const again = await signedInAgent(t.app, 'alice@example.com');
      expect(again.userId).not.toBe(alice.userId);
      expect((await again.get('/api/holdings')).body.holdings).toEqual([]); // starts empty
    });

    it('covers every per-user collection (guard for collections added later)', () => {
      const perUser = Object.values(mongoose.models)
        .filter((m) => m.schema.path('userId'))
        .map((m) => m.modelName)
        .sort();
      const covered = Object.values(USER_DATA_MODELS)
        .map((m) => m.modelName)
        .sort();
      expect(covered).toEqual(perUser);
    });
  });
});
