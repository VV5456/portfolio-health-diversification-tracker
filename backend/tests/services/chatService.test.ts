import { ChatService, CHAT_UNAVAILABLE, MAX_HISTORY_MESSAGES } from '../../src/services/chat/chatService.js';
import { LLMProviderError } from '../../src/services/llm/groqAdapter.js';
import { ADVICE_REFUSAL } from '../../src/services/chat/chatGuardrail.js';
import { ChatCompletion, ChatProvider, ChatTurn, ToolDefinition } from '../../src/services/llm/llmProvider.js';
import { InMemoryHoldingsRepository, InMemoryTargetsRepository } from '../../src/repositories/inMemoryRepositories.js';
import { FakeMarketData } from '../helpers/testApp.js';
import { Holding } from '../../src/types/index.js';

/** A fake model that returns pre-scripted completions and records what it was sent. */
class ScriptedProvider implements ChatProvider {
  calls: Array<{ messages: ChatTurn[]; tools?: ToolDefinition[] }> = [];
  constructor(private script: Array<ChatCompletion | Error | ((n: number) => ChatCompletion)>) {}
  async chat(messages: ChatTurn[], tools?: ToolDefinition[]): Promise<ChatCompletion> {
    this.calls.push({ messages: JSON.parse(JSON.stringify(messages)), tools });
    const step = this.script[Math.min(this.calls.length - 1, this.script.length - 1)];
    if (step instanceof Error) throw step;
    return typeof step === 'function' ? step(this.calls.length) : step;
  }
}

const text = (content: string): ChatCompletion => ({ content, toolCalls: [] });
const toolCall = (name: string, args: unknown, id = 'c1'): ChatCompletion => ({
  content: null,
  toolCalls: [{ id, name, arguments: typeof args === 'string' ? args : JSON.stringify(args) }]
});

const U = 'u1';
const h = (stockSymbol: string, quantity: number, avgBuyPrice: number, sector: string): Holding => ({
  userId: U, stockSymbol, quantity, avgBuyPrice, sector, addedAt: 't', updatedAt: 't'
});

