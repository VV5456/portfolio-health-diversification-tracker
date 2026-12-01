import { CachedSummaryService, summaryFingerprint } from '../../src/services/summary/cachedSummaryService.js';
import { ExplanationResult, SummaryExplainer } from '../../src/services/llmService.js';
import { ISummaryCacheRepository } from '../../src/repositories/summaryCacheRepository.js';

const h = (stockSymbol: string, quantity: number, avgBuyPrice: number, currentPrice = 100) =>
  ({ stockSymbol, quantity, avgBuyPrice, currentPrice }) as any;

describe('summaryFingerprint', () => {
  const base = { holdings: [h('TCS', 10, 300), h('INFY', 5, 1400)], targetDrift: [{ category: 'IT', targetPercent: 60 }] as any };

  it('ignores prices and order', () => {
    const moved = { ...base, holdings: [h('INFY', 5, 1400, 999), h('TCS', 10, 300, 1)] };
    expect(summaryFingerprint(moved)).toBe(summaryFingerprint(base));
  });
  it.each([
    ['quantity', { ...base, holdings: [h('TCS', 11, 300), h('INFY', 5, 1400)] }],
    ['average price', { ...base, holdings: [h('TCS', 10, 301), h('INFY', 5, 1400)] }],
    ['a removed holding', { ...base, holdings: [h('TCS', 10, 300)] }],
    ['a target', { ...base, targetDrift: [{ category: 'IT', targetPercent: 50 }] as any }]
  ])('changes with %s', (_label, changed) => {
    expect(summaryFingerprint(changed)).not.toBe(summaryFingerprint(base));
  });
});

describe('CachedSummaryService', () => {
  const analysis = { holdings: [h('TCS', 10, 300)], targetDrift: [] };
  const llm = (): SummaryExplainer & { calls: number } => ({
    calls: 0,
    async explain(): Promise<ExplanationResult> {
      this.calls++;
      return { summary: `summary #${this.calls}`, source: 'llm' };
    }
  });

  it('a broken cache store never breaks the summary', async () => {
    const broken: ISummaryCacheRepository = {
      get: async () => {
        throw new Error('db down');
      },
      put: async () => {
        throw new Error('db down');
      }
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const inner = llm();
    const result = await new CachedSummaryService(inner, broken).explain(analysis, { userId: 'u1' });
    warn.mockRestore();
    expect(result).toMatchObject({ summary: 'summary #1', source: 'llm' });
  });

  it('passes through without a user id or holdings (nothing to key the cache on)', async () => {
    const inner = llm();
    const store: ISummaryCacheRepository = { get: vi.fn(async () => null), put: vi.fn(async () => {}) };
    const svc = new CachedSummaryService(inner, store);
    await svc.explain(analysis);
    await svc.explain({ holdings: [] }, { userId: 'u1' });
    expect(inner.calls).toBe(2);
    expect(store.get).not.toHaveBeenCalled();
  });
});
