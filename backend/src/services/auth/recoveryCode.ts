import { createHash, randomInt } from 'node:crypto';

/**
 * Account recovery without email: at sign-up the user gets ONE recovery code to save (like 2FA
 * backup codes). It resets the password once; a new code is then issued.
 *
 * Format: 4 groups of 5 characters from a 31-character alphabet without look-alikes (no 0/O,
 * 1/I/L), e.g. "K7M2Q-9XWPA-H3TRV-B8NEZ": 20 × log2(31) ≈ 99 bits of randomness, far beyond
 * guessing. That's why a fast SHA-256 is enough to store it (low-entropy passwords need bcrypt).
 */
export const RECOVERY_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export function generateRecoveryCode(): string {
  const chars = Array.from({ length: 20 }, () => RECOVERY_ALPHABET[randomInt(RECOVERY_ALPHABET.length)]);
  return [0, 5, 10, 15].map((i) => chars.slice(i, i + 5).join('')).join('-');
}

/** Case, spaces and dashes don't matter when typing it back. */
export const normalizeRecoveryCode = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, '');

export const hashRecoveryCode = (code: string) => createHash('sha256').update(normalizeRecoveryCode(code)).digest('hex');

export const isPlausibleRecoveryCode = (value: unknown): value is string =>
  typeof value === 'string' && normalizeRecoveryCode(value).length === 20;
