/**
 * Output guardrail for chatbot replies.
 *
 * The dashboard validator (llmValidator.ts) bans single words like "buy" / "hold" and
 * requires 2–4 sentences. That is right for a fixed summary but wrong for conversation:
 * "You hold 5 stocks" or "Buying more TCS would raise IT to 52%" are factual answers.
 *
 * So here we block ADVISORY PATTERNS instead: directives to the user, first-person
 * recommendations, buy/sell imperatives, price targets, and certain predictions.
 * A blocked reply is replaced with ADVICE_REFUSAL (see chatService).
 */

export interface GuardrailResult {
  ok: boolean;
  reason?: string;
}

const ACTION = '(?:buy|sell|hold|add|exit|invest|purchase|accumulate|book(?:ing)? profits?|rebalance|switch|dump|trim|increase|reduce|average down)';

const ADVICE_PATTERNS: Array<{ name: string; re: RegExp }> = [
  // "you should buy", "you must sell", "you need to rebalance", "you may want to add"
  { name: 'directive to the user', re: new RegExp(`\\byou\\s+(?:should|must|need to|ought to|have to|(?:may|might) want to|could consider)\\s+(?:\\w+\\s+){0,2}?${ACTION}\\b`, 'i') },
  // "I recommend", "I'd suggest", "I would advise", "my recommendation is"
  { name: 'first-person recommendation', re: /\b(?:I|we)(?:'d|\s+would)?\s+(?:strongly\s+)?(?:recommend|suggest|advise)\b|\bmy\s+(?:recommendation|advice|suggestion)\b/i },
  // "consider buying", "try selling", "go ahead and buy"
  { name: 'nudge to act', re: /\b(?:consider|try|go ahead and|start)\s+(?:buying|selling|adding|exiting|reducing|increasing|trimming|accumulating|investing)\b/i },
  // Sentence-initial imperatives: "Buy TCS.", "Sell now"
  { name: 'buy/sell imperative', re: /(?:^|[.!?\n]\s*)(?:buy|sell|exit|accumulate|book profits?)\b(?!\s*(?:\/|or)\s)/i },
  { name: 'timing call', re: /\b(?:good|great|right|best|bad)\s+time\s+to\s+(?:buy|sell|invest|exit|enter)\b|\b(?:buy|sell)\s+(?:now|today|immediately)\b/i },
  { name: 'rating or price target', re: /\b(?:price\s+target|target\s+price|strong\s+(?:buy|sell)|(?:buy|sell)\s+(?:rating|call|signal))\b/i },
  { name: 'certain prediction', re: /\bguaranteed\s+(?:returns?|profits?|gains?)\b|\b(?:will|is going to)\s+(?:definitely|surely|certainly)\s+(?:rise|go up|grow|double|outperform|fall|crash|drop)\b/i }
];

export function validateChatReply(text: string): GuardrailResult {
  if (typeof text !== 'string' || text.trim() === '') return { ok: false, reason: 'empty reply' };
  for (const { name, re } of ADVICE_PATTERNS) {
    const match = text.match(re);
    if (match) return { ok: false, reason: `${name}: "${match[0].trim()}"` };
  }
  return { ok: true };
}

/** Shown instead of a reply that failed the guardrail. Points the user to what the bot CAN do. */
export const ADVICE_REFUSAL =
  "I can't tell you what to buy, sell or hold. PortfolioIQ is an information tool, not an investment adviser. " +
  'What I can do is show you the facts: what your current numbers mean, or how a change would affect your ' +
  'sector mix, concentration and drift. For example, ask "what if I add 20 SUNPHARMA?" and decide for yourself.';
