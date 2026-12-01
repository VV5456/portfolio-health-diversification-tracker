import { useInMemoryMongo } from '../helpers/mongoMemory.js';
import { buildTestApp, signedInAgent, SignedInAgent } from '../helpers/testApp.js';
import { UsageModel } from '../../src/models/Usage.js';

const ask = (content: string) => ({ messages: [{ role: 'user', content }] });
const DAY_MS = 24 * 60 * 60 * 1000;

/** Protecting the shared AI quota: a daily allowance per user, an app-wide daily cap, and summary caching. */
describe('Shared AI quota protection', () => {
  useInMemoryMongo();

  let t: ReturnType<typeof buildTestApp>;
  beforeEach(() => {
    t = buildTestApp({ chatDailyLimit: 2 });
    t.marketData.prices = { TCS: 400, HDFCBANK: 200, INFY: 1500 };
  });

  describe('daily chat allowance', () => {
    let asha: SignedInAgent;
    beforeEach(async () => {
      asha = await signedInAgent(t.app, 'asha');
    });

    it('counts down, then refuses with 429 DAILY_LIMIT_REACHED and a Retry-After until midnight IST', async () => {
      expect((await asha.post('/api/chat').send(ask('1'))).body.quota.remaining).toBe(1);
      expect((await asha.post('/api/chat').send(ask('2'))).body.quota.remaining).toBe(0);
      const res = await asha.post('/api/chat').send(ask('3'));

      expect(res.status).toBe(429);
      expect(res.body.error.code).toBe('DAILY_LIMIT_REACHED');
      expect(res.body.error.message).toMatch(/all 2 AI questions for today/);
      const retryAfter = Number(res.headers['retry-after']);
      expect(retryAfter).toBeGreaterThan(0);
      expect(retryAfter).toBeLessThanOrEqual(DAY_MS / 1000);
      expect(t.chatModel.calls).toHaveLength(2); // the refused turn never reached the model
    });

    it('invalid requests do not use up the allowance', async () => {
      await asha.post('/api/chat').send({ messages: [] }).expect(400);
      await asha.post('/api/chat').send({ messages: [{ role: 'user', content: '  ' }] }).expect(400);
      expect((await asha.post('/api/chat').send(ask('real question'))).body.quota.remaining).toBe(1);
    });

    it('a turn the AI could not answer is given back', async () => {
      t.chatModel.queue = [new Error('Groq HTTP 503')];
      const failed = await asha.post('/api/chat').send(ask('hi'));
      expect(failed.body.source).toBe('fallback');
      expect(failed.body.quota.remaining).toBe(2);
      expect((await asha.post('/api/chat').send(ask('again'))).body.quota.remaining).toBe(1);
    });

    it("one user's allowance doesn't affect another's", async () => {
      await asha.post('/api/chat').send(ask('1'));
      await asha.post('/api/chat').send(ask('2'));
      expect((await asha.post('/api/chat').send(ask('3'))).status).toBe(429);
      const ravi = await signedInAgent(t.app, 'ravi');
      expect((await ravi.post('/api/chat').send(ask('1'))).status).toBe(200);
    });

    it('is available again the next day', async () => {
      await asha.post('/api/chat').send(ask('1'));
      await asha.post('/api/chat').send(ask('2'));
      expect((await asha.post('/api/chat').send(ask('3'))).status).toBe(429);
      t.clock.advance(DAY_MS);
      expect((await asha.post('/api/chat').send(ask('4'))).status).toBe(200);
    });
  });

  describe('app-wide daily AI cap (sign-up needs no email, so accounts are cheap)', () => {
    let capped: ReturnType<typeof buildTestApp>;
    beforeEach(() => {
      capped = buildTestApp({ chatDailyLimit: 30, globalAiDailyLimit: 2 });
      capped.marketData.prices = { TCS: 400 };
    });

    it('is shared by every account: once used up, nobody gets AI chat until midnight IST', async () => {
      const a = await signedInAgent(capped.app, 'asha');
      const b = await signedInAgent(capped.app, 'ravi');
      await a.post('/api/chat').send(ask('1')).expect(200);
      await b.post('/api/chat').send(ask('2')).expect(200);

      const blocked = await signedInAgent(capped.app, 'third');
      const res = await blocked.post('/api/chat').send(ask('3'));
      expect(res.status).toBe(429);
      expect(res.body.error.code).toBe('AI_DAILY_CAP_REACHED');
      expect(capped.chatModel.calls).toHaveLength(2);

      // The refused user's own allowance was not used up.
      capped.clock.advance(24 * 60 * 60 * 1000);
      expect((await blocked.post('/api/chat').send(ask('next day'))).body.quota.remaining).toBe(29);
    });

    it('creating many accounts does not get around it', async () => {
      for (let i = 0; i < 4; i++) {
        const u = await signedInAgent(capped.app, `bot${i}`);
        await u.post('/api/chat').send(ask('hi'));
      }
      expect(capped.chatModel.calls).toHaveLength(2);
    });

    it('a turn the AI could not answer is given back to the app-wide budget too', async () => {
      const a = await signedInAgent(capped.app, 'asha');
      capped.chatModel.queue = [new Error('Groq HTTP 503'), new Error('Groq HTTP 503')];
      await a.post('/api/chat').send(ask('fails 1')).expect(200);
      await a.post('/api/chat').send(ask('fails 2')).expect(200);
      await a.post('/api/chat').send(ask('works')).expect(200);
      await a.post('/api/chat').send(ask('works')).expect(200);
      expect((await a.post('/api/chat').send(ask('capped'))).body.error.code).toBe('AI_DAILY_CAP_REACHED');
    });

    it('new dashboard summaries count too: when the cap is used up they are rule-based, the numbers still work', async () => {
      const a = await signedInAgent(capped.app, 'asha');
      await a.post('/api/chat').send(ask('1')).expect(200);
      await a.post('/api/chat').send(ask('2')).expect(200);
      await a.post('/api/holdings').send({ stockSymbol: 'TCS', quantity: 10, avgBuyPrice: 300 }).expect(200);
      const res = await a.get('/api/analysis').expect(200);
      expect(res.body.totalValue).toBe(4000);
      expect(res.body.aiSummarySource).toBe('fallback');
      expect(capped.llm.calls).toBe(0);
    });
  });

  describe('AI summary cache', () => {
    let asha: SignedInAgent;
    const analysis = async (who: SignedInAgent = asha) => (await who.get('/api/analysis').expect(200)).body;

    beforeEach(async () => {
      asha = await signedInAgent(t.app, 'asha');
      await asha.post('/api/holdings').send({ stockSymbol: 'TCS', quantity: 20, avgBuyPrice: 300 }).expect(200);
      await asha.post('/api/targets').send([{ category: 'IT', targetPercent: 60 }]).expect(200);
    });

    it('reuses the summary while the portfolio is unchanged, even as prices move', async () => {
      const first = await analysis();
      expect(first.aiSummarySource).toBe('llm');
      expect(first.aiSummaryGeneratedAt).toEqual(expect.any(String));

      t.marketData.prices.TCS = 420; // live numbers change...
      t.llm.text = 'A different summary that should not be used. It has two sentences.';
      const second = await analysis();
      expect(second.totalValue).toBe(8400); // ...and are always fresh
      expect(second.aiSummary).toBe(first.aiSummary); // ...but the summary is reused
      expect(second.aiSummaryGeneratedAt).toBe(first.aiSummaryGeneratedAt);
      expect(t.llm.calls).toBe(1);
    });

    it('editing a holding or the targets writes a new summary', async () => {
      await analysis();
      await asha.post('/api/holdings').send({ stockSymbol: 'TCS', quantity: 25, avgBuyPrice: 300 }).expect(200);
      await analysis();
      expect(t.llm.calls).toBe(2);
      await asha.post('/api/targets').send([{ category: 'IT', targetPercent: 50 }]).expect(200);
      await analysis();
      expect(t.llm.calls).toBe(3);
      await asha.post('/api/holdings').send({ stockSymbol: 'INFY', quantity: 1, avgBuyPrice: 1500 }).expect(200);
      await analysis();
      expect(t.llm.calls).toBe(4);
    });

    it('expires after 30 minutes', async () => {
      await analysis();
      t.clock.advance(29 * 60_000);
      await analysis();
      expect(t.llm.calls).toBe(1);
      t.clock.advance(2 * 60_000);
      await analysis();
      expect(t.llm.calls).toBe(2);
    });

    it('never caches a fallback: the AI is tried again on the next load', async () => {
      t.llm.fail = true;
      expect((await analysis()).aiSummarySource).toBe('fallback');
      t.llm.fail = false;
      expect((await analysis()).aiSummarySource).toBe('llm');
      expect(t.llm.calls).toBe(2);
    });

    it('two tabs loading at once share one AI call', async () => {
      const results = await Promise.all([analysis(), analysis(), analysis()]);
      expect(new Set(results.map((r) => r.aiSummary)).size).toBe(1);
      expect(t.llm.calls).toBe(1);
    });

    it('is per user: an identical portfolio of another user gets its own summary', async () => {
      await analysis();
      const ravi = await signedInAgent(t.app, 'ravi');
      await ravi.post('/api/holdings').send({ stockSymbol: 'TCS', quantity: 20, avgBuyPrice: 300 }).expect(200);
      await ravi.post('/api/targets').send([{ category: 'IT', targetPercent: 60 }]).expect(200);
      await analysis(ravi);
      expect(t.llm.calls).toBe(2);
    });
  });
});