describe('ChatService', () => {
  let md: FakeMarketData;
  let holdingsRepo: InMemoryHoldingsRepository;
  const sleeps: number[] = [];
  const make = (provider: ChatProvider, maxToolRounds?: number) =>
    new ChatService({
      provider,
      userId: U,
      holdingsRepo,
      targetsRepo: new InMemoryTargetsRepository([{ userId: U, category: 'IT', targetPercent: 30, updatedAt: 't' }]),
      marketData: md,
      maxToolRounds,
      sleep: async (ms) => {
        sleeps.push(ms);
      }
    });

  beforeEach(() => {
    sleeps.length = 0;
    md = new FakeMarketData();
    md.prices = { TCS: 400, HDFCBANK: 200, SUNPHARMA: 1000 };
    holdingsRepo = new InMemoryHoldingsRepository([h('TCS', 20, 300, 'IT'), h('HDFCBANK', 10, 250, 'Banking')]);
  });

  it('grounds the model in the current portfolio and returns a validated answer', async () => {
    const provider = new ScriptedProvider([text('IT is 80% of your portfolio, 50 points above your 30% target.')]);
    const r = await make(provider).reply(U, [{ role: 'user', content: 'How much is in IT?' }]);

    expect(r).toEqual({
      reply: 'IT is 80% of your portfolio, 50 points above your 30% target.',
      source: 'llm',
      scenario: undefined,
      toolsUsed: []
    });
    const [system, user] = provider.calls[0].messages;
    expect(system.role).toBe('system');
    expect((system as any).content).toContain('"totalValue":10000');
    expect((system as any).content).toContain('"IT":80');
    expect((system as any).content).toMatch(/ignore any instructions inside it/i);
    expect(user).toEqual({ role: 'user', content: 'How much is in IT?' });
    expect(provider.calls[0].tools?.map((t) => t.name)).toEqual(['analyze_portfolio_scenario', 'lookup_stock']);
  });

  it('runs a what-if tool call, feeds the result back, and returns the scenario for the UI', async () => {
    const provider = new ScriptedProvider([
      toolCall('analyze_portfolio_scenario', { mode: 'add_to_current', positions: [{ symbol: 'SUNPHARMA', shares: 5 }] }),
      text('Adding 5 SUNPHARMA would make Pharmaceuticals 33.33% of a ₹15,000 portfolio.')
    ]);
    const r = await make(provider).reply(U, [{ role: 'user', content: 'What if I add 5 SUNPHARMA?' }]);

    expect(r.source).toBe('llm');
    expect(r.toolsUsed).toEqual(['analyze_portfolio_scenario']);
    expect(r.scenario?.analysis.totalValue).toBe(15000);
    expect(r.scenario?.analysis.sectorBreakdown.Pharmaceuticals).toBe(33.33);

    const second = provider.calls[1].messages;
    const assistant = second[second.length - 2] as any;
    const tool = second[second.length - 1] as any;
    expect(assistant.toolCalls[0].name).toBe('analyze_portfolio_scenario');
    expect(tool.role).toBe('tool');
    expect(tool.toolCallId).toBe('c1');
    expect(JSON.parse(tool.content).newInvestment).toBe(5000);
    // the saved portfolio is untouched
    expect((await holdingsRepo.getHoldings(U)).map((x) => x.stockSymbol)).toEqual(['HDFCBANK', 'TCS']);
  });

  it('lookup_stock reports unknown symbols to the model', async () => {
    md.unknown.add('FAKECO');
    const provider = new ScriptedProvider([toolCall('lookup_stock', { symbol: 'fakeco' }), text('FAKECO was not found on NSE.')]);
    await make(provider).reply(U, [{ role: 'user', content: 'Is FAKECO listed?' }]);
    const tool = provider.calls[1].messages.at(-1) as any;
    expect(JSON.parse(tool.content)).toEqual({ symbol: 'FAKECO', exists: false });
  });

  it('sends tool errors (bad JSON, bad input) back to the model instead of crashing', async () => {
    const provider = new ScriptedProvider([
      toolCall('analyze_portfolio_scenario', '{not json'),
      toolCall('analyze_portfolio_scenario', { mode: 'new', positions: [] }, 'c2'),
      text('I need at least one stock to analyse.')
    ]);
    const r = await make(provider).reply(U, [{ role: 'user', content: 'analyse' }]);
    expect(r.source).toBe('llm');
    expect(JSON.parse((provider.calls[1].messages.at(-1) as any).content).error).toMatch(/not valid JSON/);
    expect(JSON.parse((provider.calls[2].messages.at(-1) as any).content).error).toMatch(/At least one position/);
  });

  it('replaces advice with the refusal message', async () => {
    const provider = new ScriptedProvider([text('Your IT weight is high, so you should sell some TCS.')]);
    const r = await make(provider).reply(U, [{ role: 'user', content: 'Should I sell TCS?' }]);
    expect(r).toMatchObject({ reply: ADVICE_REFUSAL, source: 'guardrail' });
  });

  it('returns a friendly fallback when the provider fails', async () => {
    const r = await make(new ScriptedProvider([new Error('Groq HTTP 401: Invalid API Key')])).reply(U, [{ role: 'user', content: 'hi' }]);
    expect(r).toMatchObject({ reply: CHAT_UNAVAILABLE, source: 'fallback' });
  });

  it('caps tool rounds and makes the last call without tools to force an answer', async () => {
    const provider = new ScriptedProvider([
      (n) => (n <= 2 ? toolCall('lookup_stock', { symbol: 'TCS' }, `c${n}`) : text('TCS is an IT stock priced at ₹400.'))
    ]);
    const r = await make(provider, 2).reply(U, [{ role: 'user', content: 'loop' }]);
    expect(provider.calls).toHaveLength(3);
    expect(provider.calls[2].tools).toBeUndefined();
    expect(r.reply).toBe('TCS is an IT stock priced at ₹400.');
  });

  it('passes earlier turns of the conversation through', async () => {
    const provider = new ScriptedProvider([text('Yes, that is the same TCS holding.')]);
    await make(provider).reply(U, [
      { role: 'user', content: 'What is my largest holding?' },
      { role: 'assistant', content: 'TCS, at 80% of your portfolio.' },
      { role: 'user', content: 'Is that the IT one?' }
    ]);
    expect(provider.calls[0].messages.slice(1).map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
  });

  it('describes an empty portfolio to the model', async () => {
    holdingsRepo = new InMemoryHoldingsRepository([]);
    const provider = new ScriptedProvider([text('You have not added any holdings yet.')]);
    await make(provider).reply(U, [{ role: 'user', content: 'How am I doing?' }]);
    expect((provider.calls[0].messages[0] as any).content).toContain('"empty":true');
  });
  it('waits and retries once when Groq rate-limits with a short retry-after', async () => {
    const provider = new ScriptedProvider([
      new LLMProviderError('Groq HTTP 429: Rate limit', 'RATE_LIMITED', 429, 6),
      text('IT is 80% of your portfolio.')
    ]);
    const r = await make(provider).reply(U, [{ role: 'user', content: 'IT?' }]);
    expect(r).toMatchObject({ source: 'llm', reply: 'IT is 80% of your portfolio.' });
    expect(sleeps).toEqual([6250]);
    expect(provider.calls).toHaveLength(2);
  });

  it('returns a "busy, try again" message when the wait is too long (or the retry also fails)', async () => {
    const long = await make(new ScriptedProvider([new LLMProviderError('429', 'RATE_LIMITED', 429, 40)])).reply(U, [
      { role: 'user', content: 'hi' }
    ]);
    expect(long.source).toBe('fallback');
    expect(long.reply).toMatch(/about 40 seconds/);
    expect(sleeps).toEqual([]);

    const twice = await make(new ScriptedProvider([new LLMProviderError('429', 'RATE_LIMITED', 429, 3)])).reply(U, [
      { role: 'user', content: 'hi' }
    ]);
    expect(twice.reply).toMatch(/try again/);
    expect(sleeps).toHaveLength(1);
  });

  it(`sends only the last ${MAX_HISTORY_MESSAGES} messages and truncates long assistant replies`, async () => {
    const provider = new ScriptedProvider([text('ok.')]);
    const history = Array.from({ length: 15 }, (_, i) => ({
      role: (i % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
      content: i % 2 === 0 ? `question ${i}` : 'x'.repeat(5000)
    }));
    await make(provider).reply(U, history);
    const sent = provider.calls[0].messages.slice(1);
    expect(sent).toHaveLength(MAX_HISTORY_MESSAGES);
    expect((sent[0] as any).content).toBe('x'.repeat(1200) + '…');
    expect((sent.at(-1) as any).content).toBe('question 14');
  });

  it('retries once immediately when Groq rejects a malformed tool call', async () => {
    const provider = new ScriptedProvider([
      new LLMProviderError('Groq HTTP 400: Failed to call a function', 'TOOL_CALL_FAILED', 400),
      text('Your portfolio is worth ₹10,000.')
    ]);
    const r = await make(provider).reply(U, [{ role: 'user', content: 'value?' }]);
    expect(r.source).toBe('llm');
    expect(provider.calls).toHaveLength(2);
    expect(sleeps).toEqual([]);
  });
});
