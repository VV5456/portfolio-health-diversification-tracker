export interface ValidationResult {
  isValid: boolean;
  reason?: string;
}

/**
 * Whole-word/phrase matches that make a summary fall back to the deterministic text.
 * The prompt (llmPrompt.ts) tells the model about every single word here, so the model
 * isn't caught out by a rule it was never told about (e.g. "you hold 3 stocks").
 */
export const SUMMARY_BANNED_TERMS = [
  'buy',
  'sell',
  'hold',
  'accumulate',
  'rebalance',
  'should invest',
  'recommend',
  'price target',
  'target price',
  'strong buy',
  'strong sell',
  'consider buying',
  'consider selling',
  'i recommend',
  'you should buy',
  'you should sell'
];

/** The single words among the banned terms (the phrases all contain one of them anyway). */
export const SUMMARY_BANNED_WORDS = SUMMARY_BANNED_TERMS.filter((t) => !t.includes(' '));

export function countSentences(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  const sentences = trimmed
    .split(/(?<=[.!?])\s+/)
    .filter((s) => s.trim().length > 0);
  return sentences.length;
}

export function validateLLMOutput(text: string): ValidationResult {
  if (!text || typeof text !== 'string' || text.trim().length === 0) {
    return { isValid: false, reason: 'Empty or non-string response' };
  }

  const lowerText = text.toLowerCase();

  for (const term of SUMMARY_BANNED_TERMS) {
    const regex = new RegExp(`\\b${term}\\b`, 'i');
    if (regex.test(lowerText)) {
      return { isValid: false, reason: `Contains banned term: "${term}"` };
    }
  }

  const sentenceCount = countSentences(text);
  if (sentenceCount < 2 || sentenceCount > 4) {
    return {
      isValid: false,
      reason: `Sentence count out of bounds: expected 2-4 sentences, got ${sentenceCount}`
    };
  }

  return { isValid: true };
}
