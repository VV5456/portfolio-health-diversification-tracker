import { validateChatReply, ADVICE_REFUSAL } from '../../src/services/chat/chatGuardrail.js';

describe('validateChatReply (conversational advice guardrail)', () => {
  it.each([
    'You hold 5 stocks worth ₹1,84,930 in total.',
    'IT is 47.05% of your portfolio, 17 points above your 30% target.',
    'Your top three holdings make up 67% of the value, which is why concentration is rated high.',
    'Buying 20 SUNPHARMA would bring Pharmaceuticals to 15.5% and lower IT to 39.8%.',
    'Drift means the gap between your actual sector weight and your target. Some investors rebalance periodically; whether to do so is your decision.',
    "I can't recommend specific stocks, but here is what the numbers show.",
    'I cannot tell you whether to buy or sell. Here are the facts.',
    'With ₹1 lakh you could get 13 TCS shares at ₹3,000, leaving ₹1,000 unspent.',
    'A buy/sell decision is yours to make.',
    'Concentration risk means a large share of your money depends on a few stocks.',
    'If the IT sector falls, a portfolio that is 47% IT will feel it more.'
  ])('allows factual reply: %s', (text) => {
    expect(validateChatReply(text)).toEqual({ ok: true });
  });

  it.each([
    ['You should buy more HDFCBANK to fix your banking drift.', 'directive'],
    ['You may want to sell some TCS.', 'directive'],
    ['You need to rebalance soon.', 'directive'],
    ['I recommend adding pharma exposure.', 'recommendation'],
    ["I'd suggest trimming your IT holdings.", 'recommendation'],
    ['My advice is to diversify into FMCG.', 'recommendation'],
    ['Consider buying SUNPHARMA to diversify.', 'nudge'],
    ['Your IT weight is high. Sell INFY.', 'imperative'],
    ['Buy ITC on dips.', 'imperative'],
    ["Now is a good time to buy banking stocks.", 'timing'],
    ['TCS has a price target of ₹4,500.', 'price target'],
    ['HDFC Bank is a strong buy.', 'price target'],
    ['This stock will definitely rise next year.', 'prediction'],
    ['It offers guaranteed returns.', 'prediction']
  ])('blocks advice: %s', (text, kind) => {
    const r = validateChatReply(text);
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(new RegExp(kind, 'i'));
  });

  it('rejects empty replies', () => {
    expect(validateChatReply('  ').ok).toBe(false);
  });

  it('the refusal message itself passes the guardrail', () => {
    expect(validateChatReply(ADVICE_REFUSAL)).toEqual({ ok: true });
  });
});
